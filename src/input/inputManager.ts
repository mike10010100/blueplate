import { clamp } from '../sim/detMath';
import type { PlayerInput } from '../sim/types';
import {
  type ControlBindings,
  type GameAction,
  isGamepadActionPressed,
  loadControlBindings,
  type ResolvedPromptFamily,
  readRadialStick,
  resolvePromptFamily,
  saveControlBindings,
} from './bindings';

export interface InputCallbacks {
  onVgsKey: (key: string) => boolean;
  onQuickVgs: (code: 'VGS' | 'VGW') => void;
  onToggleMenu: () => void;
  onToggleCamera: () => void;
  onQuickRespawn: () => void;
  onPointerLockChange: (locked: boolean) => void;
}

/**
 * Smooth modern console FPS Right-Stick camera angular velocities (rad/s):
 * - Fluid 1.35 response exponent across the full sweep (zero sluggish dead-zone feel)
 * - Gentle outer edge acceleration past 85% deflection (up to 1.38x) for snappy 180° disc-jumps
 * - Optional gentle aimSlowdown (0.65..1.0) when crosshair glides near an airborne target
 */
export function computeRightStickLookRates(
  rawX: number,
  rawY: number,
  deadzone: number,
  lookSensitivity: number,
  invertY: boolean,
  aimSlowdown = 1.0,
): { yawRate: number; pitchRate: number; active: boolean } {
  const stick = readRadialStick(rawX, rawY, deadzone, 1.35);
  if (stick.mag <= 0.0001) return { yawRate: 0, pitchRate: 0, active: false };

  const rawMag = Math.min(1, Math.hypot(rawX, rawY));
  const boostZone = clamp((rawMag - 0.85) / 0.15, 0, 1);
  const outerBoost = 1 + boostZone * boostZone * 0.38;

  const baseYawSpeed = 3.1 * lookSensitivity * aimSlowdown;
  const basePitchSpeed = 2.15 * lookSensitivity * aimSlowdown;
  const ySign = invertY ? 1 : -1;

  return {
    yawRate: -stick.x * baseYawSpeed * outerBoost,
    pitchRate: stick.y * basePitchSpeed * ySign,
    active: true,
  };
}

/**
 * Unified FPS-Z Input Manager:
 * - Full Mouse (Pointer Lock) + Keyboard with custom remapping
 * - Full Independent Twin-Stick Gamepad (Left Stick move/carve + Right Stick independent 3D camera!)
 * - L3 / Z Toggle Auto-Ski alongside L1 / Space Hold-to-Ski
 * - Zero pointer-lock requirement when playing on controller
 * - Auto-detected PlayStation / Xbox / Nintendo prompts & menu-transition button guard
 */
