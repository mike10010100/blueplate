import { WEAPONS } from '../content/loadouts';
import { len3, MS_TO_KMH } from '../sim/detMath';
import type { PlayerState } from '../sim/types';

// Sony PlayStation 5 DualSense & DualSense Edge USB/Bluetooth HID IDs
export const SONY_VENDOR_ID = 0x054c;
export const DUALSENSE_PRODUCT_ID = 0x0ce6;
export const DUALSENSE_EDGE_PRODUCT_ID = 0x0df2;
export const HID_USAGE_PAGE_GENERIC_DESKTOP = 0x0001;
export const HID_USAGE_GAMEPAD = 0x0005;

export const DUALSENSE_USB_OUTPUT_REPORT_ID = 0x02;
export const DUALSENSE_USB_OUTPUT_PAYLOAD_SIZE = 47;
export const DUALSENSE_BT_OUTPUT_REPORT_ID = 0x31;
export const DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE = 77;
export const DUALSENSE_BT_OUTPUT_TAG = 0x10;
export const DUALSENSE_BT_CRC_SEED = 0xa2;

export const DS5_FLAG0_COMPATIBLE_VIBRATION = 0x01;
export const DS5_FLAG0_HAPTICS_SELECT = 0x02;
const DS5_FLAG0_RIGHT_TRIGGER = 0x04;
const DS5_FLAG0_LEFT_TRIGGER = 0x08;
export const DS5_FLAG0_TRIGGERS_ONLY = DS5_FLAG0_RIGHT_TRIGGER | DS5_FLAG0_LEFT_TRIGGER;
export const DS5_FLAG1_LIGHTBAR = 0x04;
export const DS5_FLAG1_PLAYER_LEDS = 0x10;
export const DS5_PLAYER_LED_INSTANT = 0x20;
export const DS5_FLAG2_COMPATIBLE_VIBRATION2 = 0x04;

export const TRIGGER_MODE_OFF = 0x05;
export const TRIGGER_MODE_FEEDBACK = 0x21;
export const TRIGGER_MODE_WEAPON = 0x25;
export const TRIGGER_MODE_VIBRATION = 0x26;

export type DualSenseTransport = 'usb' | 'bluetooth';
export type DualSenseDemoCue = 'spinfusor' | 'downjet' | 'ski-carve' | 'blueplate' | 'low-energy';

export interface DualSenseStatus {
  webHidSupported: boolean;
  connected: boolean;
  transport: DualSenseTransport | null;
  productName: string | null;
  dualsenseGamepadDetected: boolean;
  lastError: string | null;
}

export interface DualSenseRumbleState {
  left: number; // 0..255 low-freq left VCA
  right: number; // 0..255 high-freq right VCA
  useV2?: boolean;
}

export interface DualSenseLedState {
  rgb: [number, number, number];
  playerMask: number;
}

interface WebHIDCollectionInfo {
  usagePage: number;
  usage: number;
  inputReports?: Array<{
    reportId: number;
    items?: Array<{ reportSize?: number; reportCount?: number }>;
  }>;
  outputReports?: Array<{
    reportId: number;
    items?: Array<{ reportSize?: number; reportCount?: number }>;
  }>;
}

export interface WebHIDInputReportEventLike {
  reportId: number;
  data: DataView;
}

export interface WebHIDDeviceLike {
  opened: boolean;
  vendorId: number;
  productId: number;
  productName: string;
  collections: WebHIDCollectionInfo[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: Uint8Array): Promise<void>;
  receiveFeatureReport(reportId: number): Promise<DataView>;
  addEventListener?(type: 'inputreport', listener: (ev: WebHIDInputReportEventLike) => void): void;
  removeEventListener?(
    type: 'inputreport',
    listener: (ev: WebHIDInputReportEventLike) => void,
  ): void;
}

interface WebHIDLike {
  getDevices(): Promise<WebHIDDeviceLike[]>;
  requestDevice(options: {
    filters: Array<{
      vendorId: number;
      productId: number;
      usagePage?: number;
      usage?: number;
    }>;
  }): Promise<WebHIDDeviceLike[]>;
  addEventListener(
    type: 'connect' | 'disconnect',
    listener: (ev: { device: WebHIDDeviceLike }) => void,
  ): void;
  removeEventListener(
    type: 'connect' | 'disconnect',
    listener: (ev: { device: WebHIDDeviceLike }) => void,
  ): void;
}

function getWebHID(): WebHIDLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as { hid?: WebHIDLike };
  return nav.hid && typeof nav.hid.requestDevice === 'function' ? nav.hid : null;
}

