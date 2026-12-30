import { clamp, normalize3, type Vec3 } from '../sim/detMath';
import { buildEnterableBase, KATABATIC_SPIRE } from '../sim/terrain';
import type { MapDefinition, MapId, StaticBox } from '../sim/types';

function gauss2(x: number, z: number, cx: number, cz: number, sx: number, sz: number): number {
  const dx = (x - cx) / sx;
  const dz = (z - cz) / sz;
  return Math.exp(-0.5 * (dx * dx + dz * dz));
}

function makeNormalFn(heightAt: (x: number, z: number) => number): (x: number, z: number) => Vec3 {
  return (x: number, z: number) => {
    const eps = 0.35;
    const hL = heightAt(x - eps, z);
    const hR = heightAt(x + eps, z);
    const hD = heightAt(x, z - eps);
    const hU = heightAt(x, z + eps);
    return normalize3(-(hR - hL) / (2 * eps), 1, -(hU - hD) / (2 * eps));
  };
}

function buildMirroredSpawns(
  heightAt: (x: number, z: number) => number,
  launchZ: number,
  zSign: number,
): Vec3[] {
  const pts: Array<[number, number]> = [
    [0, launchZ * zSign],
    [-26, (launchZ + 10) * zSign],
    [26, (launchZ + 10) * zSign],
    [-46, (launchZ + 22) * zSign],
    [46, (launchZ + 22) * zSign],
    [0, (launchZ + 92) * zSign],
  ];
  return pts.map(([x, z]) => ({ x, y: heightAt(x, z) + 2.0, z }));
}

function buildMirroredCapRoutes(
  heightAt: (x: number, z: number) => number,
  homeZAbs: number,
  flankX: number,
  fromTeam: 0 | 1,
): Vec3[][] {
  const homeZ = fromTeam === 0 ? homeZAbs : -homeZAbs;
  const enemyZ = -homeZ;
  const dir = Math.sign(enemyZ - homeZ);
  const mk = (pts: Array<[number, number]>): Vec3[] =>
    pts.map(([x, z]) => ({ x, y: heightAt(x, z) + 3.0, z }));
  return [
    mk([
      [-flankX * 0.55, homeZ + 32 * dir],
      [-flankX, homeZ * 0.42],
      [-flankX, 0],
      [-flankX * 0.95, enemyZ * 0.52],
      [-flankX * 0.45, enemyZ - 24 * dir],
      [0, enemyZ],
    ]),
    mk([
      [flankX * 0.55, homeZ + 32 * dir],
      [flankX, homeZ * 0.42],
      [flankX, 0],
      [flankX * 0.95, enemyZ * 0.52],
      [flankX * 0.45, enemyZ - 24 * dir],
      [0, enemyZ],
    ]),
    mk([
      [0, homeZ + 95 * dir],
      [0, 0],
      [0, enemyZ - 95 * dir],
      [0, enemyZ],
    ]),
  ];
}

function buildStandardDrones(heightAt: (x: number, z: number) => number, zScale: number): Vec3[] {
  const coords: Array<[number, number, number]> = [
    [0, 18, 175 * zScale],
    [-46, 22, 118 * zScale],
    [46, 22, 118 * zScale],
    [0, 24, 24 * zScale],
    [-110, 22, 60 * zScale],
    [110, 22, 60 * zScale],
    [-150, 20, -40 * zScale],
    [150, 20, -40 * zScale],
    [0, 24, -110 * zScale],
    [-52, 20, -175 * zScale],
    [52, 20, -175 * zScale],
    [0, 22, -230 * zScale],
  ];
  return coords.map(([x, hOff, z]) => ({ x, y: heightAt(x, z) + hOff, z }));
}

// ==================== MAP 2: SUNBURST CANYON (RED-ROCK DESERT MESA) ====================

