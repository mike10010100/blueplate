export type GameAction =
  | 'ski'
  | 'toggleSki'
  | 'jet'
  | 'downjet'
  | 'jump'
  | 'fire'
  | 'grenade'
  | 'pack'
  | 'swapWeapon'
  | 'throwFlag'
  | 'camera'
  | 'menu'
  | 'respawn'
  | 'vgsShazbot'
  | 'vgsWoohoo';

export const GAME_ACTIONS: ReadonlyArray<{
  id: GameAction;
  label: string;
  desc: string;
}> = [
  {
    id: 'toggleSki',
    label: 'TOGGLE AUTO-SKI',
    desc: 'Click Left Stick (like Sprint) to lock skis ON/OFF (L3 / Z)',
  },
  {
    id: 'ski',
    label: 'HOLD TO SKI (SLIDE)',
    desc: 'Hold to glide/slide down slopes (○ / RMB / Ctrl)',
  },
  { id: 'jet', label: 'JETPACK UP', desc: 'Fly UP with vertical thrusters (L2 / Space)' },
  {
    id: 'downjet',
    label: 'DOWNJET DIVE',
    desc: 'Left Bumper slams DOWN into bowls (L1 / Shift)',
  },
  { id: 'fire', label: 'FIRE WEAPON', desc: 'Right Trigger shoots (R2 / LMB)' },
  {
    id: 'grenade',
    label: 'NITRON / GRENADE',
    desc: 'Right Bumper throws Impact Nitron boost/frag (R1 / G)',
  },
  { id: 'jump', label: 'JUMP / HOP', desc: 'Universal jump off flat ground (✕ / C)' },
  { id: 'swapWeapon', label: 'SWAP WEAPON', desc: 'Switch Primary / Secondary (△ / 1-2)' },
  { id: 'pack', label: 'PACK ABILITY', desc: 'Thrust dash or Shield toggle (□ / Q)' },
  { id: 'throwFlag', label: 'PASS / THROW FLAG', desc: 'Midair CTF flag pass (D-Pad ↑ / F)' },
  {
    id: 'camera',
    label: '1ST / 3RD CAMERA',
    desc: 'Toggle cockpit viewmodel & 3rd-person (D-Pad ↓ / X)',
  },
  {
    id: 'vgsShazbot',
    label: 'QUICK VGS: SHAZBOT!',
    desc: 'Instant [VGS] Shazbot! callout (D-Pad →)',
  },
  { id: 'vgsWoohoo', label: 'QUICK VGS: WOOHOO!', desc: 'Instant [VGW] Woohoo! callout (D-Pad ←)' },
  { id: 'menu', label: 'LOADOUT / MENU', desc: 'Open or close menu (Options / Touchpad / Tab)' },
  { id: 'respawn', label: 'QUICK RESPAWN', desc: 'Reset to base spawn pad (Create / View / R)' },
];

export type GamepadBinding =
  { kind: 'button'; index: number } | { kind: 'axis'; index: number; dir: 1 | -1 };

export type ButtonPromptStyle = 'auto' | 'playstation' | 'xbox' | 'nintendo' | 'generic';
export type GamepadPresetId = 'fps-native' | 'tribes-bumper' | 'triggers-ski' | 'southpaw';
export type KeyboardPresetId = 'modern-wasd' | 'classic-tribes';

export interface ControlBindings {
  version: 4;
  keyboard: Record<GameAction, string[]>;
  rmbAction: 'ski' | 'jet'; // Modern WASD: RMB = Hold Ski (Space = Jet Up); Classic Tribes: RMB = Jet Up (Space = Ski)
  gamepad: Record<GameAction, GamepadBinding[]>;
  gamepadDeadzone: number; // 0.04..0.32
  lookSensitivity: number; // 0.5..2.5 (controller right-stick)
  mouseSensitivity: number; // 0.0008..0.005
  invertY: boolean;
  southpawSticks: boolean; // Swap Move <-> Look sticks
  controllerAimAssist: boolean; // Subtle crosshair slowdown near airborne enemies
  autoSkiOnSpawn: boolean; // Start with Auto-Ski already active when playing on controller
  buttonPromptStyle: ButtonPromptStyle;
  hapticsEnabled: boolean;
  hapticsIntensity: number; // 0..1
  triggerResistanceIntensity: number; // 0..1
}

