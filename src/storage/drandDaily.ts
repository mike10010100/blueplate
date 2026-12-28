import { ALL_MAPS } from '../content/maps';
import type { ArmorClassId, MapId, PackId } from '../sim/types';

export interface DailyRouteChallenge {
  dateKey: string;
  dailySeed: string;
  round: number;
  randomnessHex: string;
  mapId: MapId;
  armorClass: ArmorClassId;
  pack: PackId;
  seed: number;
  source: 'drand' | 'fallback';
}

// Public drand quicknet chain (3s verifiable randomness beacon)
const DRAND_QUICKNET_CHAIN = '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
const DRAND_GENESIS_SEC = 1692803367;
const DRAND_PERIOD_SEC = 3;

function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function buildChallengeFromHex(
  dateKey: string,
  round: number,
  randomnessHex: string,
  source: 'drand' | 'fallback',
): DailyRouteChallenge {
  const seed = Number.parseInt(randomnessHex.slice(0, 8), 16) >>> 0;
  const mapIdx = seed % ALL_MAPS.length;
  const map = ALL_MAPS[mapIdx];
  const classes: ArmorClassId[] = ['light', 'light', 'medium', 'light', 'heavy'];
  const armorClass = classes[(seed >>> 4) % classes.length];
  const pack: PackId =
    armorClass === 'heavy'
      ? (seed & 1) === 0
        ? 'downjet'
        : 'energy'
      : (seed >>> 8) % 3 === 0
        ? 'thrust'
        : 'downjet';

  return {
    dateKey,
    dailySeed: `${dateKey}:r${round}`,
    round,
    randomnessHex: randomnessHex.slice(0, 32),
    mapId: map.id,
    armorClass,
    pack,
    seed,
    source,
  };
}

/**
 * Fetches today's UTC 00:00 public `drand` quicknet beacon so every BLUEPLATE player worldwide
 * gets the exact same verifiable Daily Featured Route without any centralized database!
 */
export async function fetchDrandDailyRoute(nowDate = new Date()): Promise<DailyRouteChallenge> {
  const yyyy = nowDate.getUTCFullYear();
  const mm = String(nowDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(nowDate.getUTCDate()).padStart(2, '0');
  const dateKey = `${yyyy}-${mm}-${dd}`;

  // Round anchored cleanly to today's 00:00:00 UTC so everyone shares the exact same daily round
  const midnightUtcSec = Math.floor(
    Date.UTC(yyyy, nowDate.getUTCMonth(), nowDate.getUTCDate()) / 1000,
  );
  const targetRound = Math.max(
    1,
    Math.floor((midnightUtcSec - DRAND_GENESIS_SEC) / DRAND_PERIOD_SEC),
  );

  try {
    const url = `https://api.drand.sh/${DRAND_QUICKNET_CHAIN}/public/${targetRound}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const json = (await res.json()) as { round?: number; randomness?: string };
      if (typeof json.randomness === 'string' && /^[0-9a-f]{16,}$/i.test(json.randomness)) {
        return buildChallengeFromHex(
          dateKey,
          json.round ?? targetRound,
          json.randomness.toLowerCase(),
          'drand',
        );
      }
    }
  } catch {
    // Offline or blocked network -> clean deterministic UTC-date hash fallback
  }

  const h1 = fnv1a32(`blueplate-daily:${dateKey}:a`).toString(16).padStart(8, '0');
  const h2 = fnv1a32(`blueplate-daily:${dateKey}:b`).toString(16).padStart(8, '0');
  return buildChallengeFromHex(dateKey, targetRound, `${h1}${h2}${h1}${h2}`, 'fallback');
}
