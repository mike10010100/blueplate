import { clamp, normalize3, type Vec3 } from './detMath';
import type { MapDefinition, StaticBox } from './types';

/**
 * Katabatic Spire v2 — Art-Directed Alpine Ski Valley
 *
 * Key Playability & Feel Upgrades:
 * - Spawns sit on elevated launch aprons looking STRAIGHT DOWNHILL into a fast sweeping valley
 *   so holding Ski + Forward out of spawn immediately accelerates you to 160-220+ km/h in ~2.5s!
 * - Sweeping twin flank speed-bowls (X = +/-165m) + fast central chute under the monumental Spire Arch
 * - Continuous C^2 analytical surface -> zero polygon-edge snagging at 350+ km/h
 * - Sculpted multi-part Diamond Sword & Blood Eagle bases (flag plinths, angled bastions,
 *   twin radar towers, launch ramps, midfield Spire Arch, and flanking route pylons)
 */
const HALF_EXTENT = 560;

function gauss2(x: number, z: number, cx: number, cz: number, sx: number, sz: number): number {
  const dx = (x - cx) / sx;
  const dz = (z - cz) / sz;
  return Math.exp(-0.5 * (dx * dx + dz * dz));
}

export function katabaticHeight(x: number, z: number): number {
  // Base grand rolling alpine terrain (valleys sit around +4..+16m for crisp glacier-to-snow shading)
  let h = 48.0 + 16.0 * Math.cos(x * 0.014) * Math.cos(z * 0.0105) + 7.5 * Math.cos(x * 0.025);

  // Deep sweeping launch valleys IMMEDIATELY in front of both bases (Z = +/-185m)!
  // Dropping off the spawn ridge (+335m -> +185m) drops ~42 vertical meters straight into speed!
  h -= 34.0 * gauss2(x, z, 0, 185, 115, 76);
  h -= 34.0 * gauss2(x, z, 0, -185, 115, 76);

  // Twin giant N-S sidehill U-bowls (X = +/-170m) for 280+ km/h back-to-front cap routes
  h -= 36.0 * gauss2(x, z, -170, 0, 78, 240);
  h -= 36.0 * gauss2(x, z, 170, 0, 78, 240);

  // Central valley saddle & twin framing crags flanking the Spire Arch (center pass is FAST & LOW!)
  h += 44.0 * gauss2(x, z, -88, 0, 42, 54);
  h += 44.0 * gauss2(x, z, 88, 0, 42, 54);
  h -= 38.0 * gauss2(x, z, 0, 0, 46, 78);

  // Elevated mirrored base plateaus at Z = +/-345m (high overlook -> immediate downhill plunge!)
  const baseSouth = gauss2(x, z, 0, 345, 72, 56);
  const baseNorth = gauss2(x, z, 0, -345, 72, 56);
  const baseBlend = clamp(baseSouth + baseNorth, 0, 1);
  h = h * (1 - baseBlend * 0.78) + 70.0 * (baseBlend * 0.78);

  // Towering snow bowls behind each base (Z = +/-465m) for classic back-to-front 320 km/h cap dives
  h += 54.0 * gauss2(x, z, 0, 465, 175, 58);
  h += 54.0 * gauss2(x, z, 0, -465, 175, 58);

  // Smooth C^1 natural alpine mountain rim around the perimeter (zero ridge seam kink!)
  const r = Math.hypot(x / (HALF_EXTENT * 0.92), z / (HALF_EXTENT * 0.95));
  if (r > 0.8) {
    const t = Math.tanh((r - 0.8) * 3.1);
    h += t * t * 72.0;
  }

  return h;
}

export function katabaticNormal(x: number, z: number): Vec3 {
  const eps = 0.35;
  const hL = katabaticHeight(x - eps, z);
  const hR = katabaticHeight(x + eps, z);
  const hD = katabaticHeight(x, z - eps);
  const hU = katabaticHeight(x, z + eps);
  return normalize3(-(hR - hL) / (2 * eps), 1, -(hU - hD) / (2 * eps));
}

/**
 * Modular Enterable Two-Story Tribes Base:
 * - Flag Stand Plinth + Twin Bastion Towers
 * - Wide-open Generator Hangar (34m front bay + twin 5m rear ski-through tunnels)
 * - Second-story Sniper Deck roof with exterior skiable launch ramp
 */