const STORAGE_KEY = 'blueplate_controls_v4';

export const GAMEPAD_PRESETS: ReadonlyArray<{
  id: GamepadPresetId;
  label: string;
  summary: string;
}> = [
  {
    id: 'fps-native',
    label: 'FPS STANDARD (DEFAULT)',
    summary: 'L3 Auto-Ski · ○ Slide-Ski · L2 Jet Up · L1 Downjet · R2 Fire · R1 Nitron · ✕ Jump',
  },
  {
    id: 'tribes-bumper',
    label: 'BUMPER SKI',
    summary: 'L1 Hold Ski · L3 Auto-Ski · L2 Jet · R1 Downjet · R2 Fire · ○ Nitron',
  },
  {
    id: 'triggers-ski',
    label: 'TRIGGER SKI',
    summary: 'L2 Hold Ski · L3 Auto-Ski · L1 Jet · R1 Downjet · R2 Fire · ○ Nitron',
  },
  {
    id: 'southpaw',
    label: 'SOUTHPAW STICKS',
    summary: 'R-Stick Move · L-Stick Aim · FPS Standard triggers & buttons',
  },
];

export function createDefaultBindings(): ControlBindings {
  return {
    version: 4,
    // Modern WASD vertical flight: Space = Jetpack UP, Shift = Downjet DOWN, RMB / Ctrl = Hold Ski, Z = Auto-Ski!
    rmbAction: 'ski',
    keyboard: {
      ski: ['ControlLeft', 'ControlRight'],
      toggleSki: ['KeyZ'],
      jet: ['Space'],
      downjet: ['ShiftLeft', 'ShiftRight'],
      jump: ['KeyC'],
      fire: [], // Left Mouse Button handled natively in InputManager
      grenade: ['KeyG'],
      pack: ['KeyQ', 'KeyE'],
      swapWeapon: ['KeyT'],
      throwFlag: ['KeyF'],
      camera: ['KeyX'],
      menu: ['Tab', 'KeyB'],
      respawn: ['KeyR'],
      vgsShazbot: [],
      vgsWoohoo: [],
    },
    // FPS-Standard Console Muscle Memory (Titanfall / Apex / Halo / CoD):
    // Left Hand = Movement & ALL Vertical Thrusters (L3 Auto-Ski, L2 Jet UP, L1 Downjet DOWN)
    // Right Hand = Combat (R2 Fire, R1 Grenade/Nitron, ✕ Jump, ○ Slide-Ski, △ Swap, □ Pack)
    gamepad: {
      toggleSki: [{ kind: 'button', index: 10 }], // L3 / LS (Sprint-style Auto-Ski!)
      ski: [{ kind: 'button', index: 1 }], // Circle / B (Apex/Titanfall Slide-to-Ski!)
      jet: [{ kind: 'button', index: 6 }], // L2 / LT (Big trigger = Fly UP!)
      downjet: [{ kind: 'button', index: 4 }], // L1 / LB (Right above L2 = Dive DOWN!)
      fire: [{ kind: 'button', index: 7 }], // R2 / RT (Universal FPS Fire!)
      grenade: [{ kind: 'button', index: 5 }], // R1 / RB (Universal FPS Grenade / Nitron!)
      jump: [{ kind: 'button', index: 0 }], // Cross / A (Universal Jump!)
      pack: [
        { kind: 'button', index: 2 }, // Square / X
        { kind: 'button', index: 11 }, // R3
      ],
      swapWeapon: [{ kind: 'button', index: 3 }], // Triangle / Y (Universal Weapon Swap!)
      throwFlag: [{ kind: 'button', index: 12 }], // D-Pad Up
      camera: [{ kind: 'button', index: 13 }], // D-Pad Down
      vgsWoohoo: [{ kind: 'button', index: 14 }], // D-Pad Left
      vgsShazbot: [{ kind: 'button', index: 15 }], // D-Pad Right
      menu: [
        { kind: 'button', index: 9 }, // Options / Menu
        { kind: 'button', index: 17 }, // DualSense Touchpad Click
      ],
      respawn: [{ kind: 'button', index: 8 }], // Create / View
    },
    gamepadDeadzone: 0.11,
    lookSensitivity: 1.15,
    mouseSensitivity: 0.0021,
    invertY: false,
    southpawSticks: false,
    controllerAimAssist: true,
    autoSkiOnSpawn: false,
    buttonPromptStyle: 'auto',
    hapticsEnabled: true,
    hapticsIntensity: 0.9,
    triggerResistanceIntensity: 0.65,
  };
}