const SUNBURST_HALF = 540;
function sunburstHeight(x: number, z: number): number {
  let h = 44.0 + 14.0 * Math.cos(x * 0.016) * Math.cos(z * 0.011);
  // Blazing fast central sandstone canyon trough!
  h -= 32.0 * gauss2(x, z, 0, 0, 74, 240);
  // Twin dramatic red-rock canyon walls framing the center chute (X = +/-135m)
  h += 48.0 * gauss2(x, z, -138, 0, 44, 155);
  h += 48.0 * gauss2(x, z, 138, 0, 44, 155);
  // Sweeping outer canyon rim bowls (X = +/-240m) for huge flank speed-runs
  h -= 24.0 * gauss2(x, z, -235, 0, 58, 220);
  h -= 24.0 * gauss2(x, z, 235, 0, 58, 220);
  // Immediate downhill launch drops from elevated desert mesas (Z = +/-325m)
  const bS = gauss2(x, z, 0, 325, 72, 52);
  const bN = gauss2(x, z, 0, -325, 72, 52);
  const blend = clamp(bS + bN, 0, 1);
  h = h * (1 - blend * 0.82) + 68.0 * (blend * 0.82);
  // High sandstone backstops behind bases
  h += 50.0 * gauss2(x, z, 0, 445, 165, 56);
  h += 50.0 * gauss2(x, z, 0, -445, 165, 56);
  const r = Math.hypot(x / (SUNBURST_HALF * 0.92), z / (SUNBURST_HALF * 0.95));
  if (r > 0.8) {
    const t = Math.tanh((r - 0.8) * 3.0);
    h += t * t * 76.0;
  }
  return h;
}

export const SUNBURST_CANYON: MapDefinition = (() => {
  const normalAt = makeNormalFn(sunburstHeight);
  const structures: StaticBox[] = [];
  buildEnterableBase(structures, sunburstHeight, 320, 0x3b241d, 0x5c3627);
  // Twin canyon rock-arch span pillars at Z = +/-95m
  for (const zOff of [-92, 92]) {
    for (const xSign of [-1, 1]) {
      const px = 56 * xSign;
      const py = sunburstHeight(px, zOff);
      structures.push({
        id: `canyon-pillar-${zOff}-${xSign}`,
        minX: px - 6,
        maxX: px + 6,
        minY: py - 8,
        maxY: py + 38,
        minZ: zOff - 6,
        maxZ: zOff + 6,
        colorHex: 0x733a24,
        accentHex: 0xffb84d,
        kind: 'spire',
      });
    }
    const ay = Math.max(sunburstHeight(-56, zOff), sunburstHeight(56, zOff));
    structures.push({
      id: `canyon-arch-${zOff}`,
      minX: -60,
      maxX: 60,
      minY: ay + 32,
      maxY: ay + 38,
      minZ: zOff - 5,
      maxZ: zOff + 5,
      colorHex: 0x5c2e1c,
      accentHex: 0xffa630,
      kind: 'arch',
    });
  }
  // Signature high-clearance Sandstone Canyon Tunnel Canopy over center chute + twin mesa ski-ramps
  const midY = sunburstHeight(0, 0);
  structures.push({
    id: 'canyon-tunnel-roof',
    minX: -48,
    maxX: 48,
    minY: midY + 28,
    maxY: midY + 32,
    minZ: -26,
    maxZ: 26,
    colorHex: 0x693420,
    accentHex: 0xffb84d,
    kind: 'arch',
  });
  for (const zSign of [-1, 1]) {
    const ry = sunburstHeight(0, 44 * zSign);
    structures.push({
      id: `canyon-ramp-${zSign}`,
      minX: -12,
      maxX: 12,
      minY: ry - 1.0,
      maxY: ry + 7.5,
      minZ: 44 * zSign - 10,
      maxZ: 44 * zSign + 10,
      colorHex: 0x7a3d24,
      accentHex: 0xffb84d,
      kind: 'ramp',
      rampDir: zSign > 0 ? '-z' : '+z',
    });
  }
  return {
    id: 'sunburst-canyon',
    name: 'Sunburst Canyon',
    subtitle: 'Red-Rock Desert Mesa · Twin Sandstone Arches · High-Speed Canyon',
    halfExtent: SUNBURST_HALF,
    theme: {
      biome: 'canyon',
      skyHorizonHex: 0xfad2a8,
      skyMidHex: 0xd97d4a,
      skyZenithHex: 0x3b2c5e,
      fogHex: 0xe6ad80,
      fogDensity: 0.00084,
      sunDir: [-0.55, 0.56, 0.42],
      valleyHex: 0xc26e44,
      midTerrainHex: 0xde9362,
      peakHex: 0xf2bf8c,
      rockDarkHex: 0x5e2618,
      rockLightHex: 0x9e482b,
      contourHex: 0xffc14d,
      gridHex: 0xf09348,
      propType: 'mesa',
      mountainBaseHex: 0x6b2e1e,
      mountainCapHex: 0xe89c68,
    },
    parTimesMs: { gold: 15_800, silver: 20_500, bronze: 26_500 },
    rabbitSpawn: { x: 0, y: sunburstHeight(0, 0) + 4.5, z: 0 },
    heightAt: sunburstHeight,
    normalAt,
    flagHome: [
      { x: 0, y: sunburstHeight(0, 320) + 1.6, z: 320 },
      { x: 0, y: sunburstHeight(0, -320) + 1.6, z: -320 },
    ],
    spawns: [
      buildMirroredSpawns(sunburstHeight, 282, 1),
      buildMirroredSpawns(sunburstHeight, 282, -1),
    ],
    capRoutes: [
      buildMirroredCapRoutes(sunburstHeight, 320, 225, 0),
      buildMirroredCapRoutes(sunburstHeight, 320, 225, 1),
    ],
    structures,
    droneAnchors: buildStandardDrones(sunburstHeight, 0.95),
  };
})();

