import {
  type DualSenseLedState,
  DualSenseWebHidDriver,
  encodeTriggerOff,
  encodeTriggerSlopeFeedback,
  encodeTriggerVibration,
  encodeTriggerWeapon,
} from '@mike10010100/skygame-input/dualsense';
import { WEAPONS } from '../content/loadouts';
import { len3, MS_TO_KMH } from '../sim/detMath';
import type { PlayerState } from '../sim/types';

export {
  buildDualSenseTriggerReport,
  buildDualSenseTriggerReport as buildDualSenseReport,
  computeDualSenseCrc32,
  DS5_FLAG0_COMPATIBLE_VIBRATION,
  DS5_FLAG0_HAPTICS_SELECT,
  DS5_FLAG0_TRIGGERS_ONLY,
  DS5_FLAG1_LIGHTBAR,
  DS5_FLAG1_PLAYER_LEDS,
  DS5_FLAG2_COMPATIBLE_VIBRATION2,
  DS5_PLAYER_LED_INSTANT,
  DUALSENSE_BT_CRC_SEED,
  DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE,
  DUALSENSE_BT_OUTPUT_REPORT_ID,
  DUALSENSE_BT_OUTPUT_TAG,
  DUALSENSE_EDGE_PRODUCT_ID,
  DUALSENSE_PRODUCT_ID,
  DUALSENSE_USB_OUTPUT_PAYLOAD_SIZE,
  DUALSENSE_USB_OUTPUT_REPORT_ID,
  type DualSenseLedState,
  type DualSenseRumbleState,
  type DualSenseStatus,
  type DualSenseTransport,
  detectDualSenseTransport,
  encodeTriggerMultiFeedback,
  encodeTriggerOff,
  encodeTriggerSlopeFeedback,
  encodeTriggerVibration,
  encodeTriggerWeapon,
  HID_USAGE_GAMEPAD,
  HID_USAGE_PAGE_GENERIC_DESKTOP,
  hasDualSenseGamepadConnected,
  isDualSenseGamepadId,
  mapDualSenseVcaMotor,
  SONY_VENDOR_ID,
  TRIGGER_MODE_FEEDBACK,
  TRIGGER_MODE_OFF,
  TRIGGER_MODE_VIBRATION,
  TRIGGER_MODE_WEAPON,
  type WebHIDDeviceLike,
  type WebHIDInputReportEventLike,
} from '@mike10010100/skygame-input/dualsense';

export type DualSenseDemoCue = 'spinfusor' | 'downjet' | 'ski-carve' | 'blueplate' | 'low-energy';

const BLUEPLATE_IDLE_LEDS: DualSenseLedState = { rgb: [24, 185, 255], playerMask: 0x04 };