export function applyKeyboardPreset(
  current: ControlBindings,
  presetId: KeyboardPresetId,
): ControlBindings {
  const next = cloneBindings(current);
  if (presetId === 'classic-tribes') {
    next.rmbAction = 'jet';
    next.keyboard.ski = ['Space'];
    next.keyboard.jet = [];
    next.keyboard.downjet = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight'];
  } else {
    next.rmbAction = 'ski';
    next.keyboard.ski = ['ControlLeft', 'ControlRight'];
    next.keyboard.jet = ['Space'];
    next.keyboard.downjet = ['ShiftLeft', 'ShiftRight'];
  }
  return next;
}

export function applyGamepadPreset(
  current: ControlBindings,
  presetId: GamepadPresetId,
): ControlBindings {
  const base = createDefaultBindings();
  const next: ControlBindings = {
    ...current,
    gamepad: cloneBindings(base).gamepad,
    southpawSticks: false,
  };
  if (presetId === 'tribes-bumper') {
    next.gamepad.ski = [{ kind: 'button', index: 4 }]; // L1
    next.gamepad.jet = [{ kind: 'button', index: 6 }]; // L2
    next.gamepad.downjet = [{ kind: 'button', index: 5 }]; // R1
    next.gamepad.grenade = [{ kind: 'button', index: 1 }]; // Circle / B
    next.gamepad.toggleSki = [{ kind: 'button', index: 10 }]; // L3
  } else if (presetId === 'triggers-ski') {
    next.gamepad.ski = [{ kind: 'button', index: 6 }]; // L2
    next.gamepad.jet = [{ kind: 'button', index: 4 }]; // L1
    next.gamepad.downjet = [{ kind: 'button', index: 5 }]; // R1
    next.gamepad.grenade = [{ kind: 'button', index: 1 }]; // Circle / B
    next.gamepad.toggleSki = [{ kind: 'button', index: 10 }]; // L3
  } else if (presetId === 'southpaw') {
    next.southpawSticks = true;
  }
  return next;
}

export function cloneBindings(b: ControlBindings): ControlBindings {
  return JSON.parse(JSON.stringify(b)) as ControlBindings;
}

function isValidGamepadBinding(x: unknown): x is GamepadBinding {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (o.kind === 'button') return typeof o.index === 'number' && o.index >= 0 && o.index <= 31;
  if (o.kind === 'axis') {
    return (
      typeof o.index === 'number' && o.index >= 0 && o.index <= 15 && (o.dir === 1 || o.dir === -1)
    );
  }
  return false;
}