// ==================== MAP 3: CROSSFIRE PLATFORMS (HOVERING SKY-SHIPS OVER TURQUOISE BOWL) ====================

const CROSSFIRE_HALF = 500;
function crossfireHeight(x: number, z: number): number {
  // Deep sweeping turquoise ocean-crystal bowl beneath two hovering sci-fi cruiser ship decks!
  let h =
    42.0 - 30.0 * gauss2(x, z, 0, 0, 195, 225) + 10.0 * Math.cos(x * 0.018) * Math.sin(z * 0.015);
  // Sweeping sidehill launch lips along E/W edges for huge aerial orbits up to the hovering ships!
  h += 38.0 * gauss2(x, z, -245, 0, 68, 220);
  h += 38.0 * gauss2(x, z, 245, 0, 68, 220);
  // Sweeping launch ridges behind each ship
  h += 46.0 * gauss2(x, z, 0, 380, 160, 65);
  h += 46.0 * gauss2(x, z, 0, -380, 160, 65);
  const r = Math.hypot(x / (CROSSFIRE_HALF * 0.92), z / (CROSSFIRE_HALF * 0.94));
  if (r > 0.8) {
    const t = Math.tanh((r - 0.8) * 3.1);
    h += t * t * 66.0;
  }
  return h;
}

