import { describe, expect, it } from 'vitest';
import {
  applyGamepadPreset,
  applyKeyboardPreset,
  createDefaultBindings,
  detectGamepadFamily,
  formatGamepadBinding,
  readRadialStick,
} from '../src/input/bindings';
import {
  buildDualSenseReport,
  computeDualSenseCrc32,
  computeFpsLedState,
  computeFpsTriggerPair,
  DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE,
  DUALSENSE_BT_OUTPUT_REPORT_ID,
  DUALSENSE_USB_OUTPUT_PAYLOAD_SIZE,
  DUALSENSE_USB_OUTPUT_REPORT_ID,
  encodeTriggerOff,
  encodeTriggerWeapon,
  TRIGGER_MODE_FEEDBACK,
  TRIGGER_MODE_VIBRATION,
  TRIGGER_MODE_WEAPON,
} from '../src/input/dualsenseHaptics';
import { findSpatialCandidate } from '../src/input/gamepadNav';
import { HapticsEngine } from '../src/input/haptics';
import { computeRightStickLookRates } from '../src/input/inputManager';
import { GameWorld } from '../src/sim/world';

describe('BLUEPLATE controller bindings & independent twin-stick camera', () => {
  it('applies radial deadzone, smooth FPS Right-Stick curve, and gentle aim-assist slowdown', () => {
    // Inside deadzone -> zero camera drift
    expect(computeRightStickLookRates(0.05, -0.05, 0.11, 1.0, false).active).toBe(false);

    // Smooth mid-range responsiveness + outer peg turn ramp (180° disc-jump turn!)
    const inner = computeRightStickLookRates(0.55, 0, 0.11, 1.0, false);
    const outer = computeRightStickLookRates(1.0, 0, 0.11, 1.0, false);
    expect(inner.active).toBe(true);
    expect(inner.yawRate).toBeLessThan(0); // Push right -> turn right (-yaw)
    expect(Math.abs(inner.yawRate)).toBeGreaterThan(1.0); // Fluid mid-tilt (never sluggish!)
    expect(Math.abs(outer.yawRate)).toBeGreaterThan(Math.abs(inner.yawRate) * 2.5);

    // Gentle aim-assist slowdown scales look rate cleanly without hijacking aim
    const assisted = computeRightStickLookRates(0.55, 0, 0.11, 1.0, false, 0.65);
    expect(Math.abs(assisted.yawRate)).toBeCloseTo(Math.abs(inner.yawRate) * 0.65, 3);

    // Invert Y flips pitch sign cleanly
    const normUp = computeRightStickLookRates(0, -0.7, 0.11, 1.0, false);
    const invUp = computeRightStickLookRates(0, -0.7, 0.11, 1.0, true);
    expect(normUp.pitchRate).toBeGreaterThan(0);
    expect(invUp.pitchRate).toBeLessThan(0);

    // Radial deadzone preserves clean unit vector magnitude
    const stick = readRadialStick(0.8, 0.6, 0.11, 1.0);
    expect(stick.mag).toBeCloseTo(1, 2);
  });

  it('supports FPS Standard default (L2 Jet, L1 Downjet, L3 Auto-Ski, R2 Fire, R1 Nitron) + legacy presets', () => {
    const def = createDefaultBindings();
    expect(def.gamepad.toggleSki).toEqual([{ kind: 'button', index: 10 }]); // L3 Auto-Ski
    expect(def.gamepad.ski).toEqual([{ kind: 'button', index: 1 }]); // ○ Slide-Ski
    expect(def.gamepad.jet[0]).toEqual({ kind: 'button', index: 6 }); // L2 Jet UP
    expect(def.gamepad.downjet[0]).toEqual({ kind: 'button', index: 4 }); // L1 Downjet DOWN
    expect(def.gamepad.fire[0]).toEqual({ kind: 'button', index: 7 }); // R2 Fire
    expect(def.gamepad.grenade[0]).toEqual({ kind: 'button', index: 5 }); // R1 Nitron
    expect(def.gamepad.jump).toEqual([{ kind: 'button', index: 0 }]); // ✕ Jump
    expect(def.gamepad.zoom).toEqual([{ kind: 'button', index: 11 }]); // R3 2x/4x Optical Zoom
    expect(def.gamepad.pack).toEqual([{ kind: 'button', index: 2 }]); // Square/X Pack
    expect(def.keyboard.zoom).toEqual(['AltLeft']);
    expect(def.keyboard.scoreboard).toEqual(['Tab']);
    expect(def.keyboard.menu).toContain('KeyM');
    expect(def.keyboard.menu).toContain('KeyB');
    expect(def.keyboard.jet).toEqual(['Space']);
    expect(def.keyboard.downjet).toEqual(['ShiftLeft', 'ShiftRight']);
    expect(def.keyboard.ski).toEqual(['ControlLeft', 'ControlRight']);
    expect(def.rmbAction).toBe('ski');
    expect(def.keyboard.jump).toEqual(['KeyC']);
    expect(def.controllerAimAssist).toBe(true);
    expect(def.autoSkiOnSpawn).toBe(false);

    const classicKb = applyKeyboardPreset(def, 'classic-tribes');
    expect(classicKb.keyboard.ski).toEqual(['Space']);
    expect(classicKb.rmbAction).toBe('jet');

    const bumper = applyGamepadPreset(def, 'tribes-bumper');
    expect(bumper.gamepad.ski[0]).toEqual({ kind: 'button', index: 4 }); // L1 Ski
    expect(bumper.gamepad.downjet[0]).toEqual({ kind: 'button', index: 5 }); // R1 Downjet

    const trig = applyGamepadPreset(def, 'triggers-ski');
    expect(trig.gamepad.ski[0]).toEqual({ kind: 'button', index: 6 }); // L2
    expect(trig.gamepad.jet[0]).toEqual({ kind: 'button', index: 4 }); // L1

    const sp = applyGamepadPreset(def, 'southpaw');
    expect(sp.southpawSticks).toBe(true);

    expect(
      detectGamepadFamily('DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c)'),
    ).toBe('playstation');
    expect(detectGamepadFamily('Xbox Wireless Controller (XInput)')).toBe('xbox');
    expect(detectGamepadFamily('Nintendo Switch Pro Controller')).toBe('nintendo');
    expect(formatGamepadBinding({ kind: 'button', index: 4 }, 'playstation')).toBe('L1');
    expect(formatGamepadBinding({ kind: 'button', index: 4 }, 'xbox')).toBe('LB');
  });
});

