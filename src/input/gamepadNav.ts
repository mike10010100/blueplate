import {
  type ControlBindings,
  isGamepadActionPressed,
  type ResolvedPromptFamily,
  resolvePromptFamily,
} from './bindings';

export type NavDir = 'up' | 'down' | 'left' | 'right';

export interface GamepadNavCallbacks {
  getActiveScope: () => HTMLElement | null;
  getBindings: () => ControlBindings;
  onBack: () => void;
  onMenuToggle: () => void;
  onFeedback?: (kind: 'move' | 'confirm' | 'back') => void;
}

const FOCUSABLE_SELECTOR = [
  'button:not(:disabled)',
  'a[href]',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const REPEAT_INITIAL_MS = 320;
const REPEAT_RATE_MS = 110;

function isPadBtn(pad: Gamepad, idx: number): boolean {
  const b = pad.buttons[idx];
  return Boolean(b && (b.pressed || b.value > 0.5));
}

function isVisible(el: HTMLElement): boolean {
  if (el.closest('.hidden') || el.hasAttribute('hidden')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

function getFocusable(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
}

export function findSpatialCandidate(
  current: HTMLElement,
  candidates: readonly HTMLElement[],
  dir: NavDir,
): HTMLElement | null {
  const cur = current.getBoundingClientRect();
  const curCx = (cur.left + cur.right) * 0.5;
  const curCy = (cur.top + cur.bottom) * 0.5;
  const tol = 6;

  let bestAligned: { el: HTMLElement; gap: number; perp: number } | null = null;
  let bestFallback: { el: HTMLElement; score: number } | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const cx = (r.left + r.right) * 0.5;
    const cy = (r.top + r.bottom) * 0.5;

    let gap = 0;
    let overlaps = false;
    let perp = 0;

    if (dir === 'right') {
      if (r.left < cur.right - tol) continue;
      gap = Math.max(0, r.left - cur.right);
      overlaps = r.bottom > cur.top + 2 && r.top < cur.bottom - 2;
      perp = Math.abs(cy - curCy);
    } else if (dir === 'left') {
      if (r.right > cur.left + tol) continue;
      gap = Math.max(0, cur.left - r.right);
      overlaps = r.bottom > cur.top + 2 && r.top < cur.bottom - 2;
      perp = Math.abs(cy - curCy);
    } else if (dir === 'down') {
      if (r.top < cur.bottom - tol) continue;
      gap = Math.max(0, r.top - cur.bottom);
      overlaps = r.right > cur.left + 2 && r.left < cur.right - 2;
      perp = Math.abs(cx - curCx);
    } else {
      if (r.bottom > cur.top + tol) continue;
      gap = Math.max(0, cur.top - r.bottom);
      overlaps = r.right > cur.left + 2 && r.left < cur.right - 2;
      perp = Math.abs(cx - curCx);
    }

    if (overlaps) {
      if (
        !bestAligned ||
        gap < bestAligned.gap - 4 ||
        (Math.abs(gap - bestAligned.gap) <= 4 && perp < bestAligned.perp)
      ) {
        bestAligned = { el, gap, perp };
      }
    } else {
      const score = gap + 2.4 * perp;
      if (!bestFallback || score < bestFallback.score) {
        bestFallback = { el, score };
      }
    }
  }

  return bestAligned?.el ?? bestFallback?.el ?? null;
}

/**
 * Full Controller-Only UI Navigator for native `<dialog>` menus, tabs, dropdowns, and sliders.
 * Uses top-layer `popover="manual"` so the glyph hint bar stays sharp above `<dialog>::backdrop`.
 */
export class GamepadUiNavigator {
  private readonly callbacks: GamepadNavCallbacks;
  private suspended = false;
  private active = false;
  private prevConfirm = false;
  private prevBack = false;
  private prevMenu = false;
  private prevL1 = false;
  private prevR1 = false;
  private heldDir: NavDir | null = null;
  private nextRepeatMs = 0;
  private lastMenuToggleMs = -1000;
  private hintBarEl: HTMLElement | null = null;
  private lastHintHtml = '';
  private lastScope: HTMLElement | null = null;

  constructor(callbacks: GamepadNavCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener(
      'pointermove',
      () => {
        if (this.active) this.setActive(false);
      },
      { passive: true },
    );
    this.ensureHintBar();
  }

  private ensureHintBar(): void {
    if (typeof document === 'undefined') return;
    let bar = document.getElementById('gamepad-hint-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'gamepad-hint-bar';
      bar.className = 'gamepad-hint-bar hidden';
      bar.setAttribute('aria-hidden', 'true');
      if ('popover' in HTMLElement.prototype) {
        bar.setAttribute('popover', 'manual');
      }
      document.body.appendChild(bar);
    }
    this.hintBarEl = bar;
  }

  private showHintBar(): void {
    const bar = this.hintBarEl;
    if (!bar) return;
    bar.classList.remove('hidden');
    const pop = bar as HTMLElement & { showPopover?: () => void };
    if (typeof pop.showPopover === 'function') {
      try {
        if (!bar.matches(':popover-open')) pop.showPopover();
      } catch {
        // ignore
      }
    }
  }

  private hideHintBar(): void {
    const bar = this.hintBarEl;
    if (!bar) return;
    bar.classList.add('hidden');
    const pop = bar as HTMLElement & { hidePopover?: () => void };
    if (typeof pop.hidePopover === 'function') {
      try {
        if (bar.matches(':popover-open')) pop.hidePopover();
      } catch {
        // ignore
      }
    }
  }

  private promoteHintBar(): void {
    const bar = this.hintBarEl;
    if (!bar || !this.active) return;
    const pop = bar as HTMLElement & { showPopover?: () => void; hidePopover?: () => void };
    if (typeof pop.showPopover === 'function') {
      try {
        if (bar.matches(':popover-open')) pop.hidePopover?.();
        pop.showPopover();
      } catch {
        // ignore
      }
    }
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (!suspended) this.syncSnapshot();
  }

  syncSnapshot(): void {
    const pad = this.getPrimaryPad();
    if (!pad) {
      this.prevConfirm = false;
      this.prevBack = false;
      this.prevMenu = false;
      this.prevL1 = false;
      this.prevR1 = false;
      this.heldDir = null;
      return;
    }
    const b = this.callbacks.getBindings();
    this.prevConfirm = isPadBtn(pad, 0);
    this.prevBack = isPadBtn(pad, 1);
    this.prevMenu = isGamepadActionPressed(pad, b.gamepad.menu, b.gamepadDeadzone);
    this.prevL1 = isPadBtn(pad, 4);
    this.prevR1 = isPadBtn(pad, 5);
    this.heldDir = this.readDirection(pad);
    this.nextRepeatMs = performance.now() + REPEAT_INITIAL_MS;
  }

  private setActive(isActive: boolean): void {
    this.active = isActive;
    document.body.classList.toggle('gamepad-nav-active', isActive);
    if (!isActive) this.hideHintBar();
  }

  private getPrimaryPad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function')
      return null;
    return (
      Array.from(navigator.getGamepads()).find((g): g is Gamepad => Boolean(g?.connected)) ?? null
    );
  }

  private readDirection(pad: Gamepad): NavDir | null {
    const up = isPadBtn(pad, 12);
    const down = isPadBtn(pad, 13);
    const left = isPadBtn(pad, 14);
    const right = isPadBtn(pad, 15);
    if (up && !down) return 'up';
    if (down && !up) return 'down';
    if (left && !right) return 'left';
    if (right && !left) return 'right';

    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    if (Math.abs(ax) > 0.55 || Math.abs(ay) > 0.55) {
      if (Math.abs(ax) >= Math.abs(ay)) return ax < 0 ? 'left' : 'right';
      return ay < 0 ? 'up' : 'down';
    }
    return null;
  }

  private ensureInitialFocus(scope: HTMLElement): HTMLElement | null {
    const active = document.activeElement as HTMLElement | null;
    if (active && scope.contains(active) && isVisible(active)) return active;
    const pref =
      scope.querySelector<HTMLElement>('[autofocus]:not(:disabled)') ??
      scope.querySelector<HTMLElement>('.btn.primary:not(:disabled)') ??
      getFocusable(scope)[0] ??
      null;
    if (pref) {
      pref.focus({ preventScroll: true });
      pref.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return pref;
  }

  private cycleTabs(scope: HTMLElement, delta: -1 | 1): void {
    const tabs = Array.from(
      scope.querySelectorAll<HTMLButtonElement>('.modal-tabs button:not(:disabled)'),
    ).filter(isVisible);
    if (tabs.length < 2) return;
    let idx = tabs.findIndex((b) => b.classList.contains('selected'));
    if (idx < 0) idx = 0;
    const next = tabs[(idx + delta + tabs.length) % tabs.length];
    next.click();
    next.focus({ preventScroll: true });
    this.callbacks.onFeedback?.('move');
  }

  private adjustFocused(el: HTMLElement, delta: -1 | 1): boolean {
    if (el instanceof HTMLInputElement && el.type === 'range') {
      const min = el.min !== '' ? Number(el.min) : 0;
      const max = el.max !== '' ? Number(el.max) : 100;
      const step = el.step && el.step !== 'any' ? Number(el.step) : (max - min) / 20;
      const next = Math.max(
        min,
        Math.min(max, Number((Number(el.value) + delta * step).toFixed(4))),
      );
      if (next !== Number(el.value)) {
        el.value = String(next);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        this.callbacks.onFeedback?.('move');
      }
      return true;
    }
    if (el instanceof HTMLSelectElement) {
      const opts = Array.from(el.options);
      if (opts.length <= 1) return true;
      el.selectedIndex = (el.selectedIndex + delta + opts.length) % opts.length;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      this.callbacks.onFeedback?.('move');
      return true;
    }
    return false;
  }

  private activateFocused(scope: HTMLElement): void {
    const el = this.ensureInitialFocus(scope);
    if (!el) return;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.checked = !el.checked;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      this.callbacks.onFeedback?.('confirm');
      return;
    }
    if (
      el instanceof HTMLSelectElement ||
      (el instanceof HTMLInputElement && el.type === 'range')
    ) {
      this.adjustFocused(el, 1);
      return;
    }
    this.callbacks.onFeedback?.('confirm');
    el.click();
  }

  private moveFocus(scope: HTMLElement, dir: NavDir): void {
    const cur = this.ensureInitialFocus(scope);
    if (!cur) return;
    if ((dir === 'left' || dir === 'right') && this.adjustFocused(cur, dir === 'right' ? 1 : -1)) {
      return;
    }
    const next = findSpatialCandidate(cur, getFocusable(scope), dir);
    if (next) {
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.callbacks.onFeedback?.('move');
    } else if (dir === 'up' || dir === 'down') {
      const scroller = cur.closest<HTMLElement>('.modal-shell') ?? scope;
      scroller.scrollBy({ top: dir === 'down' ? 140 : -140, behavior: 'smooth' });
    }
  }

  private updateHintBar(scope: HTMLElement | null, pad: Gamepad | null): void {
    if (!this.hintBarEl) return;
    if (!scope || !pad || !this.active) {
      this.hideHintBar();
      return;
    }
    const b = this.callbacks.getBindings();
    const fam: ResolvedPromptFamily = resolvePromptFamily(b.buttonPromptStyle, pad.id);
    const ok = fam === 'playstation' ? '✕' : fam === 'nintendo' ? 'B' : 'A';
    const back = fam === 'playstation' ? '○' : fam === 'nintendo' ? 'A' : 'B';
    const tabs = fam === 'playstation' ? 'L1 / R1' : fam === 'nintendo' ? 'L / R' : 'LB / RB';
    const focused = document.activeElement as HTMLElement | null;
    const adj =
      (focused instanceof HTMLInputElement && focused.type === 'range') ||
      focused instanceof HTMLSelectElement;

    const html = [
      '<kbd>D-PAD / STICK</kbd> MOVE',
      adj ? '<kbd>◀ ▶</kbd> ADJUST' : `<kbd>${ok}</kbd> SELECT`,
      `<kbd>${back}</kbd> RESUME`,
      `<kbd>${tabs}</kbd> TABS`,
    ].join('<span class="ghb-sep">·</span>');

    if (html !== this.lastHintHtml) {
      this.lastHintHtml = html;
      this.hintBarEl.innerHTML = html;
    }
    this.showHintBar();
  }

  poll(nowMs: number): void {
    if (this.suspended) return;
    const scope = this.callbacks.getActiveScope();
    const pad = this.getPrimaryPad();

    if (!scope || !pad) {
      this.hideHintBar();
      this.lastScope = scope;
      if (pad) {
        const b = this.callbacks.getBindings();
        this.prevConfirm = isPadBtn(pad, 0);
        this.prevBack = isPadBtn(pad, 1);
        this.prevMenu = isGamepadActionPressed(pad, b.gamepad.menu, b.gamepadDeadzone);
        this.prevL1 = isPadBtn(pad, 4);
        this.prevR1 = isPadBtn(pad, 5);
      }
      return;
    }

    if (scope !== this.lastScope) {
      this.lastScope = scope;
      if (this.active) {
        this.ensureInitialFocus(scope);
        this.promoteHintBar();
      }
    }

    const b = this.callbacks.getBindings();
    const curConfirm = isPadBtn(pad, 0);
    const curBack = isPadBtn(pad, 1);
    const curMenu = isGamepadActionPressed(pad, b.gamepad.menu, b.gamepadDeadzone);
    const curL1 = isPadBtn(pad, 4);
    const curR1 = isPadBtn(pad, 5);
    const dir = this.readDirection(pad);

    if ((dir || curConfirm || curBack || curMenu || curL1 || curR1) && !this.active) {
      this.setActive(true);
      this.ensureInitialFocus(scope);
    }

    if (curMenu && !this.prevMenu && nowMs - this.lastMenuToggleMs > 240) {
      this.lastMenuToggleMs = nowMs;
      this.callbacks.onFeedback?.('back');
      this.callbacks.onMenuToggle();
    } else if (curBack && !this.prevBack) {
      this.callbacks.onFeedback?.('back');
      this.callbacks.onBack();
    } else if (curConfirm && !this.prevConfirm) {
      this.activateFocused(scope);
    } else if (curL1 && !this.prevL1) {
      this.cycleTabs(scope, -1);
    } else if (curR1 && !this.prevR1) {
      this.cycleTabs(scope, 1);
    } else if (dir) {
      if (dir !== this.heldDir) {
        this.heldDir = dir;
        this.nextRepeatMs = nowMs + REPEAT_INITIAL_MS;
        this.moveFocus(scope, dir);
      } else if (nowMs >= this.nextRepeatMs) {
        this.nextRepeatMs = nowMs + REPEAT_RATE_MS;
        this.moveFocus(scope, dir);
      }
    } else {
      this.heldDir = null;
    }

    this.prevConfirm = curConfirm;
    this.prevBack = curBack;
    this.prevMenu = curMenu;
    this.prevL1 = curL1;
    this.prevR1 = curR1;
    this.updateHintBar(scope, pad);
  }
}
