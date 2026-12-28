import { clamp, normalize3, type Vec3 } from './detMath';
import type { BiomeKind, MapBiomeTheme, MapDefinition, StaticBox } from './types';

export const FORGE_GRID = 33; // 33x33 smooth Catmull-Rom control grid (1,089 samples)
export const FORGE_HALF_EXTENT = 480;

export type ForgeBrushTool = 'raise' | 'bowl' | 'smooth' | 'flatten' | 'spire' | 'arch';
export type ForgePresetId = 'twin-bowls' | 'grand-halfpipe' | 'canyon-chute' | 'flat';

export interface ForgeStructurePlacement {
  kind: 'spire' | 'tower' | 'arch';
  x: number;
  z: number;
}

export interface ForgeMapData {
  title: string;
  biome: BiomeKind;
  heights: Float32Array; // length = FORGE_GRID * FORGE_GRID, meters in [0..140]
  structures: ForgeStructurePlacement[];
}

export const BIOME_THEMES: Record<BiomeKind, MapBiomeTheme> = {
  alpine: {
    biome: 'alpine',
    skyHorizonHex: 0x9fd0f2,
    skyMidHex: 0x3b80c4,
    skyZenithHex: 0x0e2a57,
    fogHex: 0x8bc2e8,
    fogDensity: 0.00086,
    sunDir: [0.48, 0.64, 0.34],
    valleyHex: 0x52a8e0,
    midTerrainHex: 0xbfd9f2,
    peakHex: 0xe6f2fc,
    rockDarkHex: 0x243657,
    rockLightHex: 0x546e94,
    contourHex: 0x14adf5,
    gridHex: 0x3db8f0,
    propType: 'pine',
    mountainBaseHex: 0x1e3557,
    mountainCapHex: 0xdff0fc,
  },
  canyon: {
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
  ocean: {
    biome: 'ocean',
    skyHorizonHex: 0xb8f4f0,
    skyMidHex: 0x2899b8,
    skyZenithHex: 0x0a2e4d,
    fogHex: 0x8ad6df,
    fogDensity: 0.0008,
    sunDir: [0.42, 0.72, -0.32],
    valleyHex: 0x1b96a8,
    midTerrainHex: 0x5cd1cf,
    peakHex: 0xc4f5f0,
    rockDarkHex: 0x153d52,
    rockLightHex: 0x33708a,
    contourHex: 0x28f5e4,
    gridHex: 0x4de6dc,
    propType: 'pylon',
    mountainBaseHex: 0x133c52,
    mountainCapHex: 0xaef0eb,
  },
  highlands: {
    biome: 'highlands',
    skyHorizonHex: 0xbce6cc,
    skyMidHex: 0x4b8778,
    skyZenithHex: 0x132e36,
    fogHex: 0x99ccb4,
    fogDensity: 0.0009,
    sunDir: [0.38, 0.62, 0.52],
    valleyHex: 0x2b6e52,
    midTerrainHex: 0x56a374,
    peakHex: 0xbde0ba,
    rockDarkHex: 0x263830,
    rockLightHex: 0x4f6b5e,
    contourHex: 0x52f29c,
    gridHex: 0x63d696,
    propType: 'cypress',
    mountainBaseHex: 0x1c3b30,
    mountainCapHex: 0xa7d9b6,
  },
  volcanic: {
    biome: 'volcanic',
    skyHorizonHex: 0xff914d,
    skyMidHex: 0x7a2b34,
    skyZenithHex: 0x1c0d1f,
    fogHex: 0xb34b38,
    fogDensity: 0.00086,
    sunDir: [-0.45, 0.62, 0.48],
    valleyHex: 0x3b232e,
    midTerrainHex: 0x5c3640,
    peakHex: 0x8f5656,
    rockDarkHex: 0x1f141c,
    rockLightHex: 0x522e38,
    contourHex: 0xff702b,
    gridHex: 0xff9a3d,
    propType: 'spire',
    mountainBaseHex: 0x26121b,
    mountainCapHex: 0xd9532b,
  },
};

export function createForgeTemplate(
  preset: ForgePresetId,
  biome: BiomeKind = 'alpine',
): ForgeMapData {
  const heights = new Float32Array(FORGE_GRID * FORGE_GRID);
  const structures: ForgeStructurePlacement[] = [];

  for (let gz = 0; gz < FORGE_GRID; gz++) {
    for (let gx = 0; gx < FORGE_GRID; gx++) {
      const nx = (gx / (FORGE_GRID - 1)) * 2 - 1; // -1..1
      const nz = (gz / (FORGE_GRID - 1)) * 2 - 1; // -1..1
      let h = 42;

      if (preset === 'twin-bowls') {
        h = 46 - 24 * Math.exp(-((nx - 0.38) ** 2 / 0.14 + nz ** 2 / 0.45));
        h -= 24 * Math.exp(-((nx + 0.38) ** 2 / 0.14 + nz ** 2 / 0.45));
        h += 18 * Math.exp(-(nx ** 2 / 0.06 + nz ** 2 / 0.25));
        // Elevated launch pads at Z = +/- 0.62
        h += 24 * Math.exp(-(nx ** 2 / 0.08 + (Math.abs(nz) - 0.64) ** 2 / 0.04));
      } else if (preset === 'grand-halfpipe') {
        h = 18 + 58 * nx * nx + 24 * Math.max(0, Math.abs(nz) - 0.42) ** 2;
      } else if (preset === 'canyon-chute') {
        h = 54 - 36 * Math.exp(-(nx ** 2 / 0.09)) + 16 * Math.sin(nz * Math.PI * 2) * nx * nx;
        h += 22 * Math.exp(-(nx ** 2 / 0.1 + (Math.abs(nz) - 0.66) ** 2 / 0.04));
      } else {
        // Flat canvas with gentle perimeter rim
        h = 34;
      }

      // Smooth perimeter bowl walls
      const r = Math.hypot(nx, nz);
      if (r > 0.85) {
        h += (r - 0.85) * 120;
      }
      heights[gz * FORGE_GRID + gx] = clamp(h, 4, 135);
    }
  }

  if (preset === 'twin-bowls' || preset === 'canyon-chute') {
    structures.push({ kind: 'arch', x: 0, z: 0 });
  } else if (preset === 'grand-halfpipe') {
    structures.push({ kind: 'spire', x: -120, z: 0 }, { kind: 'spire', x: 120, z: 0 });
  }

  const presetNames: Record<ForgePresetId, string> = {
    'twin-bowls': 'Forged Twin Bowls',
    'grand-halfpipe': 'Forged Halfpipe',
    'canyon-chute': 'Forged Canyon Chute',
    flat: 'Custom Blank Arena',
  };

  return {
    title: presetNames[preset],
    biome,
    heights,
    structures,
  };
}

/**
 * Applies a smooth radial sculpting brush onto the 33×33 Forge heightfield,
 * optionally mirroring across (0, 0) for instant symmetrical CTF balance!
 */
export function applyForgeBrush(
  map: ForgeMapData,
  opts: {
    tool: ForgeBrushTool;
    gx: number; // 0..FORGE_GRID-1
    gz: number; // 0..FORGE_GRID-1
    radiusCells?: number;
    strength?: number;
    mirrorCtf?: boolean;
  },
): void {
  const rad = opts.radiusCells ?? 3.2;
  const strength = opts.strength ?? 9.0;
  const points: Array<[number, number]> = [[opts.gx, opts.gz]];
  if (opts.mirrorCtf) {
    const mx = FORGE_GRID - 1 - opts.gx;
    const mz = FORGE_GRID - 1 - opts.gz;
    if (Math.hypot(mx - opts.gx, mz - opts.gz) > 0.5) {
      points.push([mx, mz]);
    }
  }

  if (opts.tool === 'spire' || opts.tool === 'arch') {
    for (const [px, pz] of points) {
      const wx = ((px / (FORGE_GRID - 1)) * 2 - 1) * FORGE_HALF_EXTENT;
      const wz = ((pz / (FORGE_GRID - 1)) * 2 - 1) * FORGE_HALF_EXTENT;
      if (map.structures.length < 18) {
        map.structures.push({ kind: opts.tool, x: Math.round(wx), z: Math.round(wz) });
      }
    }
    return;
  }

  for (const [cx, cz] of points) {
    const minX = Math.max(1, Math.floor(cx - rad));
    const maxX = Math.min(FORGE_GRID - 2, Math.ceil(cx + rad));
    const minZ = Math.max(1, Math.floor(cz - rad));
    const maxZ = Math.min(FORGE_GRID - 2, Math.ceil(cz + rad));

    // Average height inside brush for smooth/flatten tools
    let avg = 0;
    let avgCount = 0;
    if (opts.tool === 'smooth' || opts.tool === 'flatten') {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (Math.hypot(x - cx, z - cz) <= rad) {
            avg += map.heights[z * FORGE_GRID + x];
            avgCount++;
          }
        }
      }
      avg = avgCount > 0 ? avg / avgCount : 36;
    }

    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const d = Math.hypot(x - cx, z - cz);
        if (d > rad) continue;
        const w = 0.5 * (1 + Math.cos((Math.PI * d) / rad)); // smooth C1 cosine falloff!
        const idx = z * FORGE_GRID + x;
        const cur = map.heights[idx];

        if (opts.tool === 'raise') {
          map.heights[idx] = clamp(cur + w * strength, 4, 135);
        } else if (opts.tool === 'bowl') {
          map.heights[idx] = clamp(cur - w * strength, 4, 135);
        } else if (opts.tool === 'smooth') {
          map.heights[idx] = clamp(cur + (avg - cur) * w * 0.55, 4, 135);
        } else if (opts.tool === 'flatten') {
          map.heights[idx] = clamp(cur + (avg - cur) * w * 0.85, 4, 135);
        }
      }
    }
  }
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Compiles any sculpted `ForgeMapData` into a silky-smooth C1 Catmull-Rom `MapDefinition`
 * ready for live 3D skiing, CTF, Rabbit, Time Trials, Base Play, Vehicles & SkyMatch multiplayer!
 */