export function loadControlBindings(): ControlBindings {
  const def = createDefaultBindings();
  if (typeof localStorage === 'undefined') return def;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<ControlBindings>;
    const merged = createDefaultBindings();
    if (parsed.keyboard && typeof parsed.keyboard === 'object') {
      for (const act of GAME_ACTIONS) {
        const list = parsed.keyboard[act.id];
        if (Array.isArray(list)) {
          merged.keyboard[act.id] = list
            .filter((k): k is string => typeof k === 'string' && k.length > 0)
            .slice(0, 4);
        }
      }
    }
    if (parsed.gamepad && typeof parsed.gamepad === 'object') {
      for (const act of GAME_ACTIONS) {
        const list = parsed.gamepad[act.id];
        if (Array.isArray(list)) {
          merged.gamepad[act.id] = list.filter(isValidGamepadBinding).slice(0, 3);
        }
      }
    }
    if (parsed.rmbAction === 'ski' || parsed.rmbAction === 'jet') {
      merged.rmbAction = parsed.rmbAction;
    }
    if (typeof parsed.gamepadDeadzone === 'number' && Number.isFinite(parsed.gamepadDeadzone)) {
      merged.gamepadDeadzone = Math.max(0.04, Math.min(0.32, parsed.gamepadDeadzone));
    }
    if (typeof parsed.lookSensitivity === 'number' && Number.isFinite(parsed.lookSensitivity)) {
      merged.lookSensitivity = Math.max(0.5, Math.min(2.5, parsed.lookSensitivity));
    }
    if (typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)) {
      merged.mouseSensitivity = Math.max(0.0008, Math.min(0.005, parsed.mouseSensitivity));
    }
    if (typeof parsed.invertY === 'boolean') merged.invertY = parsed.invertY;
    if (typeof parsed.southpawSticks === 'boolean') merged.southpawSticks = parsed.southpawSticks;
    if (typeof parsed.controllerAimAssist === 'boolean') {
      merged.controllerAimAssist = parsed.controllerAimAssist;
    }
    if (typeof parsed.autoSkiOnSpawn === 'boolean') {
      merged.autoSkiOnSpawn = parsed.autoSkiOnSpawn;
    }
    if (typeof parsed.hapticsEnabled === 'boolean') merged.hapticsEnabled = parsed.hapticsEnabled;
    if (typeof parsed.hapticsIntensity === 'number' && Number.isFinite(parsed.hapticsIntensity)) {
      merged.hapticsIntensity = Math.max(0, Math.min(1, parsed.hapticsIntensity));
    }
    if (
      typeof parsed.triggerResistanceIntensity === 'number' &&
      Number.isFinite(parsed.triggerResistanceIntensity)
    ) {
      merged.triggerResistanceIntensity = Math.max(
        0,
        Math.min(1, parsed.triggerResistanceIntensity),
      );
    }
    if (
      parsed.buttonPromptStyle === 'auto' ||
      parsed.buttonPromptStyle === 'playstation' ||
      parsed.buttonPromptStyle === 'xbox' ||
      parsed.buttonPromptStyle === 'nintendo' ||
      parsed.buttonPromptStyle === 'generic'
    ) {
      merged.buttonPromptStyle = parsed.buttonPromptStyle;
    }
    return merged;
  } catch {
    return def;
  }
}

export function saveControlBindings(bindings: ControlBindings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // ignore quota errors
  }
}

export type ResolvedPromptFamily = 'playstation' | 'xbox' | 'nintendo' | 'generic';

export function detectGamepadFamily(padId?: string | null): ResolvedPromptFamily {
  if (!padId) return 'playstation';
  const id = padId.toLowerCase();
  if (/nintendo|switch|pro controller|joy-con|057e/.test(id)) return 'nintendo';
  if (/xbox|xinput|045e|microsoft/.test(id)) return 'xbox';
  if (/dualsense|dualshock|054c|playstation|ps5|ps4|wireless controller/.test(id)) {
    return 'playstation';
  }
  return 'generic';
}

export function resolvePromptFamily(
  style: ButtonPromptStyle,
  activePadId?: string | null,
): ResolvedPromptFamily {
  if (style !== 'auto') return style;
  return activePadId ? detectGamepadFamily(activePadId) : 'playstation';
}

