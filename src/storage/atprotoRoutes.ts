import {
  DEFAULT_PUBLIC_APPVIEW,
  DEFAULT_RELAY_URL,
  parseAtUri,
  sanitizeHandle,
} from '@mike10010100/skymatch';
import { getMapById } from '../content/maps';
import {
  BP2_PREFIX,
  computeWorldStateHash,
  encodeInputProof,
  SIM_VERSION,
} from '../sim/inputProof';
import { verifyProofInWorker } from '../sim/replayVerifyWorker';
import {
  formatTimeMs,
  type GhostSample,
  type TimeTrialMedal,
  type TimeTrialRunSummary,
} from '../sim/timeTrial';
import type { ArmorClassId, MapId, PackId, WeaponId } from '../sim/types';
import type { GameWorld } from '../sim/world';
import type { BlueplateAtprotoClient } from './atprotoClient';
import { BP1_PREFIX, decodeGhostBP1, encodeGhostBP1 } from './ghostCodec';

export const ROUTE_COLLECTION = 'com.mike10010100.blueplate.route';
const LOCAL_PB_STORAGE_KEY = 'blueplate_timetrial_pbs_v1';
const SLINGSHOT_CACHE_URL = 'https://slingshot.microcosm.blue';

export interface RouteRecord {
  mapId: MapId;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  timeMs: number;
  grabSplitMs: number;
  topSpeedKmh: number;
  medal: TimeTrialMedal;
  seed: number;
  simVersion: string;
  stateHash: string;
  ghost: string;
  inputProof: string;
  dailySeed?: string;
  refereeStamp?: string;
  createdAt: string;
}

export interface RouteLeaderboardEntry {
  uri: string;
  did: string;
  handle: string;
  record: RouteRecord;
  verified: 'pending' | 'verified' | 'invalid';
  verifyReason?: string;
  isLocal?: boolean;
}

export interface LocalPbRecord {
  mapId: MapId;
  timeMs: number;
  grabSplitMs: number;
  topSpeedKmh: number;
  medal: TimeTrialMedal;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  seed: number;
  stateHash: string;
  ghost: string;
  inputProof: string;
  dailySeed?: string;
  createdAt: string;
  publishedUri?: string;
}