function clampInt(v: number, min: number, max: number): number {
  const r = Math.round(v);
  return r < min ? min : Math.min(r, max);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

export function mapDualSenseVcaMotor(norm01: number): number {
  const v = clamp01(norm01);
  if (v <= 0.012) return 0;
  return clampInt((0.08 + 0.92 * v ** 0.82) * 255, 1, 255);
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function computeDualSenseCrc32(
  prefixBytes: readonly number[],
  payloadSlice: Uint8Array,
): number {
  let crc = 0xffffffff;
  for (let i = 0; i < prefixBytes.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ (prefixBytes[i] & 0xff)) & 0xff];
  }
  for (let i = 0; i < payloadSlice.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ payloadSlice[i]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function encodeTriggerOff(): Uint8Array {
  const out = new Uint8Array(11);
  out[0] = TRIGGER_MODE_OFF;
  return out;
}

export function encodeTriggerMultiFeedback(zoneStrengths: readonly number[]): Uint8Array {
  let activeZones = 0;
  let forceZones = 0;
  let anyActive = false;
  for (let i = 0; i < 10; i++) {
    const s = clampInt(zoneStrengths[i] ?? 0, 0, 8);
    if (s > 0) {
      anyActive = true;
      const forceVal = (s - 1) & 0x07;
      activeZones |= 1 << i;
      forceZones |= forceVal << (3 * i);
    }
  }
  if (!anyActive) return encodeTriggerOff();
  const out = new Uint8Array(11);
  out[0] = TRIGGER_MODE_FEEDBACK;
  out[1] = activeZones & 0xff;
  out[2] = (activeZones >>> 8) & 0xff;
  out[3] = forceZones & 0xff;
  out[4] = (forceZones >>> 8) & 0xff;
  out[5] = (forceZones >>> 16) & 0xff;
  out[6] = (forceZones >>> 24) & 0xff;
  return out;
}

export function encodeTriggerSlopeFeedback(
  startZone: number,
  endZone: number,
  startStrength: number,
  endStrength: number,
): Uint8Array {
  const sPos = clampInt(startZone, 0, 8);
  const ePos = clampInt(endZone, sPos + 1, 9);
  const sStr = clampInt(startStrength, 0, 8);
  const eStr = clampInt(endStrength, 0, 8);
  if (sStr <= 0 && eStr <= 0) return encodeTriggerOff();
  const zones = new Array<number>(10).fill(0);
  const span = ePos - sPos;
  for (let i = sPos; i < 10; i++) {
    zones[i] = i <= ePos ? clampInt(sStr + ((eStr - sStr) * (i - sPos)) / span, 0, 8) : eStr;
  }
  return encodeTriggerMultiFeedback(zones);
}

export function encodeTriggerWeapon(
  startZone: number,
  endZone: number,
  strength: number,
): Uint8Array {
  const sPos = clampInt(startZone, 2, 7);
  const ePos = clampInt(endZone, sPos + 1, 8);
  const str = clampInt(strength, 0, 8);
  if (str <= 0) return encodeTriggerOff();
  const zonesMask = (1 << sPos) | (1 << ePos);
  const out = new Uint8Array(11);
  out[0] = TRIGGER_MODE_WEAPON;
  out[1] = zonesMask & 0xff;
  out[2] = (zonesMask >>> 8) & 0xff;
  out[3] = (str - 1) & 0x07;
  return out;
}

export function encodeTriggerVibration(
  startZone: number,
  amplitude: number,
  frequencyHz: number,
): Uint8Array {
  const sPos = clampInt(startZone, 0, 9);
  const amp = clampInt(amplitude, 0, 8);
  const freq = clampInt(frequencyHz, 0, 255);
  if (amp <= 0 || freq <= 0) return encodeTriggerOff();
  const ampVal = (amp - 1) & 0x07;
  let activeZones = 0;
  let ampZones = 0;
  for (let i = sPos; i < 10; i++) {
    activeZones |= 1 << i;
    ampZones |= ampVal << (3 * i);
  }
  const out = new Uint8Array(11);
  out[0] = TRIGGER_MODE_VIBRATION;
  out[1] = activeZones & 0xff;
  out[2] = (activeZones >>> 8) & 0xff;
  out[3] = ampZones & 0xff;
  out[4] = (ampZones >>> 8) & 0xff;
  out[5] = (ampZones >>> 16) & 0xff;
  out[6] = (ampZones >>> 24) & 0xff;
  out[9] = freq;
  return out;
}

export function detectDualSenseTransport(
  device: Pick<WebHIDDeviceLike, 'collections'>,
): DualSenseTransport {
  for (const c of device.collections ?? []) {
    if (c.outputReports?.some((r) => r.reportId === DUALSENSE_BT_OUTPUT_REPORT_ID))
      return 'bluetooth';
    if (c.outputReports?.some((r) => r.reportId === DUALSENSE_USB_OUTPUT_REPORT_ID)) return 'usb';
  }
  for (const c of device.collections ?? []) {
    if (c.usagePage !== HID_USAGE_PAGE_GENERIC_DESKTOP || c.usage !== HID_USAGE_GAMEPAD) continue;
    let maxBits = 0;
    for (const r of c.inputReports ?? []) {
      let bits = 0;
      for (const it of r.items ?? []) bits += (it.reportSize ?? 0) * (it.reportCount ?? 0);
      if (bits > maxBits) maxBits = bits;
    }
    if (maxBits >= 600) return 'bluetooth';
    if (maxBits >= 480) return 'usb';
  }
  return 'usb';
}

export function buildDualSenseReport(
  transport: DualSenseTransport,
  r2Block: Uint8Array,
  l2Block: Uint8Array,
  btSeq: number,
  rumble?: DualSenseRumbleState,
  leds?: DualSenseLedState,
): { reportId: number; data: Uint8Array } {
  const isBt = transport === 'bluetooth';
  const data = new Uint8Array(
    isBt ? DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE : DUALSENSE_USB_OUTPUT_PAYLOAD_SIZE,
  );
  const off = isBt ? 2 : 0;

  if (isBt) {
    data[0] = (btSeq & 0x0f) << 4;
    data[1] = DUALSENSE_BT_OUTPUT_TAG;
  }

  let flag0 = DS5_FLAG0_TRIGGERS_ONLY;
  let flag1 = 0x00;
  let flag2 = 0x00;

  if (rumble) {
    const useV2 = rumble.useV2 !== false;
    const rightByte = clampInt(rumble.right, 0, 255);
    const leftByte = clampInt(rumble.left, 0, 255);
    flag0 |= DS5_FLAG0_HAPTICS_SELECT;
    if (useV2) {
      flag2 |= DS5_FLAG2_COMPATIBLE_VIBRATION2;
      data[off + 2] = rightByte;
      data[off + 3] = leftByte;
    } else {
      flag0 |= DS5_FLAG0_COMPATIBLE_VIBRATION;
      data[off + 2] = rightByte >>> 1;
      data[off + 3] = leftByte >>> 1;
    }
  }

  if (leds) {
    flag1 |= DS5_FLAG1_LIGHTBAR | DS5_FLAG1_PLAYER_LEDS;
    data[off + 43] = (leds.playerMask & 0x1f) | DS5_PLAYER_LED_INSTANT;
    data[off + 44] = clampInt(leds.rgb[0], 0, 255);
    data[off + 45] = clampInt(leds.rgb[1], 0, 255);
    data[off + 46] = clampInt(leds.rgb[2], 0, 255);
  }

  data[off + 0] = flag0;
  data[off + 1] = flag1;
  data.set(r2Block.subarray(0, 11), off + 10);
  data.set(l2Block.subarray(0, 11), off + 21);
  data[off + 38] = flag2;

  if (isBt) {
    const crc = computeDualSenseCrc32(
      [DUALSENSE_BT_CRC_SEED, DUALSENSE_BT_OUTPUT_REPORT_ID],
      data.subarray(0, DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE - 4),
    );
    data[73] = crc & 0xff;
    data[74] = (crc >>> 8) & 0xff;
    data[75] = (crc >>> 16) & 0xff;
    data[76] = (crc >>> 24) & 0xff;
    return { reportId: DUALSENSE_BT_OUTPUT_REPORT_ID, data };
  }
  return { reportId: DUALSENSE_USB_OUTPUT_REPORT_ID, data };
}

export function hasDualSenseGamepadConnected(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return false;
  for (const pad of navigator.getGamepads()) {
    if (!pad?.connected) continue;
    const id = pad.id.toLowerCase();
    if (
      id.includes('054c') ||
      id.includes('dualsense') ||
      id.includes('0ce6') ||
      id.includes('0df2')
    ) {
      return true;
    }
  }
  return false;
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
    return { rgb: [24, 185, 255], playerMask: 0x04 };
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

export class DualSenseWebHidManager {
  private device: WebHIDDeviceLike | null = null;
  private transport: DualSenseTransport | null = null;
  private useVibrationV2 = true;
  private btSeq = 0;
  private inFlight = false;
  private lastSentMs = -1000;
  private lastSignature = '';
  private lastError: string | null = null;
  private testUntilMs = 0;
  private demoTimerId: number | null = null;
  private touchpadPressed = false;
  private touchpadListeners = new Set<() => void>();
  private listeners = new Set<(status: DualSenseStatus) => void>();
  private hidListenersBound = false;

  private readonly onInputReport = (ev: WebHIDInputReportEventLike): void => {
    let pressed = false;
    if (ev.reportId === 0x01 && ev.data.byteLength >= 10) {
      pressed = (ev.data.getUint8(9) & 0x02) !== 0;
    } else if (ev.reportId === 0x31 && ev.data.byteLength >= 11) {
      pressed = (ev.data.getUint8(10) & 0x02) !== 0;
    } else {
      return;
    }
    if (pressed && !this.touchpadPressed) {
      for (const cb of this.touchpadListeners) cb();
    }
    this.touchpadPressed = pressed;
  };

  private readonly onHidConnect = (ev: { device: WebHIDDeviceLike }): void => {
    if (this.isSupportedDevice(ev.device) && !this.device) {
      void this.attachDevice(ev.device);
    }
  };

  private readonly onHidDisconnect = (ev: { device: WebHIDDeviceLike }): void => {
    if (this.device && ev.device === this.device) {
      this.device = null;
      this.transport = null;
      this.lastSignature = '';
      this.notify();
    }
  };

  private isSupportedDevice(dev: WebHIDDeviceLike): boolean {
    return (
      dev.vendorId === SONY_VENDOR_ID &&
      (dev.productId === DUALSENSE_PRODUCT_ID || dev.productId === DUALSENSE_EDGE_PRODUCT_ID)
    );
  }

  onTouchpadClick(fn: () => void): () => void {
    this.touchpadListeners.add(fn);
    return () => this.touchpadListeners.delete(fn);
  }

  onStatusChange(fn: (status: DualSenseStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  isSupported(): boolean {
    return getWebHID() !== null;
  }

  isConnected(): boolean {
    return Boolean(this.device?.opened && this.transport);
  }

  getStatus(): DualSenseStatus {
    return {
      webHidSupported: this.isSupported(),
      connected: this.isConnected(),
      transport: this.transport,
      productName: this.device?.productName ?? null,
      dualsenseGamepadDetected: hasDualSenseGamepadConnected(),
      lastError: this.lastError,
    };
  }

  private notify(): void {
    const snap = this.getStatus();
    for (const fn of this.listeners) fn(snap);
  }

  async initAutoReconnect(): Promise<boolean> {
    const hid = getWebHID();
    if (!hid) return false;
    if (!this.hidListenersBound) {
      this.hidListenersBound = true;
      hid.addEventListener('connect', this.onHidConnect);
      hid.addEventListener('disconnect', this.onHidDisconnect);
    }
    try {
      const devices = await hid.getDevices();
      const match = devices.find((d) => this.isSupportedDevice(d));
      if (match) return await this.attachDevice(match);
    } catch {
      // ignore
    }
    return false;
  }

  async requestConnect(triggerIntensity = 0.65, rumbleIntensity = 0.9): Promise<DualSenseStatus> {
    const hid = getWebHID();
    if (!hid) {
      this.lastError = 'WebHID requires desktop Chrome, Edge, or Brave over HTTPS.';
      this.notify();
      return this.getStatus();
    }
    this.lastError = null;
    try {
      const devices = await hid.requestDevice({
        filters: [
          {
            vendorId: SONY_VENDOR_ID,
            productId: DUALSENSE_PRODUCT_ID,
            usagePage: HID_USAGE_PAGE_GENERIC_DESKTOP,
            usage: HID_USAGE_GAMEPAD,
          },
          {
            vendorId: SONY_VENDOR_ID,
            productId: DUALSENSE_EDGE_PRODUCT_ID,
            usagePage: HID_USAGE_PAGE_GENERIC_DESKTOP,
            usage: HID_USAGE_GAMEPAD,
          },
        ],
      });
      if (devices.length > 0) {
        await this.attachDevice(devices[0]);
        if (this.isConnected()) {
          this.playDemoCue('spinfusor', triggerIntensity, rumbleIntensity);
        }
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to open DualSense device.';
      this.notify();
    }
    return this.getStatus();
  }

  private async attachDevice(dev: WebHIDDeviceLike): Promise<boolean> {
    try {
      if (!dev.opened) await dev.open();
      const transport = detectDualSenseTransport(dev);
      if (transport === 'bluetooth') {
        try {
          await dev.receiveFeatureReport(0x05);
        } catch {
          // ignore
        }
      }
      let useV2 = true;
      if (dev.productId !== DUALSENSE_EDGE_PRODUCT_ID) {
        try {
          const fw = await dev.receiveFeatureReport(0x20);
          if (fw && fw.byteLength >= 46) {
            const fwVer = fw.getUint16(44, true);
            if (fwVer > 0 && fwVer < 0x0221) useV2 = false;
          }
        } catch {
          useV2 = true;
        }
      }
      this.device = dev;
      this.transport = transport;
      this.useVibrationV2 = useV2;
      this.lastSignature = '';
      this.lastError = null;
      dev.addEventListener?.('inputreport', this.onInputReport);
      this.notify();
      await this.sendOutput(encodeTriggerOff(), encodeTriggerOff(), 0, 0, true, undefined, {
        rgb: [24, 185, 255],
        playerMask: 0x04,
      });
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Could not open DualSense device.';
      this.device = null;
      this.transport = null;
      this.notify();
      return false;
    }
  }

  playDemoCue(cue: DualSenseDemoCue, triggerIntensity = 0.65, rumbleIntensity = 0.9): void {
    if (!this.isConnected()) return;
    if (this.demoTimerId !== null) window.clearInterval(this.demoTimerId);
    const startMs = performance.now();
    const durationMs = cue === 'spinfusor' || cue === 'blueplate' ? 420 : 760;
    this.testUntilMs = startMs + durationMs + 40;
    const tInt = clamp01(triggerIntensity);
    const rInt = clamp01(rumbleIntensity);

    const step = () => {
      if (!this.isConnected()) {
        if (this.demoTimerId !== null) window.clearInterval(this.demoTimerId);
        this.demoTimerId = null;
        return;
      }
      const now = performance.now();
      const el = now - startMs;
      if (el >= durationMs) {
        if (this.demoTimerId !== null) window.clearInterval(this.demoTimerId);
        this.demoTimerId = null;
        void this.releaseAll();
        return;
      }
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

      void this.sendOutput(
        r2,
        l2,
        mapDualSenseVcaMotor(left * rInt),
        mapDualSenseVcaMotor(right * rInt),
        true,
        now,
        leds,
      );
    };

    step();
    this.demoTimerId = window.setInterval(step, this.transport === 'bluetooth' ? 20 : 12);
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
    if (!this.isConnected() || params.nowMs < this.testUntilMs) return;
    const minInterval = this.transport === 'bluetooth' ? 16 : 8;
    if (!params.highPriority && params.nowMs - this.lastSentMs < minInterval) return;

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
    void this.sendOutput(
      r2,
      l2,
      mapDualSenseVcaMotor(params.strong),
      mapDualSenseVcaMotor(params.weak),
      params.highPriority,
      params.nowMs,
      leds,
    );
  }

  async releaseAll(): Promise<void> {
    if (!this.isConnected()) return;
    await this.sendOutput(encodeTriggerOff(), encodeTriggerOff(), 0, 0, true, undefined, {
      rgb: [24, 185, 255],
      playerMask: 0x04,
    });
  }

  private async sendOutput(
    r2: Uint8Array,
    l2: Uint8Array,
    leftMotor: number,
    rightMotor: number,
    force = false,
    nowMs = performance.now(),
    leds?: DualSenseLedState,
  ): Promise<void> {
    if (!this.device?.opened || !this.transport) return;
    const activeLeds = leds ?? { rgb: [24, 185, 255], playerMask: 0x04 };
    const sig = `${r2.join(',')}|${l2.join(',')}|${leftMotor}|${rightMotor}|${activeLeds.rgb.join(',')}|${activeLeds.playerMask}`;
    if (!force && sig === this.lastSignature) return;
    if (this.inFlight && !force) return;

    this.inFlight = true;
    try {
      const seq = this.btSeq;
      this.btSeq = (this.btSeq + 1) & 0x0f;
      const packet = buildDualSenseReport(
        this.transport,
        r2,
        l2,
        seq,
        { left: leftMotor, right: rightMotor, useV2: this.useVibrationV2 },
        activeLeds,
      );
      await this.device.sendReport(packet.reportId, packet.data);
      this.lastSignature = sig;
      this.lastSentMs = nowMs;
    } catch (err) {
      if (!this.device?.opened) {
        this.device = null;
        this.transport = null;
        this.notify();
      } else {
        this.lastError = err instanceof Error ? err.message : 'DualSense write failed';
      }
    } finally {
      this.inFlight = false;
    }
  }
}