export function formatGamepadBinding(
  binding: GamepadBinding,
  family: ResolvedPromptFamily,
): string {
  if (binding.kind === 'axis') {
    const axisNames: Record<number, [string, string]> = {
      0: ['L-STICK ←', 'L-STICK →'],
      1: ['L-STICK ↑', 'L-STICK ↓'],
      2: ['R-STICK ←', 'R-STICK →'],
      3: ['R-STICK ↑', 'R-STICK ↓'],
    };
    const named = axisNames[binding.index];
    if (named) return binding.dir < 0 ? named[0] : named[1];
    return `AXIS ${binding.index} ${binding.dir < 0 ? '-' : '+'}`;
  }

  const idx = binding.index;
  const psNames: Record<number, string> = {
    0: '✕',
    1: '○',
    2: '□',
    3: '△',
    4: 'L1',
    5: 'R1',
    6: 'L2',
    7: 'R2',
    8: 'CREATE',
    9: 'OPTIONS',
    10: 'L3',
    11: 'R3',
    12: 'D-PAD ↑',
    13: 'D-PAD ↓',
    14: 'D-PAD ←',
    15: 'D-PAD →',
    16: 'PS',
    17: 'TOUCHPAD',
  };
  const xboxNames: Record<number, string> = {
    0: 'A',
    1: 'B',
    2: 'X',
    3: 'Y',
    4: 'LB',
    5: 'RB',
    6: 'LT',
    7: 'RT',
    8: 'VIEW',
    9: 'MENU',
    10: 'LS',
    11: 'RS',
    12: 'D-PAD ↑',
    13: 'D-PAD ↓',
    14: 'D-PAD ←',
    15: 'D-PAD →',
    16: 'XBOX',
    17: 'SHARE',
  };
  const ninNames: Record<number, string> = {
    0: 'B',
    1: 'A',
    2: 'Y',
    3: 'X',
    4: 'L',
    5: 'R',
    6: 'ZL',
    7: 'ZR',
    8: '−',
    9: '+',
    10: 'LS',
    11: 'RS',
    12: 'D-PAD ↑',
    13: 'D-PAD ↓',
    14: 'D-PAD ←',
    15: 'D-PAD →',
    16: 'HOME',
    17: 'CAPTURE',
  };
  const map =
    family === 'playstation'
      ? psNames
      : family === 'xbox'
        ? xboxNames
        : family === 'nintendo'
          ? ninNames
          : null;
  return map?.[idx] ?? `BTN ${idx}`;
}

export function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const map: Record<string, string> = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Space: 'SPACE',
    ShiftLeft: 'L-SHIFT',
    ShiftRight: 'R-SHIFT',
    ControlLeft: 'L-CTRL',
    ControlRight: 'R-CTRL',
    Escape: 'ESC',
    Tab: 'TAB',
  };
  return map[code] ?? code.toUpperCase();
}

export function isGamepadActionPressed(
  pad: Gamepad,
  bindings: readonly GamepadBinding[],
  deadzone: number,
): boolean {
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    if (b.kind === 'button') {
      const btn = pad.buttons[b.index];
      if (btn && (btn.pressed || btn.value > 0.35)) return true;
    } else {
      const rawAxis = (pad.axes[b.index] ?? 0) * b.dir;
      if (rawAxis > Math.max(0.5, deadzone + 0.25)) return true;
    }
  }
  return false;
}

/**
 * Radial stick deadzone + smooth response curve for fluid FPS-Z aiming and ski carving.
 */
export function readRadialStick(
  rawX: number,
  rawY: number,
  deadzone: number,
  curveExp = 1.35,
): { x: number; y: number; mag: number } {
  const mag = Math.hypot(rawX, rawY);
  if (mag <= deadzone) return { x: 0, y: 0, mag: 0 };
  const norm = Math.min(1, (mag - deadzone) / Math.max(0.05, 1 - deadzone));
  const curved = norm ** curveExp;
  const scale = curved / mag;
  return { x: rawX * scale, y: rawY * scale, mag: curved };
}
