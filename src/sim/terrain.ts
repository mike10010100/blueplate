import { clamp, normalize3, type Vec3 } from './detMath';
import type { MapDefinition, StaticBox } from './types';

/**
 * Katabatic Spire — Smooth C^2 Analytical Alpine Bowl Map
 *
 * Designed specifically for exhilarating 200-350 km/h Tribes skiing:
 * - Zero triangle-edge snags (continuous analytical elevation & exact gradient normals)
 * - Mirrored Diamond Sword (+Z = +320m) and Blood Eagle (-Z = -320m) elevated snow bases
 * - Two butter-smooth sidehill speed-bowls (X = +/-175m) curving cleanly into each base stand
 * - Central rolling saddle & flanking ridges for intense midair Spinfusor dueling
 * - Natural towering outer alpine bowl perimeter that gently banks skiers back into play
 */
const HALF_EXTENT = 560;

function gauss2(x: number, z: number, cx: number, cz: number, sx: number, sz: number): number {
  const dx = (x - cx) / sx;
  const dz = (z - cz) / sz;
  return Math.exp(-0.5 * (dx * dx + dz * dz));
}

export function katabaticHeight(x: number, z: number): number {
  // Base rolling harmonic terrain — large smooth wavelengths ideal for 200-320 km/h Tribes skiing
  let h =
    32.0 +
    22.0 * Math.cos(x * 0.0155) * Math.cos(z * 0.0115) +
    11.0 * Math.cos(x * 0.028) +
    9.5 * Math.cos(z * 0.021);

  // Carved sweeping speed-bowls running N-S on both flanks (X = +/-175m)
  h -= 38.0 * gauss2(x, z, -175, 0, 82, 230);
  h -= 38.0 * gauss2(x, z, 175, 0, 82, 230);

  // Deep central duel valley bowls at Z = +/-145m (classic launch-ramps right in front of bases!)
  h -= 30.0 * gauss2(x, z, 0, -145, 98, 72);
  h -= 30.0 * gauss2(x, z, 0, 145, 98, 72);

  // Iconic central ridge shoulders flanking a fast low-pass center chute
  h += 38.0 * gauss2(x, z, -68, 0, 46, 54);
  h += 38.0 * gauss2(x, z, 68, 0, 46, 54);
  h -= 14.0 * gauss2(x, z, 0, 0, 40, 62);

  // Elevated mirrored base plateaus at Z = +/-320m with clean flat stands & downhill launch aprons
  const baseSouth = gauss2(x, z, 0, 320, 62, 52);
  const baseNorth = gauss2(x, z, 0, -320, 62, 52);
  const baseBlend = clamp(baseSouth + baseNorth, 0, 1);
  h = h * (1 - baseBlend * 0.72) + 48.0 * (baseBlend * 0.72);

  // High back-bowls behind each base (Z = +/-455m) so cappers can dive back-to-front at 300+ km/h!
  h += 58.0 * gauss2(x, z, 0, 455, 165, 58);
  h += 58.0 * gauss2(x, z, 0, -455, 165, 58);

  // Smooth natural alpine mountain rim around the perimeter (capped cleanly so the bright sky stays wide open!)
  const r = Math.hypot(x / (HALF_EXTENT * 0.92), z / (HALF_EXTENT * 0.95));
  if (r > 0.82) {
    const t = clamp((r - 0.82) / 0.24, 0, 1.15);
    h += t * t * 68.0;
  }

  return h;
}

export function katabaticNormal(x: number, z: number): Vec3 {
  const eps = 0.35;
  const hL = katabaticHeight(x - eps, z);
  const hR = katabaticHeight(x + eps, z);
  const hD = katabaticHeight(x, z - eps);
  const hU = katabaticHeight(x, z + eps);
  const dhdx = (hR - hL) / (2 * eps);
  const dhdz = (hU - hD) / (2 * eps);
  return normalize3(-dhdx, 1, -dhdz);
}