export function buildMapDefinitionFromForge(data: ForgeMapData): MapDefinition {
  const grid = FORGE_GRID;
  const heights = new Float32Array(data.heights);
  const sampleGrid = (gx: number, gz: number): number => {
    const cx = Math.max(0, Math.min(grid - 1, gx));
    const cz = Math.max(0, Math.min(grid - 1, gz));
    return heights[cz * grid + cx];
  };

  const heightAt = (x: number, z: number): number => {
    const u = clamp((x + FORGE_HALF_EXTENT) / (2 * FORGE_HALF_EXTENT), 0, 1) * (grid - 1);
    const v = clamp((z + FORGE_HALF_EXTENT) / (2 * FORGE_HALF_EXTENT), 0, 1) * (grid - 1);
    const ix = Math.floor(u);
    const iz = Math.floor(v);
    const tx = u - ix;
    const tz = v - iz;

    const r0 = catmullRom(
      sampleGrid(ix - 1, iz - 1),
      sampleGrid(ix, iz - 1),
      sampleGrid(ix + 1, iz - 1),
      sampleGrid(ix + 2, iz - 1),
      tx,
    );
    const r1 = catmullRom(
      sampleGrid(ix - 1, iz),
      sampleGrid(ix, iz),
      sampleGrid(ix + 1, iz),
      sampleGrid(ix + 2, iz),
      tx,
    );
    const r2 = catmullRom(
      sampleGrid(ix - 1, iz + 1),
      sampleGrid(ix, iz + 1),
      sampleGrid(ix + 1, iz + 1),
      sampleGrid(ix + 2, iz + 1),
      tx,
    );
    const r3 = catmullRom(
      sampleGrid(ix - 1, iz + 2),
      sampleGrid(ix, iz + 2),
      sampleGrid(ix + 1, iz + 2),
      sampleGrid(ix + 2, iz + 2),
      tx,
    );
    return catmullRom(r0, r1, r2, r3, tz);
  };

  const normalAt = (x: number, z: number): Vec3 => {
    const eps = 1.0;
    const dx = (heightAt(x + eps, z) - heightAt(x - eps, z)) / (2 * eps);
    const dz = (heightAt(x, z + eps) - heightAt(x, z - eps)) / (2 * eps);
    return normalize3(-dx, 1, -dz);
  };

  const baseZ = 300;
  const structures: StaticBox[] = [];
  for (const { team, zSign, accent } of [
    { team: 0 as const, zSign: 1, accent: 0x00e8ff },
    { team: 1 as const, zSign: -1, accent: 0xff365d },
  ]) {
    const fz = baseZ * zSign;
    const fy = heightAt(0, fz);
    structures.push({
      id: `custom-stand-${team}`,
      minX: -9,
      maxX: 9,
      minY: fy - 1,
      maxY: fy + 1.4,
      minZ: fz - 9,
      maxZ: fz + 9,
      colorHex: 0x162638,
      accentHex: accent,
      team,
      kind: 'stand',
    });
    const bz = (baseZ + 38) * zSign;
    const by = heightAt(0, bz);
    structures.push({
      id: `custom-base-${team}`,
      minX: -18,
      maxX: 18,
      minY: by - 4,
      maxY: by + 16,
      minZ: bz - 10,
      maxZ: bz + 10,
      colorHex: 0x243448,
      accentHex: accent,
      team,
      kind: 'base',
    });
  }

  for (let i = 0; i < data.structures.length; i++) {
    const s = data.structures[i];
    const sy = heightAt(s.x, s.z);
    if (s.kind === 'arch') {
      structures.push({
        id: `forge-arch-${i}`,
        minX: s.x - 42,
        maxX: s.x + 42,
        minY: sy + 24,
        maxY: sy + 30,
        minZ: s.z - 5,
        maxZ: s.z + 5,
        colorHex: 0x263c54,
        accentHex: BIOME_THEMES[data.biome].contourHex,
        kind: 'arch',
      });
    } else {
      structures.push({
        id: `forge-spire-${i}`,
        minX: s.x - 6,
        maxX: s.x + 6,
        minY: sy - 6,
        maxY: sy + 34,
        minZ: s.z - 6,
        maxZ: s.z + 6,
        colorHex: 0x243b52,
        accentHex: BIOME_THEMES[data.biome].contourHex,
        kind: s.kind === 'tower' ? 'tower' : 'spire',
      });
    }
  }

  const makeSpawns = (zSign: number): Vec3[] => {
    const z0 = (baseZ - 26) * zSign;
    return [
      { x: 0, y: heightAt(0, z0) + 1.5, z: z0 },
      { x: -24, y: heightAt(-24, z0) + 1.5, z: z0 },
      { x: 24, y: heightAt(24, z0) + 1.5, z: z0 },
      { x: -16, y: heightAt(-16, (baseZ + 12) * zSign) + 1.5, z: (baseZ + 12) * zSign },
      { x: 16, y: heightAt(16, (baseZ + 12) * zSign) + 1.5, z: (baseZ + 12) * zSign },
    ];
  };

  const makeRoutes = (team: 0 | 1): Vec3[][] => {
    const s = team === 0 ? 1 : -1;
    const pt = (x: number, z: number): Vec3 => ({ x, y: heightAt(x, z) + 2, z });
    return [
      [pt(-150, 120 * s), pt(-150, -120 * s), pt(0, -baseZ * s), pt(150, 0), pt(0, baseZ * s)],
      [pt(150, 120 * s), pt(150, -120 * s), pt(0, -baseZ * s), pt(-150, 0), pt(0, baseZ * s)],
    ];
  };

  return {
    id: 'custom',
    name: data.title || 'Custom Forge Arena',
    subtitle: `Map Forge · ${data.biome.toUpperCase()} Custom Heightfield`,
    halfExtent: FORGE_HALF_EXTENT,
    theme: BIOME_THEMES[data.biome],
    parTimesMs: { gold: 15_500, silver: 20_500, bronze: 27_000 },
    rabbitSpawn: { x: 0, y: heightAt(0, 0) + 4.5, z: 0 },
    heightAt,
    normalAt,
    flagHome: [
      { x: 0, y: heightAt(0, baseZ) + 1.6, z: baseZ },
      { x: 0, y: heightAt(0, -baseZ) + 1.6, z: -baseZ },
    ],
    spawns: [makeSpawns(1), makeSpawns(-1)],
    capRoutes: [makeRoutes(0), makeRoutes(1)],
    structures,
    droneAnchors: [
      { x: 0, y: heightAt(0, 0) + 18, z: 0 },
      { x: -110, y: heightAt(-110, 60) + 18, z: 60 },
      { x: 110, y: heightAt(110, -60) + 18, z: -60 },
    ],
  };
}