describe('PS5 DualSense WebHID packets, FPS adaptive triggers, LEDs & haptics', () => {
  it('builds hardware-valid USB (0x02) and Bluetooth (0x31 + CRC32) DualSense HID packets', () => {
    const r2 = encodeTriggerWeapon(2, 5, 7);
    const l2 = encodeTriggerOff();

    const usb = buildDualSenseReport(
      'usb',
      r2,
      l2,
      0,
      { left: 180, right: 90, useV2: true },
      {
        rgb: [0, 210, 255],
        playerMask: 0x1f,
      },
    );
    expect(usb.reportId).toBe(DUALSENSE_USB_OUTPUT_REPORT_ID);
    expect(usb.data.byteLength).toBe(DUALSENSE_USB_OUTPUT_PAYLOAD_SIZE);
    expect(usb.data[10]).toBe(TRIGGER_MODE_WEAPON);
    expect(usb.data[44]).toBe(0);
    expect(usb.data[45]).toBe(210);
    expect(usb.data[46]).toBe(255);

    const bt = buildDualSenseReport('bluetooth', r2, l2, 3, { left: 120, right: 60, useV2: true });
    expect(bt.reportId).toBe(DUALSENSE_BT_OUTPUT_REPORT_ID);
    expect(bt.data.byteLength).toBe(DUALSENSE_BT_OUTPUT_PAYLOAD_SIZE);
    const expectedCrc = computeDualSenseCrc32([0xa2, 0x31], bt.data.subarray(0, 73));
    const dv = new DataView(bt.data.buffer);
    expect(dv.getUint32(73, true)).toBe(expectedCrc);
  });

  it('maps Spinfusor detent, Chaingun vibration, low-energy L2 sputter, and energy/speed LEDs', () => {
    const w = new GameWorld({ mode: 'ctf', humanClass: 'light', humanPack: 'downjet' });
    const h = w.getHuman();

    // Armed Light Spinfusor -> R2 Weapon detent (0x25), L2 Slope Feedback (0x21)
    h.activeSlot = 0;
    h.fireCooldown = 0;
    const readyPair = computeFpsTriggerPair(h, 0.8, false);
    expect(readyPair.r2[0]).toBe(TRIGGER_MODE_WEAPON);
    expect(readyPair.l2[0]).toBe(TRIGGER_MODE_FEEDBACK);

    // Firing Chaingun -> R2 rotary Vibration (0x26)
    h.activeSlot = 1;
    h.fireCooldown = 0.08;
    const chainPair = computeFpsTriggerPair(h, 0.8, false);
    expect(chainPair.r2[0]).toBe(TRIGGER_MODE_VIBRATION);

    // Low jetpack energy while jetting -> L2 warning Vibration (0x26)
    h.energy = 10;
    h.jetting = true;
    const lowPair = computeFpsTriggerPair(h, 0.8, false);
    expect(lowPair.l2[0]).toBe(TRIGGER_MODE_VIBRATION);

    // Downjetting / 260 km/h shifts DualSense Lightbar to blazing Amber-Gold
    h.energy = h.maxEnergy;
    h.downjetting = true;
    const led = computeFpsLedState(h, 1000, false, 0, 0);
    expect(led.rgb).toEqual([255, 165, 24]);
    expect(led.playerMask).toBe(0x1f);
  });

  it('produces silent weightless airborne ski haptics and punchy touchdown + recoil frames', () => {
    const w = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
    const h = w.getHuman();
    const eng = new HapticsEngine();

    // Airborne -> strictly silent ski hum
    h.grounded = false;
    h.skiing = true;
    h.vel = { x: 0, y: -25, z: -50 };
    const airFrame = eng.computeFrame(h, 1.0, 100, false);
    expect(airFrame.strong).toBe(0);
    expect(airFrame.weak).toBe(0);

    // Touchdown -> crisp shock-absorber impact thud + ski hover hum
    h.grounded = true;
    h.vel = { x: 0, y: 0, z: -50 };
    const landFrame = eng.computeFrame(h, 1.0, 120, false);
    expect(landFrame.strong).toBeGreaterThan(0.5);
    expect(landFrame.highPriority).toBe(true);
  });

  it('navigates card rows without skipping sliders/narrow buttons and contains horizontal bar focus', () => {
    const makeZone = (cls: string) =>
      ({
        classList: { contains: (c: string) => c === cls },
      }) as unknown as HTMLElement;

    const cardLeft = makeZone('card');
    const cardRight = makeZone('card');
    const footer = makeZone('modal-footer');

    const makeEl = (
      id: string,
      zone: HTMLElement,
      left: number,
      top: number,
      right: number,
      bottom: number,
    ) =>
      ({
        id,
        classList: { contains: () => false },
        closest: () => zone,
        getBoundingClientRect: () => ({
          left,
          top,
          right,
          bottom,
          width: right - left,
          height: bottom - top,
          x: left,
          y: top,
          toJSON: () => ({}),
        }),
      }) as unknown as HTMLElement;

    const resetBtn = makeEl('gp-reset', cardLeft, 250, 620, 377, 652);
    const sliderSens = makeEl('slider-sens', cardLeft, 476, 664, 616, 680);
    const toggleAim = makeEl('toggle-aim', cardLeft, 250, 718, 377, 750);
    const rightBtn = makeEl('btn-right-card', cardRight, 662, 620, 820, 652);
    const restartBtn = makeEl('btn-restart', footer, 235, 800, 355, 840);
    const dropInBtn = makeEl('btn-dropin', footer, 363, 800, 468, 840);

    const all = [resetBtn, sliderSens, toggleAim, rightBtn, restartBtn, dropInBtn];

    // DOWN from gp-reset MUST hit sliderSens (never skip over it to toggleAim!)
    expect(findSpatialCandidate(resetBtn, all, 'down')).toBe(sliderSens);
    expect(findSpatialCandidate(sliderSens, all, 'down')).toBe(toggleAim);

    // RIGHT from left-card control hops cleanly across gutter to right card
    expect(findSpatialCandidate(resetBtn, all, 'right')).toBe(rightBtn);

    // RIGHT at end of footer stays cleanly contained (never flies diagonally up into right card!)
    expect(findSpatialCandidate(restartBtn, all, 'right')).toBe(dropInBtn);
    expect(findSpatialCandidate(dropInBtn, all, 'right')).toBeNull();
  });
});
