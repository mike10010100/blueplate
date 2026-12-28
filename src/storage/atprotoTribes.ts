import {
  DEFAULT_PUBLIC_APPVIEW,
  DEFAULT_RELAY_URL,
  parseAtUri,
  sanitizeHandle,
} from '@mike10010100/skymatch';
import type { BlueplateAtprotoClient } from './atprotoClient';

export const TRIBE_COLLECTION = 'com.mike10010100.blueplate.tribe';
const LOCAL_TRIBE_KEY = 'blueplate_active_tribe_v1';

export type TribeEmblemId = 'spire' | 'wings' | 'disc' | 'shield' | 'bolt' | 'crown';

export const TRIBE_EMBLEMS: ReadonlyArray<{ id: TribeEmblemId; glyph: string; label: string }> = [
  { id: 'spire', glyph: '▲', label: 'Spire' },
  { id: 'wings', glyph: '✦', label: 'Wings' },
  { id: 'disc', glyph: '◉', label: 'Blueplate' },
  { id: 'shield', glyph: '⬡', label: 'Bastion' },
  { id: 'bolt', glyph: '⚡', label: 'Tempest' },
  { id: 'crown', glyph: '♛', label: 'Sovereign' },
];

export interface TribeDraft {
  tag: string;
  name: string;
  motto: string;
  primaryHex: string;
  accentHex: string;
  emblem: TribeEmblemId;
}

export interface TribeRecord extends TribeDraft {
  members: string[];
  createdAt: string;
}

export interface CommunityTribe {
  uri: string;
  did: string;
  founderHandle: string;
  record: TribeRecord;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeTribeDraft(raw: Partial<TribeDraft>): TribeDraft {
  const tag = (raw.tag ?? 'DS')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 5);
  const name = sanitizeHandle(raw.name ?? 'Diamond Sword Vanguard', 48) || 'Tribe Vanguard';
  const motto = sanitizeHandle(raw.motto ?? 'Shazbot! Fast routes & midair discs.', 120);
  const primaryHex = raw.primaryHex && HEX_RE.test(raw.primaryHex) ? raw.primaryHex : '#38e8ff';
  const accentHex = raw.accentHex && HEX_RE.test(raw.accentHex) ? raw.accentHex : '#ff365d';
  const validEmblem = TRIBE_EMBLEMS.some((e) => e.id === raw.emblem)
    ? (raw.emblem as TribeEmblemId)
    : 'disc';

  return {
    tag: tag.length >= 2 ? tag : 'BP',
    name,
    motto,
    primaryHex,
    accentHex,
    emblem: validEmblem,
  };
}

export function formatTribeCallsign(handle: string, tribe: TribeDraft | null): string {
  const clean = sanitizeHandle(handle || 'YOU', 32) || 'YOU';
  if (!tribe || tribe.tag.length < 2) return clean;
  const prefix = `[${tribe.tag}] `;
  return clean.startsWith(prefix) ? clean : `${prefix}${clean}`;
}

export function saveActiveTribeLocal(tribe: TribeDraft | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!tribe) {
      localStorage.removeItem(LOCAL_TRIBE_KEY);
      return;
    }
    localStorage.setItem(LOCAL_TRIBE_KEY, JSON.stringify(normalizeTribeDraft(tribe)));
  } catch {
    // ignore quota errors
  }
}

export function loadActiveTribeLocal(): TribeDraft | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCAL_TRIBE_KEY);
    if (!raw) return null;
    return normalizeTribeDraft(JSON.parse(raw) as Partial<TribeDraft>);
  } catch {
    return null;
  }
}

export function getTribeEmblemGlyph(id: TribeEmblemId): string {
  return TRIBE_EMBLEMS.find((e) => e.id === id)?.glyph ?? '◉';
}

/**
 * Publishes a sovereign Tribe / Clan record directly to the founder's ATProto PDS!
 */
export async function publishTribeToPds(
  atproto: BlueplateAtprotoClient,
  draft: TribeDraft,
): Promise<{ uri: string; rkey: string; record: TribeRecord }> {
  const identity = atproto.getIdentity();
  if (!identity) throw new Error('Sign in with Bluesky first to publish your Tribe');

  const clean = normalizeTribeDraft(draft);
  const record: TribeRecord = {
    ...clean,
    members: [identity.did],
    createdAt: new Date().toISOString(),
  };

  const created = await atproto.createRecord(
    TRIBE_COLLECTION,
    record as unknown as Record<string, unknown>,
  );
  saveActiveTribeLocal(clean);
  return { uri: created.uri, rkey: created.rkey, record };
}