export function buildEnterableBase(
  structures: StaticBox[],
  heightAt: (x: number, z: number) => number,
  bzAbs: number,
  colorDark: number,
  colorMid: number,
): void {
  const teams: Array<{ team: 0 | 1; zSign: number; accent: number }> = [
    { team: 0, zSign: 1, accent: 0x00e5ff },
    { team: 1, zSign: -1, accent: 0xff3b5c },
  ];

  for (const { team, zSign, accent } of teams) {
    const bz = bzAbs * zSign;
    const baseGround = heightAt(0, bz);

    // Flag Stand Plinth
    structures.push({
      id: `stand-${team}`,
      minX: -9.5,
      maxX: 9.5,
      minY: baseGround - 5,
      maxY: baseGround + 1.5,
      minZ: bz - 9.5,
      maxZ: bz + 9.5,
      colorHex: colorDark,
      accentHex: accent,
      team,
      kind: 'stand',
    });

    // Twin Base Bastion Towers flanking the flag stand
    for (const xSign of [-1, 1]) {
      const tx = 28 * xSign;
      const tz = bz + 12 * zSign;
      const ty = heightAt(tx, tz);
      structures.push({
        id: `tower-${team}-${xSign > 0 ? 'e' : 'w'}`,
        minX: tx - 7.5,
        maxX: tx + 7.5,
        minY: ty - 8,
        maxY: ty + 24,
        minZ: tz - 7.5,
        maxZ: tz + 7.5,
        colorHex: colorMid,
        accentHex: accent,
        team,
        kind: 'tower',
      });
    }

    // Enterable Two-Story Generator Hangar centered at (0, hz)
    const hz = bz + 34 * zSign;
    const hy = heightAt(0, hz);
    const roofBot = hy + 10.5;
    const roofTop = hy + 12.2;
    const backCenterZ = hz + 10 * zSign;

    // Left & right side walls (leaving wide 34m interior bay!)
    structures.push({
      id: `hangar-wall-l-${team}`,
      minX: -24,
      maxX: -17,
      minY: hy - 6,
      maxY: roofBot + 0.5,
      minZ: hz - 12,
      maxZ: hz + 12,
      colorHex: colorDark,
      accentHex: accent,
      team,
      kind: 'base',
    });
    structures.push({
      id: `hangar-wall-r-${team}`,
      minX: 17,
      maxX: 24,
      minY: hy - 6,
      maxY: roofBot + 0.5,
      minZ: hz - 12,
      maxZ: hz + 12,
      colorHex: colorDark,
      accentHex: accent,
      team,
      kind: 'base',
    });
    // Rear core wall leaving twin 5m ski-through escape tunnels at X = [-17..-12] and [12..17]
    structures.push({
      id: `hangar-back-${team}`,
      minX: -12,
      maxX: 12,
      minY: hy - 6,
      maxY: roofBot + 0.5,
      minZ: backCenterZ - 2,
      maxZ: backCenterZ + 2,
      colorHex: colorDark,
      accentHex: accent,
      team,
      kind: 'base',
    });
    // Second-story Sniper Deck roof slab
    structures.push({
      id: `hangar-roof-${team}`,
      minX: -24,
      maxX: 24,
      minY: roofBot,
      maxY: roofTop,
      minZ: hz - 12,
      maxZ: hz + 12,
      colorHex: colorMid,
      accentHex: accent,
      team,
      kind: 'base',
    });
    // Exterior Roof Launch Ski-Ramp rising from front apron straight onto Sniper Deck!
    const rampMinZ = zSign > 0 ? hz - 30 : hz + 12;
    const rampMaxZ = zSign > 0 ? hz - 12 : hz + 30;
    const lowZ = zSign > 0 ? rampMinZ : rampMaxZ;
    const apronY = Math.min(heightAt(-19, lowZ) - 0.5, hy + 0.5);
    structures.push({
      id: `hangar-ramp-${team}`,
      minX: -24,
      maxX: -14,
      minY: apronY,
      maxY: roofTop,
      minZ: rampMinZ,
      maxZ: rampMaxZ,
      colorHex: colorMid,
      accentHex: accent,
      team,
      kind: 'ramp',
      rampDir: zSign > 0 ? '+z' : '-z',
    });
  }
}

