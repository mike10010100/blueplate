import { fetchDailyDrandBeacon } from '@mike10010100/skygame-atproto/drand';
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

const DAILY_DRAND_CACHE_KEY = 'blueplate_drand_daily_v1';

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
 * Fetches today's UTC 00:00 public `drand` Quicknet beacon via `@mike10010100/skygame-atproto/drand`
 * (3-mirror League of Entropy failover + localStorage cache) so every BLUEPLATE player worldwide
 * gets the exact same verifiable Daily Featured Route without any centralized database.
 */
export async function fetchDrandDailyRoute(nowDate = new Date()): Promise<DailyRouteChallenge> {
  const beacon = await fetchDailyDrandBeacon({
    nowMs: nowDate.getTime(),
    cacheKey: DAILY_DRAND_CACHE_KEY,
    mirrors: ['https://api.drand.sh', 'https://drand.cloudflare.com'],
    timeoutMs: 3500,
  });
  return buildChallengeFromHex(
    beacon.dateUtc,
    beacon.round,
    beacon.randomness,
    beacon.anchored ? 'drand' : 'fallback',
  );
}
