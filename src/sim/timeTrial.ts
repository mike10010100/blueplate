import { len3, MS_TO_KMH, SIM_DT } from './detMath';
import type { MapDefinition, PlayerInput, PlayerState, SimEvent, WeaponId } from './types';

export type TimeTrialPhase = 'armed' | 'running' | 'grabbed' | 'finished';
export type TimeTrialMedal = 'gold' | 'silver' | 'bronze' | 'clear';

/** Compact 20 Hz visual ghost frame (for BP1: holographic playback) */
export interface GhostSample {
  t: number; // seconds
  x: number;
  y: number;
  z: number;
  yaw: number;
  flags: number; // bit0=skiing, bit1=jetting, bit2=downjetting, bit3=carryingFlag
}

/** Quantized 120 Hz input tick (for deterministic BP2: replay proof) */
export interface QuantizedInputFrame {
  fwd: number; // -127..127
  right: number; // -127..127
  yawQ: number; // int16 radians * 10000
  pitchQ: number; // int16 radians * 10000
  bits: number; // bit0=ski,1=jet,2=downjet,3=jump,4=fire,5=grenade,6=pack,7=slot1
}

export interface TimeTrialRunSummary {
  mapId: MapDefinition['id'];
  armorClass: PlayerState['armorClass'];
  pack: PlayerState['pack'];
  weapons: [WeaponId, WeaponId];
  timeMs: number;
  grabSplitMs: number;
  topSpeedKmh: number;
  medal: TimeTrialMedal;
  seed: number;
  dailySeed?: string;
  ghostFrames: GhostSample[];
  inputFrames: QuantizedInputFrame[];
}

export function wrapAngleRad(rad: number): number {
  return Math.atan2(Math.sin(rad), Math.cos(rad));
}

export function quantizePlayerInput(inp: PlayerInput): QuantizedInputFrame {
  const fwd = Math.max(-127, Math.min(127, Math.round(inp.moveForward * 127)));
  const right = Math.max(-127, Math.min(127, Math.round(inp.moveRight * 127)));
  const wrappedYaw = wrapAngleRad(inp.yaw);
  const clampedPitch = Math.max(-1.48, Math.min(1.48, inp.pitch));
  const yawQ = Math.max(-32767, Math.min(32767, Math.round(wrappedYaw * 10000)));
  const pitchQ = Math.max(-32767, Math.min(32767, Math.round(clampedPitch * 10000)));
  const bits =
    (inp.ski ? 1 : 0) |
    (inp.jet ? 2 : 0) |
    (inp.downjet ? 4 : 0) |
    (inp.jump ? 8 : 0) |
    (inp.fire ? 16 : 0) |
    (inp.grenade ? 32 : 0) |
    (inp.packActivate ? 64 : 0) |
    (inp.weaponSlot === 1 ? 128 : 0);
  return { fwd, right, yawQ, pitchQ, bits };
}

export function dequantizePlayerInput(q: QuantizedInputFrame): PlayerInput {
  return {
    moveForward: q.fwd / 127,
    moveRight: q.right / 127,
    yaw: q.yawQ / 10000,
    pitch: q.pitchQ / 10000,
    ski: (q.bits & 1) !== 0,
    jet: (q.bits & 2) !== 0,
    downjet: (q.bits & 4) !== 0,
    jump: (q.bits & 8) !== 0,
    fire: (q.bits & 16) !== 0,
    grenade: (q.bits & 32) !== 0,
    packActivate: (q.bits & 64) !== 0,
    weaponSlot: (q.bits & 128) !== 0 ? 1 : 0,
    throwFlag: false,
  };
}

export function computeMedal(timeMs: number, par: MapDefinition['parTimesMs']): TimeTrialMedal {
  if (timeMs <= par.gold) return 'gold';
  if (timeMs <= par.silver) return 'silver';
  if (timeMs <= par.bronze) return 'bronze';
  return 'clear';
}