export const CROSSFIRE_PLATFORMS: MapDefinition = (() => {
  const normalAt = makeNormalFn(crossfireHeight);
  const structures: StaticBox[] = [];
  const deckY = 58.0;
  for (const { team, zSign, accent } of [
    { team: 0 as const, zSign: 1, accent: 0x00e8ff },
    { team: 1 as const, zSign: -1, accent: 0xff365d },
  ]) {
    const bz = 248 * zSign;
    // Hovering Cruiser Main Flight Deck (solid elevated platform!)
    structures.push({
      id: `ship-deck-${team}`,
      minX: -36,
      maxX: 36,
      minY: deckY - 6,
      maxY: deckY,
      minZ: bz - 22,
      maxZ: bz + 22,
      colorHex: 0x1e354d,
      accentHex: accent,
      team,
      kind: 'base',
    });
    // Flag stand directly on the cruiser bow deck!
    structures.push({
      id: `stand-${team}`,
      minX: -9,
      maxX: 9,
      minY: deckY,
      maxY: deckY + 1.4,
      minZ: bz - 9,
      maxZ: bz + 9,
      colorHex: 0x142638,
      accentHex: accent,
      team,
      kind: 'stand',
    });
    // Lower Cruiser Engineering Deck beneath each hovering ship + bow ski-ramps!
    structures.push({
      id: `ship-eng-deck-${team}`,
      minX: -24,
      maxX: 24,
      minY: deckY - 14,
      maxY: deckY - 12,
      minZ: bz - 14,
      maxZ: bz + 14,
      colorHex: 0x16293d,
      accentHex: accent,
      team,
      kind: 'base',
    });
    for (const xSign of [-1, 1]) {
      structures.push({
        id: `ship-bow-ramp-${team}-${xSign > 0 ? 'e' : 'w'}`,
        minX: xSign * 22 - 5,
        maxX: xSign * 22 + 5,
        minY: deckY - 12,
        maxY: deckY,
        minZ: zSign > 0 ? bz - 32 : bz + 14,
        maxZ: zSign > 0 ? bz - 14 : bz + 32,
        colorHex: 0x264361,
        accentHex: accent,
        team,
        kind: 'ramp',
        rampDir: zSign > 0 ? '+z' : '-z',
      });
    }
    // Twin bridge radar towers on ship stern
    for (const xSign of [-1, 1]) {
      structures.push({
        id: `tower-${team}-${xSign > 0 ? 'e' : 'w'}`,
        minX: xSign * 26 - 6,
        maxX: xSign * 26 + 6,
        minY: deckY,
        maxY: deckY + 18,
        minZ: bz + 12 * zSign - 6,
        maxZ: bz + 12 * zSign + 6,
        colorHex: 0x284463,
        accentHex: accent,
        team,
        kind: 'tower',
      });
    }
  }
  // Midfield sky-gate pylons
  for (const xSign of [-1, 1]) {
    const py = crossfireHeight(xSign * 64, 0);
    structures.push({
      id: `cf-spire-${xSign}`,
      minX: xSign * 64 - 5,
      maxX: xSign * 64 + 5,
      minY: py - 6,
      maxY: py + 44,
      minZ: -5,
      maxZ: 5,
      colorHex: 0x203c52,
      accentHex: 0x4df5d8,
      kind: 'spire',
    });
  }

  const shipSpawns = (zSign: number): Vec3[] => {
    const bz = 248 * zSign;
    return [
      // Primary spawn right on the front bow launch lip overlooking the 46m plunge into the bowl!
      { x: 0, y: deckY + 1.5, z: bz - 16 * zSign },
      { x: -22, y: deckY + 1.5, z: bz - 12 * zSign },
      { x: 22, y: deckY + 1.5, z: bz - 12 * zSign },
      { x: -30, y: crossfireHeight(-30, bz + 38 * zSign) + 2, z: bz + 38 * zSign },
      { x: 30, y: crossfireHeight(30, bz + 38 * zSign) + 2, z: bz + 38 * zSign },
      { x: 0, y: deckY + 1.5, z: bz + 14 * zSign },
    ];
  };

  return {
    id: 'crossfire-platforms',
    name: 'Crossfire Platforms',
    subtitle: 'Hovering Cruiser Ships · Turquoise Deep Bowl · Pure Air Duels',
    halfExtent: CROSSFIRE_HALF,
    theme: {
      biome: 'ocean',
      skyHorizonHex: 0xb8f4f0,
      skyMidHex: 0x2899b8,
      skyZenithHex: 0x0a2e4d,
      fogHex: 0x7fd6d9,
      fogDensity: 0.00078,
      sunDir: [0.42, 0.76, 0.36],
      valleyHex: 0x1c99a8,
      midTerrainHex: 0x62ccd1,
      peakHex: 0xd9f5f0,
      rockDarkHex: 0x1b3c4d,
      rockLightHex: 0x3a6a7d,
      contourHex: 0x45ffdf,
      gridHex: 0x52e0d6,
      propType: 'pylon',
      mountainBaseHex: 0x1d4d63,
      mountainCapHex: 0xbef5f0,
    },
    parTimesMs: { gold: 14_500, silver: 19_000, bronze: 25_000 },
    rabbitSpawn: { x: 0, y: crossfireHeight(0, 0) + 5.0, z: 0 },
    heightAt: crossfireHeight,
    normalAt,
    flagHome: [
      { x: 0, y: deckY + 1.6, z: 248 },
      { x: 0, y: deckY + 1.6, z: -248 },
    ],
    spawns: [shipSpawns(1), shipSpawns(-1)],
    capRoutes: [
      buildMirroredCapRoutes(crossfireHeight, 248, 175, 0),
      buildMirroredCapRoutes(crossfireHeight, 248, 175, 1),
    ],
    structures,
    droneAnchors: buildStandardDrones(crossfireHeight, 0.8),
  };
})();