function buildKatabaticStructures(): StaticBox[] {
  const s: StaticBox[] = [];
  buildEnterableBase(s, katabaticHeight, 338, 0x1b2a3c, 0x26384d);

  // Monumental Central Katabatic Spire Pylons flanking the center chute
  for (const xSign of [-1, 1]) {
    const px = 46 * xSign;
    const py = katabaticHeight(px, 0);
    s.push({
      id: `mid-spire-${xSign > 0 ? 'e' : 'w'}`,
      minX: px - 5.5,
      maxX: px + 5.5,
      minY: py - 8,
      maxY: py + 42,
      minZ: -5.5,
      maxZ: 5.5,
      colorHex: 0x283b52,
      accentHex: 0x4df0ff,
      kind: 'spire',
    });
  }

  // Overhead central arch beam connecting the midfield spires
  const archBase = Math.max(katabaticHeight(-46, 0), katabaticHeight(46, 0));
  s.push({
    id: 'mid-arch-beam',
    minX: -50,
    maxX: 50,
    minY: archBase + 35,
    maxY: archBase + 41,
    minZ: -4.8,
    maxZ: 4.8,
    colorHex: 0x1f3248,
    accentHex: 0x38e8ff,
    kind: 'arch',
  });

  // Twin midfield aqueduct ski-lip kickers flanking the Spire Arch
  for (const xSign of [-1, 1]) {
    for (const zSign of [-1, 1]) {
      const rx = 30 * xSign;
      const rz = 22 * zSign;
      const ry = katabaticHeight(rx, rz);
      s.push({
        id: `mid-ramp-${xSign > 0 ? 'e' : 'w'}-${zSign > 0 ? 's' : 'n'}`,
        minX: rx - 6,
        maxX: rx + 6,
        minY: ry - 1.0,
        maxY: ry + 7.5,
        minZ: rz - 9,
        maxZ: rz + 9,
        colorHex: 0x263f57,
        accentHex: 0x38e8ff,
        kind: 'ramp',
        rampDir: zSign > 0 ? '-z' : '+z',
      });
    }
  }

  return s;
}

function buildSpawns(zSign: number): Vec3[] {
  // Spawn right on the downhill launch apron facing the open sweeping valley!
  const pts: Array<[number, number]> = [
    [0, 296 * zSign],
    [-26, 306 * zSign],
    [26, 306 * zSign],
    [-46, 322 * zSign],
    [46, 322 * zSign],
    [0, 396 * zSign],
  ];
  return pts.map(([x, z]) => ({ x, y: katabaticHeight(x, z) + 2.0, z }));
}

function buildCapRoutes(fromTeam: 0 | 1): Vec3[][] {
  const homeZ = fromTeam === 0 ? 338 : -338;
  const enemyZ = -homeZ;
  const dir = Math.sign(enemyZ - homeZ);

  const mk = (pts: Array<[number, number]>): Vec3[] =>
    pts.map(([x, z]) => ({ x, y: katabaticHeight(x, z) + 3.0, z }));

  return [
    mk([
      [-85, homeZ + 35 * dir],
      [-170, homeZ * 0.45],
      [-170, 0],
      [-165, enemyZ * 0.55],
      [-72, enemyZ - 25 * dir],
      [0, enemyZ],
    ]),
    mk([
      [85, homeZ + 35 * dir],
      [170, homeZ * 0.45],
      [170, 0],
      [165, enemyZ * 0.55],
      [72, enemyZ - 25 * dir],
      [0, enemyZ],
    ]),
    mk([
      [0, homeZ + 115 * dir],
      [0, 0],
      [0, enemyZ - 115 * dir],
      [0, enemyZ],
    ]),
  ];
}

function buildDroneAnchors(): Vec3[] {
  const coords: Array<[number, number, number]> = [
    [0, 18, 190],
    [-48, 22, 130],
    [48, 22, 130],
    [0, 24, 30],
    [-115, 22, 70],
    [115, 22, 70],
    [-168, 20, -40],
    [168, 20, -40],
    [0, 24, -120],
    [-55, 20, -195],
    [55, 20, -195],
    [0, 22, -265],
  ];
  return coords.map(([x, hOff, z]) => ({
    x,
    y: katabaticHeight(x, z) + hOff,
    z,
  }));
}