export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const mins = Math.floor(clamped / 60_000);
  const secs = Math.floor((clamped % 60_000) / 1000);
  const hundredths = Math.floor((clamped % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

/**
 * Pure Deterministic Flag-Route Time Trial Recorder:
 * - Armed at spawn until first player movement/ski/jet/fire input
 * - Captures exact 120 Hz quantized inputs (`BP2:` proof) and 20 Hz visual ghost frames (`BP1:`)
 * - Tracks Enemy Flag Grab split -> Home Stand Capture finish + medal!
 */
export class TimeTrialController {
  readonly map: MapDefinition;
  readonly seed: number;
  readonly dailySeed?: string;

  phase: TimeTrialPhase = 'armed';
  ticks = 0;
  elapsedMs = 0;
  grabSplitMs = 0;
  finishTimeMs = 0;
  topSpeedKmh = 0;
  medal: TimeTrialMedal | null = null;

  ghostFrames: GhostSample[] = [];
  inputFrames: QuantizedInputFrame[] = [];
  private finishedSummary: TimeTrialRunSummary | null = null;

  constructor(map: MapDefinition, seed: number, dailySeed?: string) {
    this.map = map;
    this.seed = seed;
    this.dailySeed = dailySeed;
  }

  /**
   * Call once per 120 Hz simulation tick BEFORE stepping the world to check if the run arms/starts,
   * returning the exact quantized `PlayerInput` to feed into `world.step()` for bit-exact replay!
   */
  prepareInputForStep(rawInput: PlayerInput): PlayerInput {
    if (this.phase === 'finished') return rawInput;
    const activeAction =
      Math.abs(rawInput.moveForward) > 0.05 ||
      Math.abs(rawInput.moveRight) > 0.05 ||
      rawInput.ski ||
      rawInput.jet ||
      rawInput.downjet ||
      rawInput.jump ||
      rawInput.fire ||
      rawInput.grenade ||
      rawInput.packActivate;

    if (this.phase === 'armed') {
      if (!activeAction) return rawInput;
      this.phase = 'running';
    }

    const q = quantizePlayerInput(rawInput);
    // Cap recording to 3 minutes (21,600 ticks @ 120 Hz) to keep proofs compact
    if (this.inputFrames.length < 21_600) {
      this.inputFrames.push(q);
    }
    return dequantizePlayerInput(q);
  }

  /**
   * Call immediately AFTER `world.step()` each 120 Hz tick.
   */
  recordPostStep(human: PlayerState, events: readonly SimEvent[]): TimeTrialRunSummary | null {
    if (this.phase === 'armed' || this.phase === 'finished') return null;

    this.ticks++;
    this.elapsedMs = Math.round(this.ticks * SIM_DT * 1000);
    const spd = len3(human.vel.x, human.vel.y, human.vel.z) * MS_TO_KMH;
    if (spd > this.topSpeedKmh) this.topSpeedKmh = spd;

    // Sample 20 Hz visual ghost (every 6th 120 Hz tick)
    if (this.ticks === 1 || this.ticks % 6 === 0) {
      const flags =
        (human.skiing ? 1 : 0) |
        (human.jetting ? 2 : 0) |
        (human.downjetting ? 4 : 0) |
        (human.carryingFlagTeam !== null ? 8 : 0);
      this.ghostFrames.push({
        t: Number((this.ticks * SIM_DT).toFixed(3)),
        x: Number(human.pos.x.toFixed(2)),
        y: Number(human.pos.y.toFixed(2)),
        z: Number(human.pos.z.toFixed(2)),
        yaw: Number(human.yaw.toFixed(3)),
        flags,
      });
    }

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'flag_grab' && ev.actorId === human.id && this.phase === 'running') {
        this.phase = 'grabbed';
        this.grabSplitMs = this.elapsedMs;
      } else if (ev.type === 'flag_cap' && ev.actorId === human.id) {
        this.phase = 'finished';
        this.finishTimeMs = this.elapsedMs;
        if (this.grabSplitMs <= 0) this.grabSplitMs = Math.round(this.finishTimeMs * 0.5);
        this.medal = computeMedal(this.finishTimeMs, this.map.parTimesMs);
        // Push exact final ghost sample
        this.ghostFrames.push({
          t: Number((this.ticks * SIM_DT).toFixed(3)),
          x: Number(human.pos.x.toFixed(2)),
          y: Number(human.pos.y.toFixed(2)),
          z: Number(human.pos.z.toFixed(2)),
          yaw: Number(human.yaw.toFixed(3)),
          flags: 0,
        });
        this.finishedSummary = {
          mapId: this.map.id,
          armorClass: human.armorClass,
          pack: human.pack,
          weapons: [...human.weapons] as [WeaponId, WeaponId],
          timeMs: this.finishTimeMs,
          grabSplitMs: this.grabSplitMs,
          topSpeedKmh: Math.round(this.topSpeedKmh),
          medal: this.medal,
          seed: this.seed,
          dailySeed: this.dailySeed,
          ghostFrames: this.ghostFrames,
          inputFrames: this.inputFrames,
        };
        return this.finishedSummary;
      }
    }

    return null;
  }

  getFinishedSummary(): TimeTrialRunSummary | null {
    return this.finishedSummary;
  }
}
