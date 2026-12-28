import {
  DEFAULT_PUBLIC_APPVIEW,
  DEFAULT_RELAY_URL,
  parseAtUri,
  sanitizeHandle,
} from '@mike10010100/skymatch';
import { FORGE_GRID, type ForgeMapData, type ForgeStructurePlacement } from '../sim/customMap';
import { base64UrlToBytes, bytesToBase64Url, crc32 } from '../sim/inputProof';
import type { BiomeKind } from '../sim/types';
import type { BlueplateAtprotoClient } from './atprotoClient';

export const MAP_COLLECTION = 'com.mike10010100.blueplate.map';
export const BPM1_PREFIX = 'BPM1:';
const LOCAL_FORGE_KEY = 'blueplate_forge_map_v1';
const BIOMES: readonly BiomeKind[] = ['alpine', 'canyon', 'ocean', 'highlands', 'volcanic'];
const STRUCT_KINDS: readonly ForgeStructurePlacement['kind'][] = ['spire', 'tower', 'arch'];

export interface CommunityCustomMap {
  uri: string;
  did: string;
  handle: string;
  title: string;
  biome: BiomeKind;
  bpmCode: string;
  createdAt: string;
}

async function deflateRawConcurrent(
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

async function inflateRawBounded(input: Uint8Array, maxBytes = 64 * 1024): Promise<Uint8Array> {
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
        if (total > maxBytes) throw new Error('BPM1 map payload exceeded cap');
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
 * Encodes a sculpted Map Forge arena into a compact `BPM1:` Base64URL binary string (~1.2 KB!).
 */
export async function encodeForgeMapBPM1(map: ForgeMapData): Promise<string> {
  const titleBytes = new TextEncoder().encode(sanitizeHandle(map.title || 'Custom Arena', 48));
  const biomeIdx = Math.max(0, BIOMES.indexOf(map.biome));
  const structs = map.structures.slice(0, 24);
  const cellCount = FORGE_GRID * FORGE_GRID;

  const raw = new Uint8Array(4 + titleBytes.byteLength + cellCount * 2 + structs.length * 5);
  const view = new DataView(raw.buffer);
  raw[0] = 1; // BPM version 1
  raw[1] = biomeIdx;
  raw[2] = titleBytes.byteLength;
  raw[3] = structs.length;
  raw.set(titleBytes, 4);

  let off = 4 + titleBytes.byteLength;
  for (let i = 0; i < cellCount; i++) {
    view.setUint16(off, Math.max(0, Math.min(65535, Math.round(map.heights[i] * 16))), true);
    off += 2;
  }
  for (let i = 0; i < structs.length; i++) {
    const s = structs[i];
    view.setUint8(off, Math.max(0, STRUCT_KINDS.indexOf(s.kind)));
    view.setInt16(off + 1, Math.max(-32767, Math.min(32767, Math.round(s.x))), true);
    view.setInt16(off + 3, Math.max(-32767, Math.min(32767, Math.round(s.z))), true);
    off += 5;
  }

  const { bytes: payload, compressed } = await deflateRawConcurrent(raw);
  const full = new Uint8Array(1 + payload.byteLength + 4);
  full[0] = compressed ? 1 : 0;
  full.set(payload, 1);
  const fullView = new DataView(full.buffer);
  fullView.setUint32(1 + payload.byteLength, crc32(full.subarray(0, 1 + payload.byteLength)), true);
  return `${BPM1_PREFIX}${bytesToBase64Url(full)}`;
}

export async function decodeForgeMapBPM1(code: string): Promise<ForgeMapData> {
  const trimmed = code.trim();
  if (trimmed.length > 16_384 || !trimmed.startsWith(BPM1_PREFIX)) {
    throw new Error(`Expected custom map code starting with ${BPM1_PREFIX}`);
  }
  const full = base64UrlToBytes(trimmed.slice(BPM1_PREFIX.length));
  if (full.byteLength < 10) throw new Error('BPM1 map code truncated');
  const bodyLen = full.byteLength - 4;
  const fullView = new DataView(full.buffer, full.byteOffset, full.byteLength);
  if (fullView.getUint32(bodyLen, true) !== crc32(full.subarray(0, bodyLen))) {
    throw new Error('BPM1 map code checksum failed');
  }
  const payload = full.subarray(1, bodyLen);
  const raw = full[0] === 1 ? await inflateRawBounded(payload) : payload;
  if (raw.byteLength < 4 || raw[0] !== 1) throw new Error('Unsupported BPM1 map version');

  const biome = BIOMES[raw[1]] ?? 'alpine';
  const titleLen = raw[2];
  const structCount = raw[3];
  const cellCount = FORGE_GRID * FORGE_GRID;
  if (raw.byteLength < 4 + titleLen + cellCount * 2 + structCount * 5) {
    throw new Error('BPM1 map payload truncated');
  }

  const title = new TextDecoder().decode(raw.subarray(4, 4 + titleLen)) || 'Custom Forge Arena';
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let off = 4 + titleLen;
  const heights = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    heights[i] = view.getUint16(off, true) / 16;
    off += 2;
  }
  const structures: ForgeStructurePlacement[] = [];
  for (let i = 0; i < structCount; i++) {
    const kind = STRUCT_KINDS[view.getUint8(off)] ?? 'spire';
    const x = view.getInt16(off + 1, true);
    const z = view.getInt16(off + 3, true);
    off += 5;
    structures.push({ kind, x, z });
  }
  return { title, biome, heights, structures };
}

export async function saveLocalForgeMap(map: ForgeMapData): Promise<string> {
  const bpmCode = await encodeForgeMapBPM1(map);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_FORGE_KEY, bpmCode);
    } catch {
      // Ignore quota errors
    }
  }
  return bpmCode;
}

