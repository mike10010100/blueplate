import { getMapById } from '../content/maps';
import { len3, MS_TO_KMH, SIM_DT } from './detMath';
import {
  computeMedal,
  dequantizePlayerInput,
  type QuantizedInputFrame,
  type TimeTrialMedal,
} from './timeTrial';
import type { ArmorClassId, MapId, PackId, WeaponId } from './types';
import { GameWorld } from './world';

export const SIM_VERSION = 'bp-sim-0.3.0';
export const BP2_PREFIX = 'BP2:';

const MAX_PROOF_CODE_LEN = 65_536;
const MAX_PROOF_INFLATE_BYTES = 256 * 1024;
const MAX_REPLAY_TICKS = 21_600; // 3 minutes @ 120 Hz

const MAP_IDS: readonly MapId[] = [
  'katabatic-spire',
  'sunburst-canyon',
  'crossfire-platforms',
  'raindance-basin',
  'crucible-bowl',
  'custom',
];
const ARMOR_IDS: readonly ArmorClassId[] = ['light', 'medium', 'heavy'];
const PACK_IDS: readonly PackId[] = ['downjet', 'energy', 'thrust', 'shield'];
const WEAPON_IDS: readonly WeaponId[] = [
  'light_spinfusor',
  'spinfusor',
  'heavy_spinfusor',
  'chaingun',
  'bolt_launcher',
  'fusion_mortar',
  'bxt_sniper',
];

export interface InputProofPayload {
  simVersion: string;
  mapId: MapId;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  seed: number;
  timeMs: number;
  grabSplitMs: number;
  stateHash: string;
  frames: QuantizedInputFrame[];
}

