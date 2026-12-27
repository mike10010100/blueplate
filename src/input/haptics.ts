import { dist3, len3, MS_TO_KMH } from '../sim/detMath';
import type { PlayerState, SimEvent } from '../sim/types';
import {
  type DualSenseDemoCue,
  type DualSenseStatus,
  DualSenseWebHidManager,
} from './dualsenseHaptics';

export interface HapticOutputFrame {
  strong: number; // 0..1 low-freq (touchdown, recoil, Downjet thrust, explosions)
  weak: number; // 0..1 high-freq (ski glide hum, jetpack turbine, Blue Plate chime)
  leftTrigger: number; // 0..1 Xbox Impulse Trigger fallback
  rightTrigger: number; // 0..1 Xbox Impulse Trigger fallback
  highPriority: boolean;
}

interface ExtendedVibrationActuator {
  effects?: readonly string[];
  playEffect?: (
    type: string,
    params: {
      startDelay?: number;
      duration: number;
      weakMagnitude?: number;
      strongMagnitude?: number;
      leftTrigger?: number;
      rightTrigger?: number;
    },
  ) => Promise<string> | undefined;
  reset?: () => Promise<string> | undefined;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

/**
 * Pure FPS-Z Haptics Computer + Unified Dispatcher:
 * Drives PS5 DualSense WebHID (Adaptive Triggers + Enhanced V2 VCA + RGB/Energy LEDs)
 * AND gracefully falls back to Gamepad API `dual-rumble` / Xbox `trigger-rumble` on any controller!
 */
export class HapticsEngine {
  readonly dualSense = new DualSenseWebHidManager();

  private wasGrounded = false;
  private prevVy = 0;
  private recoilUntilMs = 0;
  private recoilStrength = 0;
  private landingUntilMs = 0;
  private landingStrength = 0;
  private explosionUntilMs = 0;
  private explosionStrength = 0;
  private bluePlateUntilMs = 0;
  private damageUntilMs = 0;
  private lastGamepadSendMs = -1000;

  constructor() {
    void this.dualSense.initAutoReconnect();
  }

  getDualSenseStatus(): DualSenseStatus {
    return this.dualSense.getStatus();
  }

  ingestEvents(events: readonly SimEvent[], player: PlayerState, nowMs: number): void {
    for (const ev of events) {
      if (ev.type === 'weapon_fire' && ev.actorId === player.id) {
        const isChain = ev.weaponId === 'chaingun';
        this.recoilUntilMs = nowMs + (isChain ? 55 : 150);
        this.recoilStrength = isChain ? 0.32 : ev.weaponId === 'fusion_mortar' ? 0.95 : 0.72;
      } else if (ev.type === 'thrust_dash' && ev.actorId === player.id) {
        this.recoilUntilMs = nowMs + 180;
        this.recoilStrength = 0.85;
      } else if (ev.type === 'explosion' && ev.pos) {
        const d = dist3(player.pos, ev.pos);
        if (d < 45) {
          const prox = clamp01(1 - d / 45);
          this.explosionUntilMs = nowMs + 190;
          this.explosionStrength = Math.max(this.explosionStrength, prox * 0.9);
        }
      } else if (ev.type === 'accolade' && ev.actorId === player.id) {
        this.bluePlateUntilMs = nowMs + 420;
      } else if (ev.type === 'hit' && ev.targetId === player.id && ev.actorId !== player.id) {
        this.damageUntilMs = nowMs + 220;
      }
    }
  }

  computeFrame(
    player: PlayerState,
    intensity: number,
    nowMs: number,
    menuOpen: boolean,
  ): HapticOutputFrame {
    const scale = clamp01(intensity);
    if (menuOpen || !player.alive || scale <= 0.01) {
      this.wasGrounded = player.grounded;
      this.prevVy = player.vel.y;
      return { strong: 0, weak: 0, leftTrigger: 0, rightTrigger: 0, highPriority: false };
    }

    let strong = 0;
    let weak = 0;
    let leftTrigger = 0;
    let rightTrigger = 0;
    let highPriority = false;

    // 1. Touchdown impact (weightless airtime -> crisp shock-absorber landing thud!)
    if (!this.wasGrounded && player.grounded && this.prevVy < -7) {
      const impact = clamp01((-this.prevVy - 7) / 38);
      this.landingUntilMs = nowMs + 135;
      this.landingStrength = 0.36 + impact * 0.62;
      highPriority = true;
    }
    this.wasGrounded = player.grounded;
    this.prevVy = player.vel.y;

    if (nowMs < this.landingUntilMs) {
      const env = clamp01((this.landingUntilMs - nowMs) / 135);
      strong = Math.max(strong, this.landingStrength * env);
      weak = Math.max(weak, this.landingStrength * 0.42 * env);
    }

    // 2. Smooth Ski Hover-Carve texture (strictly silent while airborne!)
    const speedKmh = len3(player.vel.x, player.vel.y, player.vel.z) * MS_TO_KMH;
    const speedNorm = clamp01((speedKmh - 25) / 260);
    if (player.grounded && player.skiing && speedKmh > 25) {
      const ripple = 0.84 + 0.16 * Math.sin(nowMs * 0.045);
      weak = Math.max(weak, (0.08 + speedNorm * 0.32) * ripple);
      strong = Math.max(strong, speedNorm * 0.14);
    }

    // 3. Jetpack turbine hum & Legions Downjet low-freq bass thrust
    if (player.jetting) {
      const enLow = player.energy < player.maxEnergy * 0.22;
      weak = Math.max(weak, 0.26);
      strong = Math.max(strong, 0.18);
      leftTrigger = Math.max(leftTrigger, enLow ? 0.55 : 0.25);
    }
    if (player.downjetting) {
      strong = Math.max(strong, 0.56);
      weak = Math.max(weak, 0.22);
      leftTrigger = Math.max(leftTrigger, 0.42);
    }

    // 4. Weapon recoil, explosions, and Blue Plate celebration pulse
    if (nowMs < this.recoilUntilMs) {
      const env = clamp01((this.recoilUntilMs - nowMs) / 150);
      strong = Math.max(strong, this.recoilStrength * env);
      weak = Math.max(weak, this.recoilStrength * 0.6 * env);
      rightTrigger = Math.max(rightTrigger, this.recoilStrength * 0.75 * env);
      highPriority = true;
    }
    if (nowMs < this.explosionUntilMs) {
      const env = clamp01((this.explosionUntilMs - nowMs) / 190);
      strong = Math.max(strong, this.explosionStrength * env);
      weak = Math.max(weak, this.explosionStrength * 0.5 * env);
      highPriority = true;
    } else {
      this.explosionStrength = 0;
    }
    if (nowMs < this.bluePlateUntilMs) {
      const rem = this.bluePlateUntilMs - nowMs;
      const doublePulse = rem > 280 || (rem > 90 && rem < 210) ? 1 : 0.15;
      weak = Math.max(weak, 0.75 * doublePulse);
      strong = Math.max(strong, 0.48 * doublePulse);
      highPriority = true;
    }
    if (nowMs < this.damageUntilMs) {
      strong = Math.max(strong, 0.62);
      highPriority = true;
    }

    return {
      strong: clamp01(strong * scale),
      weak: clamp01(weak * scale),
      leftTrigger: clamp01(leftTrigger * scale),
      rightTrigger: clamp01(rightTrigger * scale),
      highPriority,
    };
  }