function clampInt(v: number, min: number, max: number): number {
  const r = Math.round(v);
  return r < min ? min : Math.min(r, max);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

/**
 * BLUEPLATE FPS-Z Adaptive Trigger Physics:
 * - R2 (Weapon Fire): Crisp mechanical Weapon Detent (0x25) for Spinfusors/Bolt/Mortar/Sniper
 *   (softens while reloading so you FEEL chamber-ready!), or rotary Vibration (0x26) for Chaingun!
 * - L2 (Jetpack): Progressive Slope Feedback (0x21) proportional to remaining jetpack energy,
 *   switching to a gentle low-energy flutter below 22% so you know you're nearly dry!
 */
export function computeFpsTriggerPair(
  player: PlayerState,
  triggerIntensity: number,
  menuOpen: boolean,
): { r2: Uint8Array; l2: Uint8Array } {
  const scale = clamp01(triggerIntensity);
  if (menuOpen || !player.alive || scale <= 0.02) {
    return { r2: encodeTriggerOff(), l2: encodeTriggerOff() };
  }

  const wepId = player.weapons[player.activeSlot];
  const wep = WEAPONS[wepId];
  let r2: Uint8Array;
  if (wepId === 'chaingun') {
    r2 =
      player.fireCooldown > 0
        ? encodeTriggerVibration(2, clampInt(5 * scale, 1, 8), 26)
        : encodeTriggerSlopeFeedback(2, 8, clampInt(2 * scale, 1, 8), clampInt(4 * scale, 1, 8));
  } else if (player.fireCooldown > 0.08) {
    // Feather-light recharge feedback while disc/mortar is cycling
    r2 = encodeTriggerSlopeFeedback(3, 8, 1, clampInt(2 * scale, 1, 8));
  } else {
    // Crisp weapon trigger break-wall when Spinfusor/Bolt/Mortar is armed & ready!
    const heavyBonus = wep.id === 'fusion_mortar' || wep.id === 'heavy_spinfusor' ? 1.5 : 0;
    const strength = clampInt((5.5 + heavyBonus) * scale, 1, 8);
    r2 = encodeTriggerWeapon(2, 5, strength);
  }

  const enRatio = player.maxEnergy > 0 ? clamp01(player.energy / player.maxEnergy) : 0;
  let l2: Uint8Array;
  if (enRatio < 0.22 && player.jetting) {
    // Low-energy sputter warning on L2 jetpack trigger!
    l2 = encodeTriggerVibration(2, clampInt(4 * scale, 1, 8), 18);
  } else {
    const endForce = clampInt((1.5 + enRatio * 5.0) * scale, 0, 8);
    const startForce = clampInt(endForce * 0.35, 0, endForce);
    l2 = endForce > 0 ? encodeTriggerSlopeFeedback(1, 8, startForce, endForce) : encodeTriggerOff();
  }

  return { r2, l2 };
}

/**
 * Live DualSense Touchpad RGB Lightbar + 5-LED Energy Bar Strip!
 */
export function computeFpsLedState(
  player: PlayerState,
  nowMs: number,
  menuOpen: boolean,
  bluePlateFlashUntilMs: number,
  damageFlashUntilMs: number,
): DualSenseLedState {
  if (menuOpen) {
    return BLUEPLATE_IDLE_LEDS;
  }

  // 5-LED strip mirrors Jetpack Energy (1..5 LEDs symmetrically)
  const enRatio = player.maxEnergy > 0 ? clamp01(player.energy / player.maxEnergy) : 0;
  let playerMask = 0x00;
  if (enRatio >= 0.86) playerMask = 0x1f;
  else if (enRatio >= 0.66) playerMask = 0x1b;
  else if (enRatio >= 0.45) playerMask = 0x0e;
  else if (enRatio >= 0.24) playerMask = 0x04;
  else if (enRatio > 0.04) playerMask = Math.floor(nowMs / 110) % 2 === 0 ? 0x04 : 0x00;

  if (!player.alive) {
    return { rgb: [140, 18, 30], playerMask: 0x00 };
  }
  if (nowMs < bluePlateFlashUntilMs) {
    const pulse = Math.floor(nowMs / 65) % 2 === 0;
    return { rgb: pulse ? [255, 255, 255] : [0, 240, 255], playerMask: 0x1f };
  }
  if (nowMs < damageFlashUntilMs || player.hp < player.maxHp * 0.25) {
    return { rgb: [255, 32, 48], playerMask };
  }
  if (player.carryingFlagTeam !== null) {
    const p = 0.5 + 0.5 * Math.sin(nowMs * 0.014);
    return { rgb: [Math.round(40 + p * 80), 255, Math.round(140 + p * 90)], playerMask };
  }

  const speedKmh = len3(player.vel.x, player.vel.y, player.vel.z) * MS_TO_KMH;
  if (player.downjetting || speedKmh >= 240) {
    return { rgb: [255, 165, 24], playerMask };
  }
  return player.team === 0
    ? { rgb: [0, 210, 255], playerMask }
    : { rgb: [255, 45, 85], playerMask };
}

/**
 * BLUEPLATE DualSense WebHID manager built on `@mike10010100/skygame-input/dualsense`.
 */
export class DualSenseWebHidManager extends DualSenseWebHidDriver {
  constructor() {
    super({ defaultLeds: BLUEPLATE_IDLE_LEDS });
  }

  playDemoCue(cue: DualSenseDemoCue, triggerIntensity = 0.65, rumbleIntensity = 0.9): void {
    const durationMs = cue === 'spinfusor' || cue === 'blueplate' ? 420 : 760;
    const tInt = clamp01(triggerIntensity);
    const rInt = clamp01(rumbleIntensity);

    this.startTimedSequence(durationMs, (el) => {
      let r2 = encodeTriggerOff();
      let l2 = encodeTriggerOff();
      let left = 0;
      let right = 0;
      let leds: DualSenseLedState = { rgb: [0, 210, 255], playerMask: 0x1f };

      if (cue === 'spinfusor') {
        r2 = encodeTriggerWeapon(2, 5, clampInt(7 * tInt, 1, 8));
        const env = Math.max(0, 1 - el / 260);
        left = 0.85 * env;
        right = 0.55 * env;
        leds = { rgb: [80, 248, 255], playerMask: 0x1f };
      } else if (cue === 'downjet') {
        l2 = encodeTriggerSlopeFeedback(1, 8, clampInt(3 * tInt, 1, 8), clampInt(7 * tInt, 1, 8));
        left = 0.72;
        right = 0.25 + 0.15 * Math.sin(el * 0.05);
        leds = { rgb: [255, 165, 24], playerMask: 0x0e };
      } else if (cue === 'ski-carve') {
        right = 0.38 + 0.22 * Math.sin(el * 0.03);
        left = 0.16;
        leds = { rgb: [0, 210, 255], playerMask: 0x1b };
      } else if (cue === 'blueplate') {
        const beat = el < 130 || (el >= 190 && el < 330) ? 1 : 0.1;
        left = 0.65 * beat;
        right = 0.9 * beat;
        leds = { rgb: beat > 0.5 ? [255, 255, 255] : [0, 220, 255], playerMask: 0x1f };
      } else {
        l2 = encodeTriggerVibration(2, clampInt(5 * tInt, 1, 8), 18);
        right = 0.28;
        leds = { rgb: [255, 65, 50], playerMask: 0x04 };
      }

      return {
        r2,
        l2,
        leftNorm: left * rInt,
        rightNorm: right * rInt,
        leds,
      };
    });
  }

  update(params: {
    player: PlayerState;
    triggerIntensity: number;
    strong: number;
    weak: number;
    highPriority: boolean;
    menuOpen: boolean;
    nowMs: number;
    bluePlateFlashUntilMs: number;
    damageFlashUntilMs: number;
  }): void {
    const { r2, l2 } = computeFpsTriggerPair(
      params.player,
      params.triggerIntensity,
      params.menuOpen,
    );
    const leds = computeFpsLedState(
      params.player,
      params.nowMs,
      params.menuOpen,
      params.bluePlateFlashUntilMs,
      params.damageFlashUntilMs,
    );
    this.dispatchFrame(
      {
        r2,
        l2,
        leftNorm: params.strong,
        rightNorm: params.weak,
        leds,
        highPriority: params.highPriority,
        suppressPulseOverlay: params.menuOpen,
      },
      params.nowMs,
    );
  }
}
