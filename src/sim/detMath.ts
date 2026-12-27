/**
 * Deterministic IEEE-754 math helpers & seeded PRNG for 120 Hz simulation reproducibility.
 * Zero browser/DOM/Three.js dependencies so the exact same sim runs in browser,
 * Web Worker replay verification, headless tests, and dedicated servers.
 */

export const SIM_VERSION = '0.2.0';
export const SIM_HZ = 120;
export const SIM_DT = 1 / SIM_HZ;
export const GRAVITY = 24.0;
export const MS_TO_KMH = 3.6;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : Math.min(v, hi);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dot3(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  return ax * bx + ay * by + az * bz;
}

export function len3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

export function len2(x: number, z: number): number {
  return Math.sqrt(x * x + z * z);
}

export function dist3(a: Vec3, b: Vec3): number {
  return len3(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function normalize3(x: number, y: number, z: number): Vec3 {
  const l = len3(x, y, z);
  if (l <= 1e-8) return { x: 0, y: 1, z: 0 };
  const inv = 1 / l;
  return { x: x * inv, y: y * inv, z: z * inv };
}

/**
 * Compute unit look vector from FPS yaw (radians, 0 = -Z) and pitch (radians, + = up).
 */
export function forwardFromYawPitch(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

/**
 * Horizontal forward & right basis vectors from yaw (0 = -Z, +yaw = turn left).
 */
export function horizontalBasis(yaw: number): {
  fwdX: number;
  fwdZ: number;
  rightX: number;
  rightZ: number;
} {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  return {
    fwdX: -s,
    fwdZ: -c,
    rightX: c,
    rightZ: -s,
  };
}

/**
 * Mulberry32 deterministic 32-bit PRNG for bot decisions, spread, and spawns.
 */
export class DetRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
}