  dispatch(params: {
    player: PlayerState;
    pad: Gamepad | null;
    enabled: boolean;
    intensity: number;
    triggerIntensity: number;
    menuOpen: boolean;
    nowMs: number;
  }): void {
    if (!params.enabled) {
      if (this.dualSense.isConnected()) {
        this.dualSense.update({
          player: params.player,
          triggerIntensity: 0,
          strong: 0,
          weak: 0,
          highPriority: false,
          menuOpen: params.menuOpen,
          nowMs: params.nowMs,
          bluePlateFlashUntilMs: 0,
          damageFlashUntilMs: 0,
        });
      }
      return;
    }

    const frame = this.computeFrame(params.player, params.intensity, params.nowMs, params.menuOpen);

    // Path A: Native PS5 DualSense WebHID (120Hz USB / 60Hz BT + Adaptive Triggers + RGB LEDs)
    if (this.dualSense.isConnected()) {
      this.dualSense.update({
        player: params.player,
        triggerIntensity: params.triggerIntensity,
        strong: frame.strong,
        weak: frame.weak,
        highPriority: frame.highPriority,
        menuOpen: params.menuOpen,
        nowMs: params.nowMs,
        bluePlateFlashUntilMs: this.bluePlateUntilMs,
        damageFlashUntilMs: this.damageUntilMs,
      });
      return;
    }

    // Path B: Standard Gamepad API dual-rumble + Xbox trigger-rumble fallback
    if (!params.pad) return;
    const act = (params.pad as unknown as { vibrationActuator?: ExtendedVibrationActuator })
      .vibrationActuator;
    if (!act?.playEffect) return;
    if (!frame.highPriority && params.nowMs - this.lastGamepadSendMs < 40) return;
    this.lastGamepadSendMs = params.nowMs;

    if (frame.strong < 0.015 && frame.weak < 0.015) return;
    const supportsTrigger = Array.isArray(act.effects) && act.effects.includes('trigger-rumble');
    try {
      if (supportsTrigger) {
        void act.playEffect('trigger-rumble', {
          duration: 65,
          strongMagnitude: frame.strong,
          weakMagnitude: frame.weak,
          leftTrigger: frame.leftTrigger * params.triggerIntensity,
          rightTrigger: frame.rightTrigger * params.triggerIntensity,
        });
      } else {
        void act.playEffect('dual-rumble', {
          duration: 65,
          strongMagnitude: frame.strong,
          weakMagnitude: frame.weak,
        });
      }
    } catch {
      // Ignore unsupported actuator errors
    }
  }

  playMenuTick(pad: Gamepad | null, enabled: boolean, intensity: number): void {
    if (!enabled || intensity <= 0.01) return;
    if (this.dualSense.isConnected()) return;
    const act = (pad as unknown as { vibrationActuator?: ExtendedVibrationActuator })
      ?.vibrationActuator;
    try {
      void act?.playEffect?.('dual-rumble', {
        duration: 28,
        weakMagnitude: clamp01(0.22 * intensity),
        strongMagnitude: 0,
      });
    } catch {
      // ignore
    }
  }

  playDemo(
    cue: DualSenseDemoCue,
    triggerIntensity: number,
    rumbleIntensity: number,
    pad: Gamepad | null,
  ): void {
    if (this.dualSense.isConnected()) {
      this.dualSense.playDemoCue(cue, triggerIntensity, rumbleIntensity);
      return;
    }
    const act = (pad as unknown as { vibrationActuator?: ExtendedVibrationActuator })
      ?.vibrationActuator;
    try {
      void act?.playEffect?.('dual-rumble', {
        duration: 220,
        strongMagnitude: clamp01(0.75 * rumbleIntensity),
        weakMagnitude: clamp01(0.55 * rumbleIntensity),
      });
    } catch {
      // ignore
    }
  }
}