// ==================== MAP 4: RAINDANCE BASIN (EMERALD MISTY HIGHLANDS) ====================

const RAINDANCE_HALF = 560;
function raindanceHeight(x: number, z: number): number {
  let h = 46.0 + 18.0 * Math.cos(x * 0.0125) * Math.cos(z * 0.011) + 9.0 * Math.sin(x * 0.022);
  // Wide twin green flank valleys + sweeping midfield basin
  h -= 30.0 * gauss2(x, z, -160, 0, 88, 250);
  h -= 30.0 * gauss2(x, z, 160, 0, 88, 250);
  h -= 28.0 * gauss2(x, z, 0, 175, 110, 72);
  h -= 28.0 * gauss2(x, z, 0, -175, 110, 72);
  // Iconic Raindance twin midfield hillocks framing fast diagonal routes
  h += 34.0 * gauss2(x, z, -68, 52, 46, 48);
  h += 34.0 * gauss2(x, z, 68, -52, 46, 48);
  // Elevated highland base ridges
  const bS = gauss2(x, z, 0, 340, 74, 58);
  const bN = gauss2(x, z, 0, -340, 74, 58);
  const blend = clamp(bS + bN, 0, 1);
  h = h * (1 - blend * 0.78) + 68.0 * (blend * 0.78);
  h += 52.0 * gauss2(x, z, 0, 460, 180, 58);
  h += 52.0 * gauss2(x, z, 0, -460, 180, 58);
  const r = Math.hypot(x / (RAINDANCE_HALF * 0.92), z / (RAINDANCE_HALF * 0.95));
  if (r > 0.8) {
    const t = Math.tanh((r - 0.8) * 3.0);
    h += t * t * 68.0;
  }
  return h;
}