function buildKatabaticStructures(): StaticBox[] {
  const s: StaticBox[] = [];
  const teams: Array<{ team: 0 | 1; zSign: number; accent: number }> = [
    { team: 0, zSign: 1, accent: 0x00e5ff }, // Diamond Sword (+Z)
    { team: 1, zSign: -1, accent: 0xff3b5c }, // Blood Eagle (-Z)
  ];

  for (const { team, zSign, accent } of teams) {
    const bz = 320 * zSign;
    const baseGround = katabaticHeight(0, bz);

    // Flag Stand Plinth
    s.push({
      id: `stand-${team}`,
      minX: -9,
      maxX: 9,
      minY: baseGround - 4,
      maxY: baseGround + 1.4,
      minZ: bz - 9,
      maxZ: bz + 9,
      colorHex: 0x1e2c3d,
      accentHex: accent,
      team,
      kind: 'stand',
    });

    // Twin Base Bastion Towers flanking the flag stand
    for (const xSign of [-1, 1]) {
      const tx = 26 * xSign;
      const tz = bz + 12 * zSign;
      const ty = katabaticHeight(tx, tz);
      s.push({
        id: `tower-${team}-${xSign > 0 ? 'e' : 'w'}`,
        minX: tx - 8,
        maxX: tx + 8,
        minY: ty - 6,
        maxY: ty + 22,
        minZ: tz - 8,
        maxZ: tz + 8,
        colorHex: 0x243447,
        accentHex: accent,
        team,
        kind: 'tower',
      });
    }

    // Rear Base Command Archway
    const az = bz + 34 * zSign;
    const ay = katabaticHeight(0, az);
    s.push({
      id: `base-wall-${team}`,
      minX: -22,
      maxX: 22,
      minY: ay - 6,
      maxY: ay + 14,
      minZ: az - 7,
      maxZ: az + 7,
      colorHex: 0x1a2838,
      accentHex: accent,
      team,
      kind: 'base',
    });
  }

  // Central Katabatic Spire Pylons flanking the center pass (dramatic visual landmarks!)
  for (const xSign of [-1, 1]) {
    const px = 42 * xSign;
    const py = katabaticHeight(px, 0);
    s.push({
      id: `mid-spire-${xSign > 0 ? 'e' : 'w'}`,
      minX: px - 5.5,
      maxX: px + 5.5,
      minY: py - 6,
      maxY: py + 36,
      minZ: -5.5,
      maxZ: 5.5,
      colorHex: 0x26384d,
      accentHex: 0x62f7ff,
      kind: 'spire',
    });
  }

  // Overhead central arch beam connecting the midfield spires (fly under or over!)
  const archBase = Math.max(katabaticHeight(-42, 0), katabaticHeight(42, 0));
  s.push({
    id: 'mid-arch-beam',
    minX: -46,
    maxX: 46,
    minY: archBase + 30,
    maxY: archBase + 36,
    minZ: -4.5,
    maxZ: 4.5,
    colorHex: 0x1e3044,
    accentHex: 0x38e8ff,
    kind: 'arch',
  });

  return s;
}

function buildSpawns(zSign: number): Vec3[] {
  const pts: Array<[number, number]> = [
    [0, 290 * zSign],
    [-22, 302 * zSign],
    [22, 302 * zSign],
    [-38, 326 * zSign],
    [38, 326 * zSign],
    [0, 354 * zSign],
  ];
  return pts.map(([x, z]) => ({ x, y: katabaticHeight(x, z) + 2.2, z }));
}

function buildCapRoutes(fromTeam: 0 | 1): Vec3[][] {
  const homeZ = fromTeam === 0 ? 320 : -320;
  const enemyZ = -homeZ;
  const dir = Math.sign(enemyZ - homeZ);

  const mk = (pts: Array<[number, number]>): Vec3[] =>
    pts.map(([x, z]) => ({ x, y: katabaticHeight(x, z) + 3.0, z }));

  return [
    // West flank high-speed bowl route
    mk([
      [-90, homeZ - 35 * dir],
      [-175, homeZ * 0.45],
      [-175, 0],
      [-165, enemyZ * 0.55],
      [-70, enemyZ + 25 * dir],
      [0, enemyZ],
    ]),
    // East flank high-speed bowl route
    mk([
      [90, homeZ - 35 * dir],
      [175, homeZ * 0.45],
      [175, 0],
      [165, enemyZ * 0.55],
      [70, enemyZ + 25 * dir],
      [0, enemyZ],
    ]),
    // Fast midfield valley dive route
    mk([
      [0, homeZ - 80 * dir],
      [0, 0],
      [0, enemyZ - 110 * dir],
      [0, enemyZ],
    ]),
  ];
}

function buildDroneAnchors(): Vec3[] {
  const coords: Array<[number, number, number]> = [
    [0, 22, 165],
    [-45, 24, 120],
    [45, 24, 120],
    [0, 28, 35],
    [-110, 22, 70],
    [110, 22, 70],
    [-165, 20, -40],
    [165, 20, -40],
    [0, 26, -110],
    [-55, 22, -185],
    [55, 22, -185],
    [0, 24, -255],
  ];
  return coords.map(([x, hOff, z]) => ({
    x,
    y: katabaticHeight(x, z) + hOff,
    z,
  }));
}

