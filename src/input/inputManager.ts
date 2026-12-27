import { clamp } from '../sim/detMath';
import type { PlayerInput } from '../sim/types';

export type KeybindPreset = 'ascend' | 'legions';

export interface InputCallbacks {
  onVgsKey: (key: string) => boolean; // returns true if VGS consumed the key
  onToggleMenu: () => void;
  onToggleCamera: () => void;
  onQuickRespawn: () => void;
  onPointerLockChange: (locked: boolean) => void;
}

/**
 * Pointer Lock FPS Input Manager:
 * - Tribes: Ascend default bindings:
 *     WASD: Move / Ski Carve | Space: Ski | Right Mouse: Jetpack
 *     Ctrl / Shift / C: Downjet Pack (Legions downward thrusters!)
 *     Left Mouse: Fire | G: Impact Nitron / Grenade | Q / E: Pack Ability (Thrust/Shield)
 *     1 / 2 / Scroll: Weapons | F: Throw/Pass Flag | V: VGS Quick-Chat | C (Shift+C or X): 1st/3rd Camera
 */
export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: InputCallbacks;

  private keys = new Set<string>();
  private mouseLeft = false;
  private mouseRight = false;
  private pointerLocked = false;
  private menuOpen = true;

  yaw = 0;
  pitch = -0.04;
  sensitivity = 0.0021;
  invertY = false;
  preset: KeybindPreset = 'ascend';
  weaponSlot: 0 | 1 = 0;

  private pendingJump = false;
  private pendingGrenade = false;
  private pendingPack = false;
  private pendingThrowFlag = false;

  constructor(canvas: HTMLCanvasElement, callbacks: InputCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.attach();
  }

  setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    if (open) {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
      if (document.pointerLockElement === this.canvas) {
        document.exitPointerLock();
      }
    }
  }

  requestPointerLock(): void {
    if (this.menuOpen) return;
    if (document.pointerLockElement !== this.canvas) {
      this.canvas.requestPointerLock?.();
    }
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  setLookAngles(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.48, 1.48);
  }

  sampleInput(): PlayerInput {
    const fwd =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const right =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);

    const ski =
      this.preset === 'ascend'
        ? this.keys.has('Space')
        : this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    const jet =
      this.preset === 'ascend' ? this.mouseRight : this.mouseRight || this.keys.has('Space');

    const downjet =
      this.preset === 'ascend'
        ? this.keys.has('ControlLeft') ||
          this.keys.has('ControlRight') ||
          this.keys.has('ShiftLeft') ||
          this.keys.has('ShiftRight')
        : this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC');

    const input: PlayerInput = {
      moveForward: this.menuOpen ? 0 : fwd,
      moveRight: this.menuOpen ? 0 : right,
      yaw: this.yaw,
      pitch: this.pitch,
      ski: !this.menuOpen && ski,
      jet: !this.menuOpen && jet,
      downjet: !this.menuOpen && downjet,
      jump: !this.menuOpen && this.pendingJump,
      fire: !this.menuOpen && this.mouseLeft,
      grenade: !this.menuOpen && this.pendingGrenade,
      packActivate: !this.menuOpen && this.pendingPack,
      weaponSlot: this.weaponSlot,
      throwFlag: !this.menuOpen && this.pendingThrowFlag,
    };

    // Consume edge-triggered actions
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
      }
      this.callbacks.onPointerLockChange(this.pointerLocked);
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || this.menuOpen) return;
      // Guard against browser pointer-lock spike glitches
      const dx = clamp(e.movementX, -140, 140);
      const dy = clamp(e.movementY, -140, 140);
      this.yaw -= dx * this.sensitivity;
      const sign = this.invertY ? 1 : -1;
      this.pitch = clamp(this.pitch + dy * this.sensitivity * sign, -1.48, 1.48);
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.menuOpen) return;
      if (!this.pointerLocked) {
        this.requestPointerLock();
      }
      if (e.button === 0) this.mouseLeft = true;
      if (e.button === 2) this.mouseRight = true;
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseLeft = false;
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
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      if (e.code === 'Tab' || e.code === 'KeyB') {
        e.preventDefault();
        this.callbacks.onToggleMenu();
        return;
      }

      if (this.menuOpen) return;

      // VGS quick-chat intercepts letter keys when active (or starts on 'V')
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
        if (e.code === 'KeyG') this.pendingGrenade = true;
        if (e.code === 'KeyQ' || e.code === 'KeyE') this.pendingPack = true;
        if (e.code === 'KeyF') this.pendingThrowFlag = true;
        if (e.code === 'KeyX') this.callbacks.onToggleCamera();
        if (e.code === 'KeyR') this.callbacks.onQuickRespawn();
        if (e.code === 'Space' && this.preset === 'ascend') this.pendingJump = true;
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
    });
  }
}