export function loadLocalPbs(): Partial<Record<MapId, LocalPbRecord>> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(LOCAL_PB_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<MapId, LocalPbRecord>>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLocalPb(pb: LocalPbRecord): boolean {
  const all = loadLocalPbs();
  const prev = all[pb.mapId];
  const isNewBest = !prev || pb.timeMs < prev.timeMs;
  if (isNewBest) {
    all[pb.mapId] = pb;
    try {
      localStorage.setItem(LOCAL_PB_STORAGE_KEY, JSON.stringify(all));
    } catch {
      // Ignore storage quota errors
    }
  }
  return isNewBest;
}

export function updateLocalPbPublishedUri(mapId: MapId, uri: string): void {
  const all = loadLocalPbs();
  const cur = all[mapId];
  if (!cur) return;
  cur.publishedUri = uri;
  try {
    localStorage.setItem(LOCAL_PB_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage errors
  }
}

export async function packageFinishedRun(
  summary: TimeTrialRunSummary,
  world: GameWorld,
): Promise<LocalPbRecord> {
  const stateHash = computeWorldStateHash(world);
  const [ghost, inputProof] = await Promise.all([
    encodeGhostBP1(summary.ghostFrames),
    encodeInputProof({
      simVersion: SIM_VERSION,
      mapId: summary.mapId,
      armorClass: summary.armorClass,
      pack: summary.pack,
      weapons: summary.weapons,
      seed: summary.seed,
      timeMs: summary.timeMs,
      grabSplitMs: summary.grabSplitMs,
      stateHash,
      frames: summary.inputFrames,
    }),
  ]);

  return {
    mapId: summary.mapId,
    timeMs: summary.timeMs,
    grabSplitMs: summary.grabSplitMs,
    topSpeedKmh: summary.topSpeedKmh,
    medal: summary.medal,
    armorClass: summary.armorClass,
    pack: summary.pack,
    weapons: summary.weapons,
    seed: summary.seed,
    stateHash,
    ghost,
    inputProof,
    dailySeed: summary.dailySeed,
    createdAt: new Date().toISOString(),
  };
}

export async function publishRouteToPds(
  atproto: BlueplateAtprotoClient,
  run: LocalPbRecord,
): Promise<{ uri: string; cid: string; rkey: string }> {
  const record: Record<string, unknown> = {
    mapId: run.mapId,
    armorClass: run.armorClass,
    pack: run.pack,
    weapons: run.weapons,
    timeMs: run.timeMs,
    grabSplitMs: run.grabSplitMs,
    topSpeedKmh: run.topSpeedKmh,
    medal: run.medal,
    seed: run.seed,
    simVersion: SIM_VERSION,
    stateHash: run.stateHash,
    ghost: run.ghost,
    inputProof: run.inputProof,
    createdAt: run.createdAt,
  };
  if (run.dailySeed) record.dailySeed = run.dailySeed;

  const created = await atproto.createRecord(ROUTE_COLLECTION, record);
  updateLocalPbPublishedUri(run.mapId, created.uri);
  return created;
}

/**
 * Publishes a Bluesky post with a clickable rich-text link facet to race your published ATProto ghost!
 */
export async function postRouteChallengeToBluesky(
  atproto: BlueplateAtprotoClient,
  run: LocalPbRecord,
  routeAtUri: string,
): Promise<{ uri: string }> {
  const map = getMapById(run.mapId);
  const challengeUrl = `https://blueplate.mike10010100.com/#ghost=${encodeURIComponent(routeAtUri)}`;
  const medalLabel = run.medal.toUpperCase();
  const prefix = `BLUEPLATE Flag-Route PB on ${map.name}: ${formatTimeMs(run.timeMs)} (${medalLabel} · ${run.topSpeedKmh} km/h)! Can you beat my SIM-verified ghost?\n\n`;
  const text = `${prefix}${challengeUrl}`;

  const encoder = new TextEncoder();
  const byteStart = encoder.encode(prefix).byteLength;
  const byteEnd = encoder.encode(text).byteLength;

  const res = await atproto.createRecord('app.bsky.feed.post', {
    text,
    facets: [
      {
        index: { byteStart, byteEnd },
        features: [
          {
            $type: 'app.bsky.richtext.facet#link',
            uri: challengeUrl,
          },
        ],
      },
    ],
    createdAt: new Date().toISOString(),
  });
  return { uri: res.uri };
}

function validateRouteRecord(raw: unknown): RouteRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.mapId !== 'string' ||
    typeof r.armorClass !== 'string' ||
    typeof r.pack !== 'string' ||
    !Array.isArray(r.weapons) ||
    r.weapons.length !== 2 ||
    typeof r.timeMs !== 'number' ||
    !Number.isFinite(r.timeMs) ||
    r.timeMs < 1000 ||
    r.timeMs > 600_000 ||
    typeof r.grabSplitMs !== 'number' ||
    typeof r.topSpeedKmh !== 'number' ||
    typeof r.medal !== 'string' ||
    typeof r.seed !== 'number' ||
    typeof r.simVersion !== 'string' ||
    typeof r.stateHash !== 'string' ||
    typeof r.ghost !== 'string' ||
    !r.ghost.startsWith(BP1_PREFIX) ||
    typeof r.inputProof !== 'string' ||
    !r.inputProof.startsWith(BP2_PREFIX) ||
    typeof r.createdAt !== 'string'
  ) {
    return null;
  }

  return {
    mapId: r.mapId as MapId,
    armorClass: r.armorClass as ArmorClassId,
    pack: r.pack as PackId,
    weapons: [String(r.weapons[0]) as WeaponId, String(r.weapons[1]) as WeaponId],
    timeMs: Math.round(r.timeMs),
    grabSplitMs: Math.round(r.grabSplitMs),
    topSpeedKmh: Math.round(r.topSpeedKmh),
    medal: r.medal as TimeTrialMedal,
    seed: r.seed >>> 0,
    simVersion: r.simVersion,
    stateHash: r.stateHash,
    ghost: r.ghost,
    inputProof: r.inputProof,
    dailySeed: typeof r.dailySeed === 'string' ? r.dailySeed : undefined,
    refereeStamp: typeof r.refereeStamp === 'string' ? r.refereeStamp : undefined,
    createdAt: r.createdAt,
  };
}