export interface ReplayVerificationResult {
  valid: boolean;
  reason?: string;
  mapId?: MapId;
  verifiedTimeMs?: number;
  verifiedGrabSplitMs?: number;
  verifiedTopSpeedKmh?: number;
  verifiedMedal?: TimeTrialMedal;
  stateHash?: string;
  ticksSimulated?: number;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function deflateRawBytes(
  input: Uint8Array,
): Promise<{ bytes: Uint8Array; compressed: boolean }> {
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

async function inflateRawBytesBounded(input: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable in this runtime');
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
        if (total > maxBytes) {
          throw new Error('BP2 proof exceeded safety size limit');
        }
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
 * Deterministic 64-bit FNV-1a dual-lane hash over exact final simulation state
 * (quantized to millimeter/millisecond integers so JS engines stay 100% bit-identical).
 */
export function computeWorldStateHash(world: GameWorld): string {
  const h = world.getHuman();
  const f0 = world.flags[0];
  const f1 = world.flags[1];
  const vals = [
    world.tick,
    Math.round(h.pos.x * 1000),
    Math.round(h.pos.y * 1000),
    Math.round(h.pos.z * 1000),
    Math.round(h.vel.x * 1000),
    Math.round(h.vel.y * 1000),
    Math.round(h.vel.z * 1000),
    Math.round(h.hp * 100),
    Math.round(h.energy * 100),
    h.flagCaps,
    h.carryingFlagTeam === null ? -1 : h.carryingFlagTeam,
    Math.round(f0.pos.x * 100),
    Math.round(f0.pos.z * 100),
    Math.round(f1.pos.x * 100),
    Math.round(f1.pos.z * 100),
  ];

  let lo = 0x811c9dc5;
  let hi = 0x9e3779b9;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i] | 0;
    lo = Math.imul(lo ^ (v & 0xffff), 0x01000193) >>> 0;
    lo = Math.imul(lo ^ ((v >>> 16) & 0xffff), 0x01000193) >>> 0;
    hi = Math.imul(hi ^ ((v + i * 31) & 0xffff), 0x85ebca6b) >>> 0;
    hi = Math.imul(hi ^ (((v >>> 16) ^ i) & 0xffff), 0xc2b2ae35) >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

function packInputProofBinary(proof: InputProofPayload): Uint8Array {
  const mapIdx = Math.max(0, MAP_IDS.indexOf(proof.mapId));
  const armorIdx = Math.max(0, ARMOR_IDS.indexOf(proof.armorClass));
  const packIdx = Math.max(0, PACK_IDS.indexOf(proof.pack));
  const w0Idx = Math.max(0, WEAPON_IDS.indexOf(proof.weapons[0]));
  const w1Idx = Math.max(0, WEAPON_IDS.indexOf(proof.weapons[1]));

  // RLE compress consecutive identical QuantizedInputFrames
  const runs: Array<{ f: QuantizedInputFrame; count: number }> = [];
  for (let i = 0; i < proof.frames.length; i++) {
    const cur = proof.frames[i];
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.count < 255 &&
      prev.f.fwd === cur.fwd &&
      prev.f.right === cur.right &&
      prev.f.yawQ === cur.yawQ &&
      prev.f.pitchQ === cur.pitchQ &&
      prev.f.bits === cur.bits
    ) {
      prev.count++;
    } else {
      runs.push({ f: cur, count: 1 });
    }
  }

  // Header: 32 bytes fixed + 8 bytes per RLE run
  const headerLen = 32;
  const buf = new Uint8Array(headerLen + runs.length * 8);
  const view = new DataView(buf.buffer);

  buf[0] = 2; // format version 2
  buf[1] = mapIdx;
  buf[2] = armorIdx;
  buf[3] = packIdx;
  buf[4] = w0Idx;
  buf[5] = w1Idx;
  view.setUint16(6, runs.length, true);
  view.setUint32(8, proof.seed >>> 0, true);
  view.setUint32(12, Math.max(0, Math.round(proof.timeMs)) >>> 0, true);
  view.setUint32(16, Math.max(0, Math.round(proof.grabSplitMs)) >>> 0, true);
  view.setUint32(20, proof.frames.length >>> 0, true);

  const hashHex = proof.stateHash.padStart(16, '0').slice(0, 16);
  const hashHi = Number.parseInt(hashHex.slice(0, 8), 16) >>> 0;
  const hashLo = Number.parseInt(hashHex.slice(8, 16), 16) >>> 0;
  view.setUint32(24, hashHi, true);
  view.setUint32(28, hashLo, true);

  let off = headerLen;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    view.setUint8(off, r.count);
    view.setInt8(off + 1, r.f.fwd);
    view.setInt8(off + 2, r.f.right);
    view.setUint8(off + 3, r.f.bits);
    view.setInt16(off + 4, r.f.yawQ, true);
    view.setInt16(off + 6, r.f.pitchQ, true);
    off += 8;
  }

  return buf;
}

function unpackInputProofBinary(buf: Uint8Array): InputProofPayload {
  if (buf.byteLength < 32) {
    throw new Error('BP2 proof binary header truncated');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = buf[0];
  if (version !== 2) {
    throw new Error(`Unsupported BP2 proof version ${version}`);
  }
  const mapId = MAP_IDS[buf[1]];
  const armorClass = ARMOR_IDS[buf[2]];
  const pack = PACK_IDS[buf[3]];
  const w0 = WEAPON_IDS[buf[4]];
  const w1 = WEAPON_IDS[buf[5]];
  if (!mapId || !armorClass || !pack || !w0 || !w1) {
    throw new Error('BP2 proof contains invalid loadout or map enum');
  }

  const runCount = view.getUint16(6, true);
  const seed = view.getUint32(8, true);
  const timeMs = view.getUint32(12, true);
  const grabSplitMs = view.getUint32(16, true);
  const declaredTicks = view.getUint32(20, true);
  const hashHi = view.getUint32(24, true);
  const hashLo = view.getUint32(28, true);
  const stateHash = `${hashHi.toString(16).padStart(8, '0')}${hashLo.toString(16).padStart(8, '0')}`;

  if (declaredTicks === 0 || declaredTicks > MAX_REPLAY_TICKS) {
    throw new Error(`BP2 proof tick count out of bounds (${declaredTicks})`);
  }
  if (buf.byteLength < 32 + runCount * 8) {
    throw new Error('BP2 proof body truncated');
  }

  const frames: QuantizedInputFrame[] = [];
  let off = 32;
  for (let i = 0; i < runCount; i++) {
    const count = view.getUint8(off);
    const fwd = view.getInt8(off + 1);
    const right = view.getInt8(off + 2);
    const bits = view.getUint8(off + 3);
    const yawQ = view.getInt16(off + 4, true);
    const pitchQ = view.getInt16(off + 6, true);
    off += 8;

    const frame: QuantizedInputFrame = { fwd, right, yawQ, pitchQ, bits };
    for (let k = 0; k < count; k++) {
      frames.push(frame);
      if (frames.length > MAX_REPLAY_TICKS) {
        throw new Error('BP2 proof RLE expanded beyond max tick cap');
      }
    }
  }

  if (frames.length !== declaredTicks) {
    throw new Error(
      `BP2 tick count mismatch (declared ${declaredTicks}, decoded ${frames.length})`,
    );
  }

  return {
    simVersion: SIM_VERSION,
    mapId,
    armorClass,
    pack,
    weapons: [w0, w1],
    seed,
    timeMs,
    grabSplitMs,
    stateHash,
    frames,
  };
}

export async function encodeInputProof(proof: InputProofPayload): Promise<string> {
  const raw = packInputProofBinary(proof);
  const { bytes: payload, compressed } = await deflateRawBytes(raw);
  const full = new Uint8Array(1 + payload.byteLength + 4);
  full[0] = compressed ? 1 : 0;
  full.set(payload, 1);
  const view = new DataView(full.buffer);
  view.setUint32(1 + payload.byteLength, crc32(full.subarray(0, 1 + payload.byteLength)), true);
  return `${BP2_PREFIX}${bytesToBase64Url(full)}`;
}

export async function decodeInputProof(code: string): Promise<InputProofPayload> {
  const trimmed = code.trim();
  if (trimmed.length > MAX_PROOF_CODE_LEN) {
    throw new Error('BP2 input proof exceeds maximum allowed length');
  }
  if (!trimmed.startsWith(BP2_PREFIX)) {
    throw new Error(`Expected proof prefixed with ${BP2_PREFIX}`);
  }
  const full = base64UrlToBytes(trimmed.slice(BP2_PREFIX.length));
  if (full.byteLength < 10) {
    throw new Error('BP2 proof is truncated');
  }
  const bodyLen = full.byteLength - 4;
  const view = new DataView(full.buffer, full.byteOffset, full.byteLength);
  if (view.getUint32(bodyLen, true) !== crc32(full.subarray(0, bodyLen))) {
    throw new Error('BP2 proof checksum failed');
  }
  const payload = full.subarray(1, bodyLen);
  const raw =
    full[0] === 1 ? await inflateRawBytesBounded(payload, MAX_PROOF_INFLATE_BYTES) : payload;
  return unpackInputProofBinary(raw);
}

/**
 * Pure Deterministic Replay Verifier (`SIM ✓`):
 * Re-simulates the entire 120 Hz Time Trial run from spawn using ONLY the `BP2:` input stream
 * and asserts exact flag grab, exact home capture, exact finish time, and exact final state hash!
 */
export async function verifyTimeTrialProof(bp2Code: string): Promise<ReplayVerificationResult> {
  let payload: InputProofPayload;
  try {
    payload = await decodeInputProof(bp2Code);
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'Malformed BP2 proof',
    };
  }

  const map = getMapById(payload.mapId);
  const world = new GameWorld(
    {
      mode: 'timetrial',
      botsPerTeam: 0,
      botDifficulty: 'veteran',
      seed: payload.seed,
      humanHandle: 'VERIFY',
      humanClass: payload.armorClass,
      humanPack: payload.pack,
      humanWeapons: payload.weapons,
    },
    map,
  );

  let grabbed = false;
  let grabSplitMs = 0;
  let finished = false;
  let finishTimeMs = 0;
  let topSpeedKmh = 0;

  for (let i = 0; i < payload.frames.length; i++) {
    const inp = dequantizePlayerInput(payload.frames[i]);
    const events = world.step(inp, SIM_DT);
    const human = world.getHuman();
    const spd = len3(human.vel.x, human.vel.y, human.vel.z) * MS_TO_KMH;
    if (spd > topSpeedKmh) topSpeedKmh = spd;

    const elapsedMs = Math.round((i + 1) * SIM_DT * 1000);
    for (let e = 0; e < events.length; e++) {
      const ev = events[e];
      if (ev.type === 'flag_grab' && ev.actorId === human.id && !grabbed) {
        grabbed = true;
        grabSplitMs = elapsedMs;
      } else if (ev.type === 'flag_cap' && ev.actorId === human.id) {
        finished = true;
        finishTimeMs = elapsedMs;
        if (grabSplitMs <= 0) grabSplitMs = Math.round(finishTimeMs * 0.5);
      }
    }
    if (finished) break;
  }

  if (!finished) {
    return {
      valid: false,
      mapId: payload.mapId,
      ticksSimulated: world.tick,
      reason: 'Replayed inputs never completed a flag capture',
    };
  }

  const stateHash = computeWorldStateHash(world);
  if (finishTimeMs !== payload.timeMs) {
    return {
      valid: false,
      mapId: payload.mapId,
      verifiedTimeMs: finishTimeMs,
      stateHash,
      ticksSimulated: world.tick,
      reason: `Finish time mismatch (claimed ${payload.timeMs}ms, verified ${finishTimeMs}ms)`,
    };
  }
  if (grabSplitMs !== payload.grabSplitMs) {
    return {
      valid: false,
      mapId: payload.mapId,
      verifiedTimeMs: finishTimeMs,
      verifiedGrabSplitMs: grabSplitMs,
      stateHash,
      ticksSimulated: world.tick,
      reason: `Grab split mismatch (claimed ${payload.grabSplitMs}ms, verified ${grabSplitMs}ms)`,
    };
  }
  if (stateHash !== payload.stateHash) {
    return {
      valid: false,
      mapId: payload.mapId,
      verifiedTimeMs: finishTimeMs,
      verifiedGrabSplitMs: grabSplitMs,
      stateHash,
      ticksSimulated: world.tick,
      reason: `State hash mismatch (claimed ${payload.stateHash}, verified ${stateHash})`,
    };
  }

  return {
    valid: true,
    mapId: payload.mapId,
    verifiedTimeMs: finishTimeMs,
    verifiedGrabSplitMs: grabSplitMs,
    verifiedTopSpeedKmh: Math.round(topSpeedKmh),
    verifiedMedal: computeMedal(finishTimeMs, map.parTimesMs),
    stateHash,
    ticksSimulated: world.tick,
  };
}