export const KATABATIC_SPIRE: MapDefinition = (() => {
  const dsStandY = katabaticHeight(0, 338) + 1.6;
  const beStandY = katabaticHeight(0, -338) + 1.6;
  return {
    id: 'katabatic-spire',
    name: 'Katabatic Spire',
    subtitle: 'Alpine Valley · Dual Speed-Bowls · Classic Mirrored CTF',
    halfExtent: HALF_EXTENT,
    theme: {
      biome: 'alpine',
      skyHorizonHex: 0xaddbf9,
      skyMidHex: 0x337fd1,
      skyZenithHex: 0x0d2961,
      fogHex: 0x8bc2e8,
      fogDensity: 0.00088,
      sunDir: [0.48, 0.64, 0.34],
      valleyHex: 0x52a8e0,
      midTerrainHex: 0xbfd9f2,
      peakHex: 0xe6f2fc,
      rockDarkHex: 0x243657,
      rockLightHex: 0x546e94,
      contourHex: 0x14adf5,
      gridHex: 0x3db8f0,
      propType: 'pine',
      mountainBaseHex: 0x2d486b,
      mountainCapHex: 0xd9eeff,
    },
    parTimesMs: { gold: 16_500, silver: 21_500, bronze: 28_000 },
    rabbitSpawn: { x: 0, y: katabaticHeight(0, 0) + 4.5, z: 0 },
    heightAt: katabaticHeight,
    normalAt: katabaticNormal,
    flagHome: [
      { x: 0, y: dsStandY, z: 338 },
      { x: 0, y: beStandY, z: -338 },
    ],
    spawns: [buildSpawns(1), buildSpawns(-1)],
    capRoutes: [buildCapRoutes(0), buildCapRoutes(1)],
    structures: buildKatabaticStructures(),
    droneAnchors: buildDroneAnchors(),
  };
})();

export function computeRampSurface(
  b: StaticBox,
  x: number,
  z: number,
): { y: number; normal: Vec3 } {
  const dir = b.rampDir ?? '+z';
  const sx = Math.max(0.01, b.maxX - b.minX);
  const sy = Math.max(0.01, b.maxY - b.minY);
  const sz = Math.max(0.01, b.maxZ - b.minZ);
  let t = 0;
  let normal: Vec3 = { x: 0, y: 1, z: 0 };
  if (dir === '+z') {
    t = clamp((z - b.minZ) / sz, 0, 1);
    normal = normalize3(0, sz, -sy);
  } else if (dir === '-z') {
    t = clamp((b.maxZ - z) / sz, 0, 1);
    normal = normalize3(0, sz, sy);
  } else if (dir === '+x') {
    t = clamp((x - b.minX) / sx, 0, 1);
    normal = normalize3(-sy, sx, 0);
  } else {
    t = clamp((b.maxX - x) / sx, 0, 1);
    normal = normalize3(sy, sx, 0);
  }
  return { y: b.minY + t * sy, normal };
}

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
    if (pos.y + height <= b.minY || pos.y >= b.maxY + 0.05) continue;
    if (pos.x + radius <= b.minX || pos.x - radius >= b.maxX) continue;
    if (pos.z + radius <= b.minZ || pos.z - radius >= b.maxZ) continue;

    if (b.kind === 'ramp') {
      const surf = computeRampSurface(b, pos.x, pos.z);
      if (pos.y <= surf.y + 0.35 && pos.y >= surf.y - 4.5) {
        pos.y = surf.y;
        const vn = vel.x * surf.normal.x + vel.y * surf.normal.y + vel.z * surf.normal.z;
        if (vn < 0) {
          const spdBefore = Math.hypot(vel.x, vel.y, vel.z);
          vel.x -= vn * surf.normal.x;
          vel.y -= vn * surf.normal.y;
          vel.z -= vn * surf.normal.z;
          if (skiing) {
            const spdAfter = Math.hypot(vel.x, vel.y, vel.z);
            if (spdAfter > 0.5 && spdBefore > spdAfter) {
              const sc = spdBefore / spdAfter;
              vel.x *= sc;
              vel.y *= sc;
              vel.z *= sc;
            }
          }
        }
        hitFloor = true;
        floorNormal = surf.normal;
      }
      continue;
    }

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
        if (s.kind === 'ramp') {
          const surf = computeRampSurface(s, x, z);
          if (y <= surf.y) {
            return { hit: true, pos: { x, y: surf.y + 0.04, z }, normal: surf.normal };
          }
          continue;
        }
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
