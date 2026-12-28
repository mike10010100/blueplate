import { base64UrlToBytes, bytesToBase64Url, crc32 } from '../sim/inputProof';
import { type GhostSample, wrapAngleRad } from '../sim/timeTrial';

export const BP1_PREFIX = 'BP1:';
const MAX_GHOST_CODE_LEN = 32_768;
const MAX_GHOST_INFLATE_BYTES = 128 * 1024;
const MAX_GHOST_FRAMES = 4000;

async function deflateRaw(input: Uint8Array): Promise<{ bytes: Uint8Array; compressed: boolean }> {
  if (typeof CompressionStream === 'undefined') {
    return { bytes: input, compressed: false };
  }
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writePromise = writer.write(copy).then(() => writer.close());
  const [ab] = await Promise.all([readPromise, writePromise]);
  return { bytes: new Uint8Array(ab), compressed: true };
}

async function inflateRawBounded(input: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writePromise = writer.write(copy).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) throw new Error('BP1 ghost exceeded size cap');
        chunks.push(value);
      }
    }
    await writePromise;
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * Encodes 20 Hz visual ghost samples into compact `BP1:` base64url binary (10 bytes/sample + deflate-raw + CRC32).
 */
export async function encodeGhostBP1(frames: readonly GhostSample[]): Promise<string> {
  const count = Math.min(frames.length, MAX_GHOST_FRAMES);
  const raw = new Uint8Array(4 + count * 10);
  const view = new DataView(raw.buffer);
  raw[0] = 1; // version
  raw[1] = 0;
  view.setUint16(2, count, true);

  let prevMs = 0;
  let off = 4;
  for (let i = 0; i < count; i++) {
    const f = frames[i];
    const tMs = Math.max(prevMs, Math.round(f.t * 1000));
    const dtMs = Math.min(65535, tMs - prevMs);
    prevMs = tMs;

    const xQ = Math.max(-32767, Math.min(32767, Math.round(f.x * 16)));
    const yQ = Math.max(-32767, Math.min(32767, Math.round(f.y * 16)));
    const zQ = Math.max(-32767, Math.min(32767, Math.round(f.z * 16)));
    const yawNorm = (wrapAngleRad(f.yaw) + Math.PI) / (2 * Math.PI);
    const yawByte = Math.max(0, Math.min(255, Math.round(yawNorm * 255)));

    view.setUint16(off, dtMs, true);
    view.setInt16(off + 2, xQ, true);
    view.setInt16(off + 4, yQ, true);
    view.setInt16(off + 6, zQ, true);
    view.setUint8(off + 8, yawByte);
    view.setUint8(off + 9, f.flags & 0xff);
    off += 10;
  }

  const { bytes: payload, compressed } = await deflateRaw(raw);
  const full = new Uint8Array(1 + payload.byteLength + 4);
  full[0] = compressed ? 1 : 0;
  full.set(payload, 1);
  const fullView = new DataView(full.buffer);
  fullView.setUint32(1 + payload.byteLength, crc32(full.subarray(0, 1 + payload.byteLength)), true);
  return `${BP1_PREFIX}${bytesToBase64Url(full)}`;
}

/**
 * Decodes a `BP1:` visual ghost string back into 20 Hz `GhostSample[]`.
 */
export async function decodeGhostBP1(code: string): Promise<GhostSample[]> {
  const trimmed = code.trim();
  if (trimmed.length > MAX_GHOST_CODE_LEN) {
    throw new Error('BP1 ghost exceeds max length');
  }
  if (!trimmed.startsWith(BP1_PREFIX)) {
    throw new Error(`Expected ghost prefixed with ${BP1_PREFIX}`);
  }
  const full = base64UrlToBytes(trimmed.slice(BP1_PREFIX.length));
  if (full.byteLength < 9) {
    throw new Error('BP1 ghost truncated');
  }
  const bodyLen = full.byteLength - 4;
  const fullView = new DataView(full.buffer, full.byteOffset, full.byteLength);
  if (fullView.getUint32(bodyLen, true) !== crc32(full.subarray(0, bodyLen))) {
    throw new Error('BP1 ghost checksum failed');
  }
  const payload = full.subarray(1, bodyLen);
  const raw = full[0] === 1 ? await inflateRawBounded(payload, MAX_GHOST_INFLATE_BYTES) : payload;
  if (raw.byteLength < 4 || raw[0] !== 1) {
    throw new Error('Unsupported BP1 ghost version');
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const count = view.getUint16(2, true);
  if (count > MAX_GHOST_FRAMES || raw.byteLength < 4 + count * 10) {
    throw new Error('BP1 ghost frame table truncated');
  }

  const frames: GhostSample[] = [];
  let tMs = 0;
  let off = 4;
  for (let i = 0; i < count; i++) {
    tMs += view.getUint16(off, true);
    const x = view.getInt16(off + 2, true) / 16;
    const y = view.getInt16(off + 4, true) / 16;
    const z = view.getInt16(off + 6, true) / 16;
    const yaw = (view.getUint8(off + 8) / 255) * (2 * Math.PI) - Math.PI;
    const flags = view.getUint8(off + 9);
    off += 10;
    frames.push({ t: tMs / 1000, x, y, z, yaw, flags });
  }
  return frames;
}

/**
 * Smoothly interpolates a 20 Hz ghost trajectory at arbitrary playback time `tSec` (for 60–144 FPS 3D rendering).
 */
export function sampleGhostAtTime(
  frames: readonly GhostSample[],
  tSec: number,
): GhostSample | null {
  if (frames.length === 0) return null;
  if (tSec <= frames[0].t) return frames[0];
  const last = frames[frames.length - 1];
  if (tSec >= last.t) return last;

  // Binary search for bracketing frames
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= tSec) lo = mid;
    else hi = mid;
  }

  const a = frames[lo];
  const b = frames[hi];
  const span = Math.max(0.0001, b.t - a.t);
  const alpha = Math.max(0, Math.min(1, (tSec - a.t) / span));

  // Shortest-arc angular lerp for yaw
  const dYaw = wrapAngleRad(b.yaw - a.yaw);
  return {
    t: tSec,
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
    yaw: a.yaw + dYaw * alpha,
    flags: alpha < 0.5 ? a.flags : b.flags,
  };
}