export const RAINDANCE_BASIN: MapDefinition = (() => {
  const normalAt = makeNormalFn(raindanceHeight);
  const structures: StaticBox[] = [];
  buildEnterableBase(structures, raindanceHeight, 336, 0x1e2e2a, 0x2c423b);
  // Central highland relay spire + twin ski-ramps
  const midY = raindanceHeight(0, 0);
  structures.push({
    id: 'rd-mid-spire',
    minX: -6,
    maxX: 6,
    minY: midY - 6,
    maxY: midY + 34,
    minZ: -6,
    maxZ: 6,
    colorHex: 0x263b35,
    accentHex: 0x52ff9a,
    kind: 'spire',
  });
  for (const xSign of [-1, 1]) {
    const ry = raindanceHeight(xSign * 26, 0);
    structures.push({
      id: `rd-ramp-${xSign}`,
      minX: xSign * 26 - 8,
      maxX: xSign * 26 + 8,
      minY: ry - 1.0,
      maxY: ry + 7.0,
      minZ: -9,
      maxZ: 9,
      colorHex: 0x2c4a40,
      accentHex: 0x52ff9a,
      kind: 'ramp',
      rampDir: xSign > 0 ? '-x' : '+x',
    });
  }
  return {
    id: 'raindance-basin',
    name: 'Raindance Basin',
    subtitle: 'Emerald Misty Highlands · Sweeping Flank Bowls · Classic Tribes 2',
    halfExtent: RAINDANCE_HALF,
    theme: {
      biome: 'highlands',
      skyHorizonHex: 0xb7d4d6,
      skyMidHex: 0x4b7885,
      skyZenithHex: 0x162b38,
      fogHex: 0x8fb2b5,
      fogDensity: 0.00096,
      sunDir: [0.35, 0.58, -0.46],
      valleyHex: 0x245e47,
      midTerrainHex: 0x448c5f,
      peakHex: 0x88b882,
      rockDarkHex: 0x222e36,
      rockLightHex: 0x485b66,
      contourHex: 0x5effa8,
      gridHex: 0x62d998,
      propType: 'cypress',
      mountainBaseHex: 0x22383b,
      mountainCapHex: 0x739c88,
    },
    parTimesMs: { gold: 17_500, silver: 22_500, bronze: 29_000 },
    rabbitSpawn: { x: 0, y: raindanceHeight(0, 0) + 36, z: 0 },
    heightAt: raindanceHeight,
    normalAt,
    flagHome: [
      { x: 0, y: raindanceHeight(0, 336) + 1.6, z: 336 },
      { x: 0, y: raindanceHeight(0, -336) + 1.6, z: -336 },
    ],
    spawns: [
      buildMirroredSpawns(raindanceHeight, 294, 1),
      buildMirroredSpawns(raindanceHeight, 294, -1),
    ],
    capRoutes: [
      buildMirroredCapRoutes(raindanceHeight, 336, 170, 0),
      buildMirroredCapRoutes(raindanceHeight, 336, 170, 1),
    ],
    structures,
    droneAnchors: buildStandardDrones(raindanceHeight, 1.0),
  };
})();

// ==================== MAP 5: CRUCIBLE HALFPIPE (VOLCANIC OBSIDIAN ARENA BOWL) ====================

const CRUCIBLE_HALF = 400;
function crucibleHeight(x: number, z: number): number {
  // Deep, fast symmetrical skate-bowl / halfpipe engineered for Arena, Rabbit & 350 km/h loops!
  const nx = x / 185;
  const nz = z / 215;
  const bowlR = Math.hypot(nx, nz);
  let h = 14.0 + Math.min(2.1, bowlR * bowlR) * 38.0;
  // Twin launch pads on the high north & south halfpipe coping lips!
  const lipS = gauss2(x, z, 0, 225, 58, 42);
  const lipN = gauss2(x, z, 0, -225, 58, 42);
  const lipBlend = clamp(lipS + lipN, 0, 1);
  h = h * (1 - lipBlend * 0.6) + 64.0 * (lipBlend * 0.6);
  // Subtle center launch mogul for stylish midair spins & Rabbit jumps
  h += 12.0 * gauss2(x, z, 0, 0, 32, 32);
  const r = Math.hypot(x / (CRUCIBLE_HALF * 0.9), z / (CRUCIBLE_HALF * 0.92));
  if (r > 0.78) {
    const t = Math.tanh((r - 0.78) * 3.2);
    h += t * t * 62.0;
  }
  return h;
}