export async function loadLocalForgeMap(): Promise<ForgeMapData | null> {
  if (typeof localStorage === 'undefined') return null;
  const saved = localStorage.getItem(LOCAL_FORGE_KEY);
  if (!saved) return null;
  try {
    return await decodeForgeMapBPM1(saved);
  } catch {
    return null;
  }
}

export async function publishCustomMapToPds(
  atproto: BlueplateAtprotoClient,
  map: ForgeMapData,
): Promise<{ uri: string; rkey: string; bpmCode: string }> {
  const bpmCode = await encodeForgeMapBPM1(map);
  const created = await atproto.createRecord(MAP_COLLECTION, {
    title: sanitizeHandle(map.title || 'Custom Forge Arena', 64),
    biome: map.biome,
    bpmCode,
    createdAt: new Date().toISOString(),
  });
  return { uri: created.uri, rkey: created.rkey, bpmCode };
}

export async function fetchCommunityCustomMaps(): Promise<CommunityCustomMap[]> {
  const results: CommunityCustomMap[] = [];
  try {
    const res = await fetch(
      `${DEFAULT_RELAY_URL}/xrpc/com.atproto.sync.listReposByCollection?collection=${encodeURIComponent(MAP_COLLECTION)}&limit=12`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) return results;
    const data = (await res.json()) as { repos?: Array<{ did: string }> };
    const dids = (data.repos ?? []).map((r) => r.did).slice(0, 10);

    await Promise.all(
      dids.map(async (did) => {
        try {
          const plcRes = await fetch(`https://plc.directory/${encodeURIComponent(did)}`, {
            signal: AbortSignal.timeout(3500),
          });
          if (!plcRes.ok) return;
          const doc = (await plcRes.json()) as {
            service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
          };
          const pds = doc.service?.find(
            (s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer',
          )?.serviceEndpoint;
          if (!pds?.startsWith('https://')) return;

          const listRes = await fetch(
            `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}&collection=${encodeURIComponent(MAP_COLLECTION)}&limit=5`,
            { signal: AbortSignal.timeout(4000) },
          );
          if (!listRes.ok) return;
          const list = (await listRes.json()) as {
            records?: Array<{ uri: string; value?: Record<string, unknown> }>;
          };

          let handle = did;
          const profRes = await fetch(
            `${DEFAULT_PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
            { signal: AbortSignal.timeout(3000) },
          ).catch(() => null);
          if (profRes?.ok) {
            const p = (await profRes.json()) as { handle?: string };
            if (p.handle) handle = sanitizeHandle(p.handle, 48);
          }

          for (const rec of list.records ?? []) {
            const v = rec.value;
            if (
              v &&
              typeof v.title === 'string' &&
              typeof v.biome === 'string' &&
              typeof v.bpmCode === 'string' &&
              v.bpmCode.startsWith(BPM1_PREFIX)
            ) {
              results.push({
                uri: rec.uri,
                did,
                handle,
                title: sanitizeHandle(v.title, 48),
                biome: (BIOMES.includes(v.biome as BiomeKind) ? v.biome : 'alpine') as BiomeKind,
                bpmCode: v.bpmCode,
                createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
              });
            }
          }
        } catch {
          // Skip unreachable PDS
        }
      }),
    );
  } catch {
    // Offline fallback
  }
  return results.slice(0, 12);
}

export function extractMapUriFromLocationHash(hash: string): string | null {
  const m = /#?map=([^&]+)/i.exec(hash.trim());
  if (!m) return null;
  try {
    const decoded = decodeURIComponent(m[1]);
    return parseAtUri(decoded) ? decoded : null;
  } catch {
    return null;
  }
}