async function resolveDidHandle(did: string): Promise<string> {
  try {
    const res = await fetch(
      `${DEFAULT_PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      { signal: AbortSignal.timeout(3500) },
    );
    if (res.ok) {
      const p = (await res.json()) as { handle?: string };
      if (p.handle) return sanitizeHandle(p.handle, 64);
    }
  } catch {
    // Fallback to DID
  }
  return did;
}

async function resolvePdsEndpoint(did: string): Promise<string | null> {
  try {
    if (did.startsWith('did:plc:')) {
      const res = await fetch(`https://plc.directory/${encodeURIComponent(did)}`, {
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const doc = (await res.json()) as {
          service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
        };
        const pds = doc.service?.find(
          (s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer',
        );
        if (pds?.serviceEndpoint?.startsWith('https://')) return pds.serviceEndpoint;
      }
    }
  } catch {
    // Ignore resolution failures
  }
  return null;
}

/**
 * Loads a shared ghost from an ATProto URI (`at://did/com.mike10010100.blueplate.route/rkey`),
 * verifying its `BP2:` deterministic proof in a Web Worker!
 */
export async function fetchGhostByAtUri(atUri: string): Promise<{
  entry: RouteLeaderboardEntry;
  frames: GhostSample[];
} | null> {
  const parsed = parseAtUri(atUri);
  if (!parsed || parsed.collection !== ROUTE_COLLECTION) return null;

  let rawValue: unknown = null;
  // 1. Try Slingshot edge cache first for instant read
  try {
    const res = await fetch(
      `${SLINGSHOT_CACHE_URL}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(parsed.did)}&collection=${encodeURIComponent(parsed.collection)}&rkey=${encodeURIComponent(parsed.rkey)}`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (res.ok) {
      const json = (await res.json()) as { value?: unknown };
      rawValue = json.value ?? null;
    }
  } catch {
    // Fallback to direct PDS
  }

  if (!rawValue) {
    const pds = await resolvePdsEndpoint(parsed.did);
    if (pds) {
      try {
        const res = await fetch(
          `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(parsed.did)}&collection=${encodeURIComponent(parsed.collection)}&rkey=${encodeURIComponent(parsed.rkey)}`,
          { signal: AbortSignal.timeout(4500) },
        );
        if (res.ok) {
          const json = (await res.json()) as { value?: unknown };
          rawValue = json.value ?? null;
        }
      } catch {
        return null;
      }
    }
  }

  const record = validateRouteRecord(rawValue);
  if (!record) return null;

  const [frames, handle, verification] = await Promise.all([
    decodeGhostBP1(record.ghost),
    resolveDidHandle(parsed.did),
    verifyProofInWorker(record.inputProof),
  ]);

  return {
    entry: {
      uri: atUri,
      did: parsed.did,
      handle,
      record,
      verified: verification.valid ? 'verified' : 'invalid',
      verifyReason: verification.reason,
    },
    frames,
  };
}

/**
 * Decentralized Zero-Server Route Leaderboard Discovery:
 * 1. Includes local browser Personal Best (always verified!)
 * 2. Scans Bluesky Relay `listReposByCollection(com.mike10010100.blueplate.route)` -> PDS `listRecords`
 * 3. Runs `verifyProofInWorker()` on each entry so only cryptographically / deterministically valid runs get `SIM ✓`!
 */
export async function fetchRouteLeaderboard(mapId: MapId): Promise<RouteLeaderboardEntry[]> {
  const entries: RouteLeaderboardEntry[] = [];

  // Always include local PB if available
  const localPb = loadLocalPbs()[mapId];
  if (localPb) {
    const v = await verifyProofInWorker(localPb.inputProof);
    entries.push({
      uri: localPb.publishedUri ?? `local://${mapId}`,
      did: 'local',
      handle: 'YOU (LOCAL PB)',
      record: {
        mapId: localPb.mapId,
        armorClass: localPb.armorClass,
        pack: localPb.pack,
        weapons: localPb.weapons,
        timeMs: localPb.timeMs,
        grabSplitMs: localPb.grabSplitMs,
        topSpeedKmh: localPb.topSpeedKmh,
        medal: localPb.medal,
        seed: localPb.seed,
        simVersion: SIM_VERSION,
        stateHash: localPb.stateHash,
        ghost: localPb.ghost,
        inputProof: localPb.inputProof,
        dailySeed: localPb.dailySeed,
        createdAt: localPb.createdAt,
      },
      verified: v.valid ? 'verified' : 'invalid',
      verifyReason: v.reason,
      isLocal: true,
    });
  }

  // Query Bluesky Relay for DIDs publishing blueplate routes
  try {
    const res = await fetch(
      `${DEFAULT_RELAY_URL}/xrpc/com.atproto.sync.listReposByCollection?collection=${encodeURIComponent(ROUTE_COLLECTION)}&limit=16`,
      { signal: AbortSignal.timeout(4000) },
    );
    if (res.ok) {
      const data = (await res.json()) as { repos?: Array<{ did: string }> };
      const dids = (data.repos ?? []).map((r) => r.did).slice(0, 12);

      const perRepo = await Promise.all(
        dids.map(async (did) => {
          const pds = await resolvePdsEndpoint(did);
          if (!pds) return [];
          try {
            const listRes = await fetch(
              `${pds}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}&collection=${encodeURIComponent(ROUTE_COLLECTION)}&limit=10`,
              { signal: AbortSignal.timeout(4000) },
            );
            if (!listRes.ok) return [];
            const listJson = (await listRes.json()) as {
              records?: Array<{ uri: string; value: unknown }>;
            };
            const handle = await resolveDidHandle(did);
            const matched: RouteLeaderboardEntry[] = [];
            for (const rec of listJson.records ?? []) {
              const validRec = validateRouteRecord(rec.value);
              if (!validRec || validRec.mapId !== mapId) continue;
              const check = await verifyProofInWorker(validRec.inputProof);
              matched.push({
                uri: rec.uri,
                did,
                handle,
                record: validRec,
                verified: check.valid ? 'verified' : 'invalid',
                verifyReason: check.reason,
              });
            }
            return matched;
          } catch {
            return [];
          }
        }),
      );

      for (const batch of perRepo) {
        for (const item of batch) {
          // Deduplicate if local PB was already published to this exact AT URI
          if (!entries.some((e) => e.uri === item.uri)) {
            entries.push(item);
          }
        }
      }
    }
  } catch {
    // Relay unavailable offline -> still return local PB cleanly
  }

  entries.sort((a, b) => {
    if (a.verified === 'verified' && b.verified !== 'verified') return -1;
    if (b.verified === 'verified' && a.verified !== 'verified') return 1;
    return a.record.timeMs - b.record.timeMs;
  });
  return entries.slice(0, 12);
}

export function extractGhostUriFromLocationHash(hash: string): string | null {
  const m = /#?ghost=([^&]+)/i.exec(hash.trim());
  if (!m) return null;
  try {
    const decoded = decodeURIComponent(m[1]);
    return parseAtUri(decoded) ? decoded : null;
  } catch {
    return null;
  }
}