/**
 * Builds a rich-text Bluesky Tribe Scrimmage Challenge post with exact UTF-8 link facets!
 */
export function buildTribeScrimPostPayload(params: {
  tribe: TribeDraft;
  tribeUri?: string | null;
  inviteUrl?: string | null;
  mapName?: string;
}): {
  text: string;
  facets: Array<{
    index: { byteStart: number; byteEnd: number };
    features: Array<{ $type: string; uri: string }>;
  }>;
} {
  const glyph = getTribeEmblemGlyph(params.tribe.emblem);
  const baseUrl =
    params.inviteUrl ??
    (params.tribeUri
      ? `https://blueplate.mike10010100.com/#tribe=${encodeURIComponent(params.tribeUri)}`
      : 'https://blueplate.mike10010100.com/');

  const arena = params.mapName ? ` on ${params.mapName}` : '';
  const prefix = `${glyph} [${params.tribe.tag}] ${params.tribe.name} is looking for a BLUEPLATE CTF scrim${arena}! "${params.tribe.motto}"\n\nDrop in: `;
  const text = `${prefix}${baseUrl}`;
  const enc = new TextEncoder();
  const byteStart = enc.encode(prefix).byteLength;
  const byteEnd = enc.encode(text).byteLength;

  return {
    text,
    facets: [
      {
        index: { byteStart, byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: baseUrl }],
      },
    ],
  };
}

export async function postTribeScrimChallengeToBluesky(
  atproto: BlueplateAtprotoClient,
  params: {
    tribe: TribeDraft;
    tribeUri?: string | null;
    inviteUrl?: string | null;
    mapName?: string;
  },
): Promise<{ uri: string }> {
  const payload = buildTribeScrimPostPayload(params);
  const res = await atproto.createRecord('app.bsky.feed.post', {
    text: payload.text,
    facets: payload.facets,
    createdAt: new Date().toISOString(),
  });
  return { uri: res.uri };
}

/**
 * Scans the public ATProto Relay + PDS repos for published `com.mike10010100.blueplate.tribe` clans!
 */
export async function fetchCommunityTribes(limit = 16): Promise<CommunityTribe[]> {
  try {
    const repoRes = await fetch(
      `${DEFAULT_RELAY_URL}/xrpc/com.atproto.sync.listReposByCollection?collection=${encodeURIComponent(TRIBE_COLLECTION)}&limit=${limit}`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!repoRes.ok) return [];
    const repoJson = (await repoRes.json()) as { repos?: Array<{ did: string }> };
    const dids = (repoJson.repos ?? []).map((r) => r.did).slice(0, limit);
    const out: CommunityTribe[] = [];

    await Promise.allSettled(
      dids.map(async (did) => {
        const listRes = await fetch(
          `${DEFAULT_PUBLIC_APPVIEW}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}&collection=${encodeURIComponent(TRIBE_COLLECTION)}&limit=2`,
          { signal: AbortSignal.timeout(4500) },
        );
        if (!listRes.ok) return;
        const listJson = (await listRes.json()) as {
          records?: Array<{ uri: string; value?: Partial<TribeRecord> }>;
        };
        let handle = did;
        try {
          const profRes = await fetch(
            `${DEFAULT_PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
            { signal: AbortSignal.timeout(3500) },
          );
          if (profRes.ok) {
            const p = (await profRes.json()) as { handle?: string };
            if (p.handle) handle = sanitizeHandle(p.handle, 64);
          }
        } catch {
          // keep DID fallback
        }
        for (const rec of listJson.records ?? []) {
          const val = rec.value;
          if (!val?.tag || !val.name) continue;
          const norm = normalizeTribeDraft(val);
          out.push({
            uri: rec.uri,
            did,
            founderHandle: handle,
            record: {
              ...norm,
              members: Array.isArray(val.members) ? val.members.slice(0, 32) : [did],
              createdAt: val.createdAt ?? new Date().toISOString(),
            },
          });
        }
      }),
    );

    out.sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt));
    return out;
  } catch {
    return [];
  }
}

export function extractTribeHashUri(): string | null {
  if (typeof window === 'undefined') return null;
  const h = window.location.hash;
  if (!h.includes('tribe=')) return null;
  const m = /tribe=([^&]+)/.exec(h);
  if (!m) return null;
  const uri = decodeURIComponent(m[1]);
  return parseAtUri(uri) ? uri : null;
}