export const KATABATIC_SPIRE: MapDefinition = (() => {
  const dsStandY = katabaticHeight(0, 320) + 1.5;
  const beStandY = katabaticHeight(0, -320) + 1.5;
  return {
    id: 'katabatic-spire',
    name: 'Katabatic Spire',
    subtitle: 'Alpine Valley · Dual Speed-Bowls · Classic Mirrored CTF',
    halfExtent: HALF_EXTENT,
    heightAt: katabaticHeight,
    normalAt: katabaticNormal,
    flagHome: [
      { x: 0, y: dsStandY, z: 320 },
      { x: 0, y: beStandY, z: -320 },
    ],
    spawns: [buildSpawns(1), buildSpawns(-1)],
    capRoutes: [buildCapRoutes(0), buildCapRoutes(1)],
    structures: buildKatabaticStructures(),
    droneAnchors: buildDroneAnchors(),
  };
})();

/**
 * Resolve sphere-vs-static-AABB collision for structures (towers, flag stands, central arch).
 * Returns collision normal & pushes position/velocity cleanly outside.
 */
export function resolveStructureCollisions(
  pos: Vec3,
  vel: Vec3,
  radius: number,
  height: number,
  structures: readonly StaticBox[],
  skiing: boolean,
): { hitFloor: boolean; floorNormal: Vec3 } {
  let hitFloor = false;
  let floorNormal: Vec3 = { x: 0, y: 1, z: 0 };

  for (let i = 0; i < structures.length; i++) {
    const b = structures[i];
    // Quick vertical overlap check: player spans [pos.y, pos.y + height]
    if (pos.y + height <= b.minY || pos.y >= b.maxY + 0.05) continue;
    // Quick XZ overlap check
    if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX) continue;
    if (pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) continue;

    // Penetration distances on each axis
    const penTop = b.maxY - pos.y;
    const penBot = pos.y + height - b.minY;
    const penLeft = pos.x + radius - b.minX;
    const penRight = b.maxX - (pos.x - radius);
    const penFront = pos.z + radius - b.minZ;
    const penBack = b.maxZ - (pos.z - radius);

    const minPen = Math.min(penTop, penBot, penLeft, penRight, penFront, penBack);

    if (minPen === penTop && vel.y <= 4.0) {
      pos.y = b.maxY;
      if (vel.y < 0) vel.y = 0;
      hitFloor = true;
      floorNormal = { x: 0, y: 1, z: 0 };
    } else if (minPen === penBot) {
      pos.y = b.minY - height;
      if (vel.y > 0) vel.y = 0;
    } else if (minPen === penLeft) {
      pos.x = b.minX - radius;
      if (vel.x > 0) vel.x = skiing ? -vel.x * 0.25 : 0;
    } else if (minPen === penRight) {
      pos.x = b.maxX + radius;
      if (vel.x < 0) vel.x = skiing ? -vel.x * 0.25 : 0;
    } else if (minPen === penFront) {
      pos.z = b.minZ - radius;
      if (vel.z > 0) vel.z = skiing ? -vel.z * 0.25 : 0;
    } else {
      pos.z = b.maxZ + radius;
      if (vel.z < 0) vel.z = skiing ? -vel.z * 0.25 : 0;
    }
  }

  return { hitFloor, floorNormal };
}

/**
 * Test if a point segment hits terrain or any static structure.
 */
export function segmentHitsWorld(
  a: Vec3,
  b: Vec3,
  map: MapDefinition,
  steps = 4,
): { hit: boolean; pos: Vec3; normal: Vec3 } {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const z = a.z + (b.z - a.z) * t;

    const th = map.heightAt(x, z);
    if (y <= th) {
      return {
        hit: true,
        pos: { x, y: th + 0.05, z },
        normal: map.normalAt(x, z),
      };
    }

    for (let j = 0; j < map.structures.length; j++) {
      const s = map.structures[j];
      if (x >= s.minX && x <= s.maxX && y >= s.minY && y <= s.maxY && z >= s.minZ && z <= s.maxZ) {
        // Approximate nearest face normal
        const dMinX = Math.abs(x - s.minX);
        const dMaxX = Math.abs(s.maxX - x);
        const dMinY = Math.abs(y - s.minY);
        const dMaxY = Math.abs(s.maxY - y);
        const dMinZ = Math.abs(z - s.minZ);
        const dMaxZ = Math.abs(s.maxZ - z);
        const m = Math.min(dMinX, dMaxX, dMinY, dMaxY, dMinZ, dMaxZ);
        const normal: Vec3 =
          m === dMaxY
            ? { x: 0, y: 1, z: 0 }
            : m === dMinY
              ? { x: 0, y: -1, z: 0 }
              : m === dMinX
                ? { x: -1, y: 0, z: 0 }
                : m === dMaxX
                  ? { x: 1, y: 0, z: 0 }
                  : m === dMinZ
                    ? { x: 0, y: 0, z: -1 }
                    : { x: 0, y: 0, z: 1 };
        return { hit: true, pos: { x, y, z }, normal };
      }
    }
  }
  return { hit: false, pos: b, normal: { x: 0, y: 1, z: 0 } };
}