export const CRUCIBLE_BOWL: MapDefinition = (() => {
  const normalAt = makeNormalFn(crucibleHeight);
  const structures: StaticBox[] = [];
  for (const { team, zSign, accent } of [
    { team: 0 as const, zSign: 1, accent: 0x00e8ff },
    { team: 1 as const, zSign: -1, accent: 0xff365d },
  ]) {
    const bz = 220 * zSign;
    const by = crucibleHeight(0, bz);
    structures.push({
      id: `stand-${team}`,
      minX: -9,
      maxX: 9,
      minY: by - 5,
      maxY: by + 1.5,
      minZ: bz - 9,
      maxZ: bz + 9,
      colorHex: 0x1c1a24,
      accentHex: accent,
      team,
      kind: 'stand',
    });
  }
  // Twin quarterpipe launch kickers at north/south coping lips
  for (const zSign of [-1, 1]) {
    const ry = crucibleHeight(0, 140 * zSign);
    structures.push({
      id: `crucible-ramp-${zSign}`,
      minX: -12,
      maxX: 12,
      minY: ry - 1.0,
      maxY: ry + 8.0,
      minZ: 140 * zSign - 10,
      maxZ: 140 * zSign + 10,
      colorHex: 0x2b2236,
      accentHex: 0xff5a26,
      kind: 'ramp',
      rampDir: zSign > 0 ? '+z' : '-z',
    });
  }
  // 4 dramatic obsidian lava-accent arena spires ringing the halfpipe
  for (const [sx, sz] of [
    [-125, 110],
    [125, 110],
    [-125, -110],
    [125, -110],
  ]) {
    const sy = crucibleHeight(sx, sz);
    structures.push({
      id: `crucible-spire-${sx}-${sz}`,
      minX: sx - 6,
      maxX: sx + 6,
      minY: sy - 8,
      maxY: sy + 42,
      minZ: sz - 6,
      maxZ: sz + 6,
      colorHex: 0x1d1a26,
      accentHex: 0xff5a26,
      kind: 'spire',
    });
  }
  return {
    id: 'crucible-bowl',
    name: 'Crucible Halfpipe',
    subtitle: 'Volcanic Obsidian Skate-Bowl · Honor-Fusor Arena & Rabbit',
    halfExtent: CRUCIBLE_HALF,
    theme: {
      biome: 'volcanic',
      skyHorizonHex: 0xff8b59,
      skyMidHex: 0x5c2447,
      skyZenithHex: 0x110b24,
      fogHex: 0x70344c,
      fogDensity: 0.00095,
      sunDir: [0.58, 0.42, 0.48],
      valleyHex: 0x2a2438,
      midTerrainHex: 0x453b54,
      peakHex: 0x6e596e,
      rockDarkHex: 0x171320,
      rockLightHex: 0x3b2c40,
      contourHex: 0xff5e2b,
      gridHex: 0x38e8ff,
      propType: 'spire',
      mountainBaseHex: 0x1e1629,
      mountainCapHex: 0xff6230,
    },
    parTimesMs: { gold: 11_800, silver: 15_500, bronze: 20_500 },
    rabbitSpawn: { x: 0, y: crucibleHeight(0, 0) + 4.5, z: 0 },
    heightAt: crucibleHeight,
    normalAt,
    flagHome: [
      { x: 0, y: crucibleHeight(0, 220) + 1.6, z: 220 },
      { x: 0, y: crucibleHeight(0, -220) + 1.6, z: -220 },
    ],
    spawns: [
      buildMirroredSpawns(crucibleHeight, 182, 1),
      buildMirroredSpawns(crucibleHeight, 182, -1),
    ],
    capRoutes: [
      buildMirroredCapRoutes(crucibleHeight, 220, 125, 0),
      buildMirroredCapRoutes(crucibleHeight, 220, 125, 1),
    ],
    structures,
    droneAnchors: buildStandardDrones(crucibleHeight, 0.65),
  };
})();

export const ALL_MAPS: readonly MapDefinition[] = [
  KATABATIC_SPIRE,
  SUNBURST_CANYON,
  CROSSFIRE_PLATFORMS,
  RAINDANCE_BASIN,
  CRUCIBLE_BOWL,
];

export const MAPS_BY_ID: Record<Exclude<MapId, 'custom'>, MapDefinition> = {
  'katabatic-spire': KATABATIC_SPIRE,
  'sunburst-canyon': SUNBURST_CANYON,
  'crossfire-platforms': CROSSFIRE_PLATFORMS,
  'raindance-basin': RAINDANCE_BASIN,
  'crucible-bowl': CRUCIBLE_BOWL,
};

let activeCustomMap: MapDefinition | null = null;

export function setActiveCustomMap(map: MapDefinition | null): void {
  activeCustomMap = map;
}

export function getActiveCustomMap(): MapDefinition | null {
  return activeCustomMap;
}

export function getMapById(id: string): MapDefinition {
  if (id === 'custom') {
    return activeCustomMap ?? KATABATIC_SPIRE;
  }
  return (MAPS_BY_ID as Record<string, MapDefinition>)[id] ?? KATABATIC_SPIRE;
}