export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: InputCallbacks;

  private bindings: ControlBindings = loadControlBindings();
  private keys = new Set<string>();
  private mouseLeft = false;
  private mouseRight = false;
  private middleMouseHeld = false;
  private zoomLevel: 1 | 2 | 4 = 1;
  private pointerLocked = false;
  private menuOpen = true;
  private suspendedForRemap = false;
  private usingGamepad = false;
  private autoSkiActive = false;
  private menuGuardUntilMs = 0;

  yaw = 0;
  pitch = -0.04;
  weaponSlot: 0 | 1 = 0;

  private pendingJump = false;
  private pendingGrenade = false;
  private pendingPack = false;
  private pendingThrowFlag = false;

  // Gamepad edge-trigger trackers
  private prevPadToggleSki = false;
  private prevPadJump = false;
  private prevPadGrenade = false;
  private prevPadPack = false;
  private prevPadSwap = false;
  private prevPadZoom = false;
  private prevPadThrowFlag = false;
  private prevPadCam = false;
  private prevPadMenu = false;
  private prevPadRespawn = false;
  private prevPadShazbot = false;
  private prevPadWoohoo = false;

  constructor(canvas: HTMLCanvasElement, callbacks: InputCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.attach();
  }

  getBindings(): ControlBindings {
    return this.bindings;
  }

  setBindings(next: ControlBindings): void {
    this.bindings = next;
    saveControlBindings(next);
  }

  isAutoSkiActive(): boolean {
    return this.autoSkiActive;
  }

  resetAutoSki(): void {
    this.autoSkiActive = this.usingGamepad && this.bindings.autoSkiOnSpawn;
  }

  getZoomLevel(): 1 | 2 | 4 {
    return this.zoomLevel === 1 && this.middleMouseHeld ? 2 : this.zoomLevel;
  }

  resetZoom(): void {
    this.zoomLevel = 1;
    this.middleMouseHeld = false;
  }

  private getZoomSensitivityScale(): number {
    const z = this.getZoomLevel();
    return z === 4 ? 0.24 : z === 2 ? 0.46 : 1.0;
  }

  setSuspendedForRemap(suspended: boolean): void {
    this.suspendedForRemap = suspended;
    if (suspended) {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
      this.middleMouseHeld = false;
    } else {
      this.syncPadEdges();
    }
  }

  setMenuOpen(open: boolean): void {
    const wasOpen = this.menuOpen;
    this.menuOpen = open;
    if (open) {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
      this.resetZoom();
      if (document.pointerLockElement === this.canvas) {
        document.exitPointerLock();
      }
    } else if (wasOpen) {
      this.menuGuardUntilMs = performance.now() + 240;
      this.syncPadEdges();
    }
  }

  requestPointerLock(): void {
    if (this.menuOpen || this.usingGamepad) return;
    if (document.pointerLockElement !== this.canvas) {
      this.canvas.requestPointerLock?.();
    }
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  isUsingGamepad(): boolean {
    return this.usingGamepad;
  }

  isScoreboardHeld(): boolean {
    if (this.menuOpen || this.suspendedForRemap) return false;
    if (this.isKeyActionDown('scoreboard')) return true;
    const pad = this.getPrimaryGamepad();
    if (!pad) return false;
    return isGamepadActionPressed(
      pad,
      this.bindings.gamepad.scoreboard,
      this.bindings.gamepadDeadzone,
    );
  }

  getPrimaryGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function')
      return null;
    return (
      Array.from(navigator.getGamepads()).find((g): g is Gamepad => Boolean(g?.connected)) ?? null
    );
  }

  getPromptFamily(): ResolvedPromptFamily {
    return resolvePromptFamily(this.bindings.buttonPromptStyle, this.getPrimaryGamepad()?.id);
  }

  setLookAngles(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.48, 1.48);
  }

  private syncPadEdges(): void {
    const pad = this.getPrimaryGamepad();
    if (!pad) return;
    const dz = this.bindings.gamepadDeadzone;
    const g = this.bindings.gamepad;
    this.prevPadToggleSki = isGamepadActionPressed(pad, g.toggleSki, dz);
    this.prevPadJump = isGamepadActionPressed(pad, g.jump, dz);
    this.prevPadGrenade = isGamepadActionPressed(pad, g.grenade, dz);
    this.prevPadPack = isGamepadActionPressed(pad, g.pack, dz);
    this.prevPadSwap = isGamepadActionPressed(pad, g.swapWeapon, dz);
    this.prevPadZoom = isGamepadActionPressed(pad, g.zoom, dz);
    this.prevPadThrowFlag = isGamepadActionPressed(pad, g.throwFlag, dz);
    this.prevPadCam = isGamepadActionPressed(pad, g.camera, dz);
    this.prevPadMenu = isGamepadActionPressed(pad, g.menu, dz);
    this.prevPadRespawn = isGamepadActionPressed(pad, g.respawn, dz);
    this.prevPadShazbot = isGamepadActionPressed(pad, g.vgsShazbot, dz);
    this.prevPadWoohoo = isGamepadActionPressed(pad, g.vgsWoohoo, dz);
  }

  private isKeyActionDown(action: GameAction): boolean {
    const list = this.bindings.keyboard[action];
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      if (this.keys.has(list[i])) return true;
    }
    return false;
  }

  private isKeyBound(action: GameAction, code: string): boolean {
    return this.bindings.keyboard[action]?.includes(code) ?? false;
  }

  /**
   * Poll independent twin-stick camera & gamepad actions once per render frame (`frameDt`),
   * updating `this.yaw` and `this.pitch` smoothly at display refresh rate!
   */
  pollGamepadCameraAndActions(frameDt: number, nowMs = performance.now(), aimSlowdown = 1.0): void {
    if (this.suspendedForRemap) return;
    const pad = this.getPrimaryGamepad();
    if (!pad) return;

    const dz = this.bindings.gamepadDeadzone;
    const g = this.bindings.gamepad;

    const curMenu = isGamepadActionPressed(pad, g.menu, dz);
    if (!this.menuOpen && curMenu && !this.prevPadMenu && nowMs >= this.menuGuardUntilMs) {
      this.usingGamepad = true;
      this.prevPadMenu = curMenu;
      this.callbacks.onToggleMenu();
      return;
    }
    this.prevPadMenu = curMenu;

    if (this.menuOpen) return;

    // Independent Right-Stick (or Left-Stick in Southpaw) camera yaw/pitch manipulation!
    const lookXAxis = this.bindings.southpawSticks ? 0 : 2;
    const lookYAxis = this.bindings.southpawSticks ? 1 : 3;
    const look = computeRightStickLookRates(
      pad.axes[lookXAxis] ?? 0,
      pad.axes[lookYAxis] ?? 0,
      dz,
      this.bindings.lookSensitivity,
      this.bindings.invertY,
      aimSlowdown * this.getZoomSensitivityScale(),
    );
    if (look.active) {
      this.usingGamepad = true;
      this.yaw += look.yawRate * frameDt;
      this.pitch = clamp(this.pitch + look.pitchRate * frameDt, -1.48, 1.48);
    }

    const guarded = nowMs < this.menuGuardUntilMs;

    const curToggleSki = isGamepadActionPressed(pad, g.toggleSki, dz);
    const curJump = isGamepadActionPressed(pad, g.jump, dz);
    const curGrenade = isGamepadActionPressed(pad, g.grenade, dz);
    const curPack = isGamepadActionPressed(pad, g.pack, dz);
    const curSwap = isGamepadActionPressed(pad, g.swapWeapon, dz);
    const curZoom = isGamepadActionPressed(pad, g.zoom, dz);
    const curThrowFlag = isGamepadActionPressed(pad, g.throwFlag, dz);
    const curCam = isGamepadActionPressed(pad, g.camera, dz);
    const curRespawn = isGamepadActionPressed(pad, g.respawn, dz);
    const curShazbot = isGamepadActionPressed(pad, g.vgsShazbot, dz);
    const curWoohoo = isGamepadActionPressed(pad, g.vgsWoohoo, dz);

    if (!guarded) {
      if (curToggleSki && !this.prevPadToggleSki) {
        this.usingGamepad = true;
        this.autoSkiActive = !this.autoSkiActive;
      }
      if (curJump && !this.prevPadJump) {
        this.usingGamepad = true;
        this.pendingJump = true;
      }
      if (curGrenade && !this.prevPadGrenade) {
        this.usingGamepad = true;
        this.pendingGrenade = true;
      }
      if (curPack && !this.prevPadPack) {
        this.usingGamepad = true;
        this.pendingPack = true;
      }
      if (curSwap && !this.prevPadSwap) {
        this.usingGamepad = true;
        this.weaponSlot = this.weaponSlot === 0 ? 1 : 0;
      }
      if (curZoom && !this.prevPadZoom) {
        this.usingGamepad = true;
        this.zoomLevel = this.zoomLevel === 1 ? 2 : this.zoomLevel === 2 ? 4 : 1;
      }
      if (curThrowFlag && !this.prevPadThrowFlag) {
        this.usingGamepad = true;
        this.pendingThrowFlag = true;
      }
      if (curCam && !this.prevPadCam) {
        this.usingGamepad = true;
        this.callbacks.onToggleCamera();
      }
      if (curRespawn && !this.prevPadRespawn) {
        this.usingGamepad = true;
        this.autoSkiActive = false;
        this.callbacks.onQuickRespawn();
      }
      if (curShazbot && !this.prevPadShazbot) {
        this.usingGamepad = true;
        this.callbacks.onQuickVgs('VGS');
      }
      if (curWoohoo && !this.prevPadWoohoo) {
        this.usingGamepad = true;
        this.callbacks.onQuickVgs('VGW');
      }
    }

    this.prevPadToggleSki = curToggleSki;
    this.prevPadJump = curJump;
    this.prevPadGrenade = curGrenade;
    this.prevPadPack = curPack;
    this.prevPadSwap = curSwap;
    this.prevPadZoom = curZoom;
    this.prevPadThrowFlag = curThrowFlag;
    this.prevPadCam = curCam;
    this.prevPadRespawn = curRespawn;
    this.prevPadShazbot = curShazbot;
    this.prevPadWoohoo = curWoohoo;
  }

  sampleInput(): PlayerInput {
    let fwd =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    let right =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);

    let ski =
      this.isKeyActionDown('ski') ||
      this.autoSkiActive ||
      (this.bindings.rmbAction === 'ski' && this.mouseRight);
    let jet = this.isKeyActionDown('jet') || (this.bindings.rmbAction === 'jet' && this.mouseRight);
    let downjet = this.isKeyActionDown('downjet');
    let fire = this.mouseLeft || this.isKeyActionDown('fire');

    // Merge continuous analog Left-Stick movement + triggers/bumpers from active gamepad
    const pad = this.getPrimaryGamepad();
    const nowMs = performance.now();
    if (pad && !this.menuOpen && !this.suspendedForRemap) {
      const dz = this.bindings.gamepadDeadzone;
      const moveXAxis = this.bindings.southpawSticks ? 2 : 0;
      const moveYAxis = this.bindings.southpawSticks ? 3 : 1;
      const moveStick = readRadialStick(
        pad.axes[moveXAxis] ?? 0,
        pad.axes[moveYAxis] ?? 0,
        dz,
        1.25,
      );
      if (moveStick.mag > 0.01) {
        this.usingGamepad = true;
        right = clamp(right + moveStick.x, -1, 1);
        fwd = clamp(fwd - moveStick.y, -1, 1);
      }

      if (nowMs >= this.menuGuardUntilMs) {
        const g = this.bindings.gamepad;
        const pSki = isGamepadActionPressed(pad, g.ski, dz);
        const pJet = isGamepadActionPressed(pad, g.jet, dz);
        const pDownjet = isGamepadActionPressed(pad, g.downjet, dz);
        const pFire = isGamepadActionPressed(pad, g.fire, dz);
        if (pSki || pJet || pDownjet || pFire) {
          this.usingGamepad = true;
        }
        ski = ski || pSki;
        jet = jet || pJet;
        downjet = downjet || pDownjet;
        fire = fire || pFire;
      }
    }

    const input: PlayerInput = {
      moveForward: this.menuOpen ? 0 : fwd,
      moveRight: this.menuOpen ? 0 : right,
      yaw: this.yaw,
      pitch: this.pitch,
      ski: !this.menuOpen && ski,
      jet: !this.menuOpen && jet,
      downjet: !this.menuOpen && downjet,
      jump: !this.menuOpen && this.pendingJump,
      fire: !this.menuOpen && fire,
      grenade: !this.menuOpen && this.pendingGrenade,
      packActivate: !this.menuOpen && this.pendingPack,
      weaponSlot: this.weaponSlot,
      throwFlag: !this.menuOpen && this.pendingThrowFlag,
      interact:
        !this.menuOpen &&
        (this.keys.has('KeyE') ||
          Boolean(
            pad &&
              isGamepadActionPressed(
                pad,
                this.bindings.gamepad.pack,
                this.bindings.gamepadDeadzone,
              ),
          )),
    };

    this.pendingJump = false;
    this.pendingGrenade = false;
    this.pendingPack = false;
    this.pendingThrowFlag = false;
    return input;
  }

  private attach(): void {
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      if (!this.pointerLocked) {
        this.mouseLeft = false;
        this.mouseRight = false;
        this.middleMouseHeld = false;
      }
      this.callbacks.onPointerLockChange(this.pointerLocked);
    });

    window.addEventListener('gamepadconnected', () => {
      this.usingGamepad = true;
      this.syncPadEdges();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || this.menuOpen) return;
      if (Math.abs(e.movementX) > 1 || Math.abs(e.movementY) > 1) {
        this.usingGamepad = false;
      }
      const dx = clamp(e.movementX, -140, 140);
      const dy = clamp(e.movementY, -140, 140);
      const sens = this.bindings.mouseSensitivity * this.getZoomSensitivityScale();
      this.yaw -= dx * sens;
      const sign = this.bindings.invertY ? 1 : -1;
      this.pitch = clamp(this.pitch + dy * sens * sign, -1.48, 1.48);
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.menuOpen || this.suspendedForRemap) return;
      this.usingGamepad = false;
      if (!this.pointerLocked) {
        this.canvas.requestPointerLock?.();
      }
      if (e.button === 0) this.mouseLeft = true;
      if (e.button === 1) {
        e.preventDefault();
        this.middleMouseHeld = true;
      }
      if (e.button === 2) this.mouseRight = true;
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseLeft = false;
      if (e.button === 1) this.middleMouseHeld = false;
      if (e.button === 2) this.mouseRight = false;
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    window.addEventListener(
      'wheel',
      (e) => {
        if (this.menuOpen || !this.pointerLocked) return;
        if (Math.abs(e.deltaY) > 2) {
          this.weaponSlot = this.weaponSlot === 0 ? 1 : 0;
        }
      },
      { passive: true },
    );

    window.addEventListener('keydown', (e) => {
      if (this.suspendedForRemap) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      if (this.isKeyBound('scoreboard', e.code) && !this.menuOpen) {
        e.preventDefault();
        this.keys.add(e.code);
        return;
      }

      if (this.isKeyBound('menu', e.code)) {
        if (e.code === 'Escape' && !this.menuOpen && this.callbacks.onVgsKey(e.code)) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        this.callbacks.onToggleMenu();
        return;
      }

      if (this.menuOpen) return;
      this.usingGamepad = false;

      if (e.key.length === 1 && /^[a-zA-Z]$/.test(e.key)) {
        if (this.callbacks.onVgsKey(e.key)) {
          e.preventDefault();
          return;
        }
      } else if (e.code === 'Escape' || e.code === 'Backspace') {
        if (this.callbacks.onVgsKey(e.code)) {
          e.preventDefault();
          return;
        }
      }

      if (!e.repeat) {
        if (e.code === 'Digit1') this.weaponSlot = 0;
        if (e.code === 'Digit2') this.weaponSlot = 1;
        if (this.isKeyBound('toggleSki', e.code)) this.autoSkiActive = !this.autoSkiActive;
        if (this.isKeyBound('swapWeapon', e.code)) this.weaponSlot = this.weaponSlot === 0 ? 1 : 0;
        if (this.isKeyBound('zoom', e.code)) {
          e.preventDefault();
          this.zoomLevel = this.zoomLevel === 1 ? 2 : this.zoomLevel === 2 ? 4 : 1;
        }
        if (this.isKeyBound('grenade', e.code)) this.pendingGrenade = true;
        if (this.isKeyBound('pack', e.code)) this.pendingPack = true;
        if (this.isKeyBound('throwFlag', e.code)) this.pendingThrowFlag = true;
        if (this.isKeyBound('camera', e.code)) this.callbacks.onToggleCamera();
        if (this.isKeyBound('respawn', e.code)) {
          this.autoSkiActive = false;
          this.callbacks.onQuickRespawn();
        }
        if (this.isKeyBound('jump', e.code)) this.pendingJump = true;
      }

      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
      }
      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
      this.middleMouseHeld = false;
    });
  }
}
