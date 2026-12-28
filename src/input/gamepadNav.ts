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

const REPEAT_INITIAL_MS = 360;
const REPEAT_RATE_MS = 140;
const STICK_ENGAGE = 0.62;
const STICK_RELEASE = 0.28;
const STICK_SNAPBACK_LOCKOUT_MS = 190;
const POINTER_EXIT_PX = 28;

function isPadBtn(pad: Gamepad, idx: number): boolean {
  const b = pad.buttons[idx];
  return Boolean(b && (b.pressed || b.value > 0.5));
}

function isOppositeDir(a: NavDir, b: NavDir): boolean {
  return (
    (a === 'left' && b === 'right') ||
    (a === 'right' && b === 'left') ||
    (a === 'up' && b === 'down') ||
    (a === 'down' && b === 'up')
  );
}

function isEditableControl(el: HTMLElement | null): el is HTMLSelectElement | HTMLInputElement {
  if (!el) return false;
  if (el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && el.type === 'range';
}

function isVisible(el: HTMLElement): boolean {
  if (el.closest('.hidden') || el.hasAttribute('hidden')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

function getFocusable(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisible);
}

function getNavZone(el: HTMLElement): HTMLElement | null {
  return el.closest<HTMLElement>(
    '.modal-tabs, .modal-footer, .modal-header, .card, .daily-card, .mp-banner',
  );
}

/**
 * Predictable, console-grade Card-Aware & Row-Aware Spatial Navigator.
 * - Up/Down inside a card ALWAYS steps row-by-row without skipping narrow controls or sliders.
 * - Left/Right moves cleanly across the current row, hopping across adjacent columns only at row edges.
 * - Header / Tab Bar / Footer stay strictly horizontal on Left/Right (never flying diagonally into cards).
 */
export function findSpatialCandidate(
  current: HTMLElement,
  candidates: readonly HTMLElement[],
  dir: NavDir,
): HTMLElement | null {
  const cur = current.getBoundingClientRect();
  const curCx = (cur.left + cur.right) * 0.5;
  const curCy = (cur.top + cur.bottom) * 0.5;
  const curZone = getNavZone(current);
  const inHorizontalBar = Boolean(
    curZone?.classList.contains('modal-tabs') ||
      curZone?.classList.contains('modal-footer') ||
      curZone?.classList.contains('modal-header'),
  );
  const tol = 6;

  // Special ergonomic entry: pressing DOWN from the top-right PLAY button enters the active tab!
  if (dir === 'down' && curZone?.classList.contains('modal-header')) {
    const selectedTab = candidates.find(
      (c) => c.classList.contains('selected') && Boolean(c.closest('.modal-tabs')),
    );
    if (selectedTab) return selectedTab;
  }

  // ==================== VERTICAL NAVIGATION (UP / DOWN) ====================
  if (dir === 'up' || dir === 'down') {
    const directional: Array<{
      el: HTMLElement;
      r: DOMRect;
      cx: number;
      gap: number;
      overlaps: boolean;
      perp: number;
      sameZone: boolean;
    }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el === current) continue;
      const r = el.getBoundingClientRect();
      const gap = dir === 'down' ? r.top - cur.bottom : cur.top - r.bottom;
      if (gap < -tol) continue;
      const cx = (r.left + r.right) * 0.5;
      const overlaps = r.right > cur.left + 2 && r.left < cur.right - 2;
      const perp = Math.abs(cx - curCx);
      const zone = getNavZone(el);
      directional.push({
        el,
        r,
        cx,
        gap: Math.max(0, gap),
        overlaps,
        perp,
        sameZone: Boolean(curZone && zone === curZone),
      });
    }

    if (directional.length === 0) return null;

    // 1. Inside the same card: ALWAYS advance to the very next row (never skipping sliders or narrow rows!)
    const sameCard = directional.filter((d) => d.sameZone);
    if (sameCard.length > 0) {
      let minGap = Number.POSITIVE_INFINITY;
      for (const item of sameCard) {
        if (item.gap < minGap) minGap = item.gap;
      }
      const nextRow = sameCard.filter((item) => item.gap <= minGap + 18);
      nextRow.sort((a, b) => a.perp - b.perp || a.gap - b.gap);
      return nextRow[0]?.el ?? null;
    }

    // 2. Moving between zones (e.g., tabs -> cards, card -> footer, card -> lower card):
    // Prefer horizontally aligned items in the nearest zone below/above
    const aligned = directional.filter((d) => d.overlaps);
    if (aligned.length > 0) {
      aligned.sort((a, b) => a.gap - b.gap || a.perp - b.perp);
      return aligned[0]?.el ?? null;
    }
    directional.sort((a, b) => a.gap + a.perp * 1.4 - (b.gap + b.perp * 1.4));
    return directional[0]?.el ?? null;
  }

  // ==================== HORIZONTAL NAVIGATION (LEFT / RIGHT) ====================
  const sameRowSameZone: Array<{ el: HTMLElement; gap: number; perp: number }> = [];
  const otherZoneSameBand: Array<{ el: HTMLElement; gap: number; perp: number }> = [];

  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const gap = dir === 'right' ? r.left - cur.right : cur.left - r.right;
    if (gap < -tol) continue;

    const cy = (r.top + r.bottom) * 0.5;
    const perp = Math.abs(cy - curCy);
    const vOverlap = r.bottom > cur.top + 2 && r.top < cur.bottom - 2;
    const zone = getNavZone(el);
    const sameZone = Boolean(curZone && zone === curZone);

    if (sameZone && (vOverlap || perp <= 20)) {
      sameRowSameZone.push({ el, gap: Math.max(0, gap), perp });
    } else if (!sameZone && !inHorizontalBar) {
      // Allow clean cross-column card hopping ONLY to another card/banner (never up into tabs or down into footer)
      const targetInCard = Boolean(
        zone &&
          (zone.classList.contains('card') ||
            zone.classList.contains('daily-card') ||
            zone.classList.contains('mp-banner')),
      );
      if (targetInCard) {
        otherZoneSameBand.push({ el, gap: Math.max(0, gap), perp });
      }
    }
  }

  if (sameRowSameZone.length > 0) {
    sameRowSameZone.sort((a, b) => a.gap - b.gap || a.perp - b.perp);
    return sameRowSameZone[0]?.el ?? null;
  }

  if (otherZoneSameBand.length > 0) {
    otherZoneSameBand.sort((a, b) => a.perp * 2.4 + a.gap - (b.perp * 2.4 + b.gap));
    return otherZoneSameBand[0]?.el ?? null;
  }

  return null;
}

/**
 * Console-Grade Controller UI Navigator for native `<dialog>` menus, tabs, dropdowns, and sliders.
 * - Navigation mode: D-Pad / Stick strictly moves the amber focus selector (never mutates dropdowns/sliders accidentally!).
 * - Edit mode: Press Confirm (✕ / A) on any `<select>` or `<input type="range">` to lock into cyan Edit Mode,
 *   adjust cleanly with ◀ ▶, then Confirm (✕) to save or Back (○) to revert without closing the menu.
 * - Stick snap-back suppression: Schmitt trigger hysteresis + 190 ms opposite-axis rebound guard.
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

  // Direction state with separate D-Pad vs Analog Stick hysteresis & snap-back protection
  private heldDir: NavDir | null = null;
  private heldSource: 'dpad' | 'stick' | null = null;
  private stickLatchedDir: NavDir | null = null;
  private lastStickDir: NavDir | null = null;
  private stickReleasedAtMs = -10_000;
  private nextRepeatMs = 0;
  private lastMenuToggleMs = -1000;

  // Explicit Edit-Lock mode for <select> and <input type="range">
  private editingFocusId: string | null = null;
  private editingEl: HTMLSelectElement | HTMLInputElement | null = null;
  private editingOriginalValue = '';
  private selectPopupEl: HTMLElement | null = null;

  // Pointer jitter guard (only hide controller ring on real intentional mouse movement > 28px)
  private lastPointerX: number | null = null;
  private lastPointerY: number | null = null;

  private hintBarEl: HTMLElement | null = null;
  private lastHintHtml = '';
  private lastScope: HTMLElement | null = null;

  constructor(callbacks: GamepadNavCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener(
      'pointermove',
      (e) => {
        if (!this.active) {
          this.lastPointerX = e.clientX;
          this.lastPointerY = e.clientY;
          return;
        }
        if (this.lastPointerX === null || this.lastPointerY === null) {
          this.lastPointerX = e.clientX;
          this.lastPointerY = e.clientY;
          return;
        }
        const dist = Math.hypot(e.clientX - this.lastPointerX, e.clientY - this.lastPointerY);
        if (dist > POINTER_EXIT_PX) {
          this.lastPointerX = e.clientX;
          this.lastPointerY = e.clientY;
          this.exitEditMode(false);
          this.setActive(false);
        }
      },
      { passive: true },
    );
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (
          this.selectPopupEl &&
          e.target instanceof Node &&
          this.selectPopupEl.contains(e.target)
        ) {
          return;
        }
        if (this.active) {
          this.exitEditMode(false);
          this.setActive(false);
        }
      },
      { passive: true },
    );
    this.ensureHintBar();
    this.ensureSelectPopup();
  }

  private ensureSelectPopup(): void {
    if (typeof document === 'undefined') return;
    let pop = document.getElementById('gamepad-select-popup');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'gamepad-select-popup';
      pop.className = 'gamepad-select-popup hidden';
      pop.setAttribute('role', 'listbox');
      if ('popover' in HTMLElement.prototype) {
        pop.setAttribute('popover', 'manual');
      }
      document.body.appendChild(pop);
    }
    this.selectPopupEl = pop;
  }

  private openSelectPopup(sel: HTMLSelectElement): void {
    const pop = this.selectPopupEl;
    if (!pop) return;

    const opts = Array.from(sel.options);
    const activeIdx = Math.max(0, sel.selectedIndex);
    pop.innerHTML = '';

    for (let i = 0; i < opts.length; i++) {
      const opt = opts[i];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `gsp-option${i === activeIdx ? ' active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === activeIdx ? 'true' : 'false');
      row.dataset.optIdx = String(i);

      const left = document.createElement('span');
      left.className = 'gsp-opt-label';
      left.textContent = `${i === activeIdx ? '▸ ' : ''}${opt.textContent?.trim() ?? opt.value}`;
      row.appendChild(left);

      if (opt.value === this.editingOriginalValue) {
        const badge = document.createElement('span');
        badge.className = 'gsp-opt-badge';
        badge.textContent = '✓';
        row.appendChild(badge);
      }

      row.addEventListener('click', (ev) => {
        ev.stopPropagation();
        sel.selectedIndex = i;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        this.exitEditMode(false);
        sel.focus({ preventScroll: true });
        this.callbacks.onFeedback?.('confirm');
      });

      pop.appendChild(row);
    }

    // Anchor cleanly right below (or above if near bottom edge) the <select> in the top layer!
    const rect = sel.getBoundingClientRect();
    const width = Math.max(rect.width, 210);
    const leftPx = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left));
    const spaceBelow = window.innerHeight - rect.bottom - 68;
    const spaceAbove = rect.top - 16;
    const placeAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
    const maxH = Math.max(110, Math.min(260, placeAbove ? spaceAbove - 8 : spaceBelow - 8));

    pop.style.width = `${Math.round(width)}px`;
    pop.style.left = `${Math.round(leftPx)}px`;
    pop.style.maxHeight = `${Math.round(maxH)}px`;
    if (placeAbove) {
      pop.style.top = 'auto';
      pop.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
    } else {
      pop.style.bottom = 'auto';
      pop.style.top = `${Math.round(rect.bottom + 6)}px`;
    }

    pop.classList.remove('hidden');
    const popApi = pop as HTMLElement & { showPopover?: () => void; hidePopover?: () => void };
    if (typeof popApi.showPopover === 'function') {
      try {
        if (pop.matches(':popover-open')) popApi.hidePopover?.();
        popApi.showPopover();
      } catch {
        // ignore
      }
    }
    this.syncSelectPopupSelection(sel);
  }

  private syncSelectPopupSelection(sel: HTMLSelectElement): void {
    const pop = this.selectPopupEl;
    if (!pop || pop.classList.contains('hidden')) return;
    const activeIdx = Math.max(0, sel.selectedIndex);
    const rows = pop.querySelectorAll<HTMLButtonElement>('.gsp-option');
    rows.forEach((row, i) => {
      const isAct = i === activeIdx;
      row.classList.toggle('active', isAct);
      row.setAttribute('aria-selected', isAct ? 'true' : 'false');
      const lbl = row.querySelector<HTMLElement>('.gsp-opt-label');
      const rawText = sel.options[i]?.textContent?.trim() ?? sel.options[i]?.value ?? '';
      if (lbl) lbl.textContent = `${isAct ? '▸ ' : ''}${rawText}`;
      if (isAct) {
        row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
  }

  private closeSelectPopup(): void {
    const pop = this.selectPopupEl;
    if (!pop) return;
    pop.classList.add('hidden');
    const popApi = pop as HTMLElement & { hidePopover?: () => void };
    if (typeof popApi.hidePopover === 'function') {
      try {
        if (pop.matches(':popover-open')) popApi.hidePopover();
      } catch {
        // ignore
      }
    }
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
    if (suspended) {
      this.exitEditMode(false);
    } else {
      this.syncSnapshot();
    }
  }

  isEditingControl(): boolean {
    return this.editingEl !== null || this.editingFocusId !== null;
  }

  syncSnapshot(): void {
    this.exitEditMode(false);
    const pad = this.getPrimaryPad();
    if (!pad) {
      this.prevConfirm = false;
      this.prevBack = false;
      this.prevMenu = false;
      this.prevL1 = false;
      this.prevR1 = false;
      this.heldDir = null;
      this.heldSource = null;
      this.stickLatchedDir = null;
      return;
    }
    const b = this.callbacks.getBindings();
    this.prevConfirm = isPadBtn(pad, 0);
    this.prevBack = isPadBtn(pad, 1);
    this.prevMenu = isGamepadActionPressed(pad, b.gamepad.menu, b.gamepadDeadzone);
    this.prevL1 = isPadBtn(pad, 4);
    this.prevR1 = isPadBtn(pad, 5);
    const read = this.readDirection(pad, performance.now());
    this.heldDir = read.dir;
    this.heldSource = read.source;
    this.nextRepeatMs = performance.now() + REPEAT_INITIAL_MS;
  }

  private setActive(isActive: boolean): void {
    this.active = isActive;
    document.body.classList.toggle('gamepad-nav-active', isActive);
    if (!isActive) {
      document.body.classList.remove('gamepad-editing-control');
      this.hideHintBar();
    }
  }

  private getPrimaryPad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function')
      return null;
    return (
      Array.from(navigator.getGamepads()).find((g): g is Gamepad => Boolean(g?.connected)) ?? null
    );
  }

  private readDpadDir(pad: Gamepad): NavDir | null {
    const up = isPadBtn(pad, 12);
    const down = isPadBtn(pad, 13);
    const left = isPadBtn(pad, 14);
    const right = isPadBtn(pad, 15);
    if (up && !down) return 'up';
    if (down && !up) return 'down';
    if (left && !right) return 'left';
    if (right && !left) return 'right';

    // Non-standard Linux/HID D-Pad axes fallback (axes[6]/axes[7])
    if (pad.mapping !== 'standard' && pad.axes.length >= 8) {
      const hx = pad.axes[6] ?? 0;
      const hy = pad.axes[7] ?? 0;
      if (Math.abs(hx) > 0.5) return hx < 0 ? 'left' : 'right';
      if (Math.abs(hy) > 0.5) return hy < 0 ? 'up' : 'down';
    }
    return null;
  }

  private readDirection(
    pad: Gamepad,
    nowMs: number,
  ): { dir: NavDir | null; source: 'dpad' | 'stick' | null } {
    // 1. Digital D-Pad always takes immediate priority (no stick snap-back lockout!)
    const dpad = this.readDpadDir(pad);
    if (dpad) {
      return { dir: dpad, source: 'dpad' };
    }

    // 2. Analog Left Stick with Schmitt-trigger hysteresis + opposite-axis snap-back suppression!
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const mag = Math.hypot(ax, ay);

    if (this.stickLatchedDir) {
      if (mag < STICK_RELEASE) {
        this.lastStickDir = this.stickLatchedDir;
        this.stickReleasedAtMs = nowMs;
        this.stickLatchedDir = null;
        return { dir: null, source: null };
      }
      // Keep latched direction while tilted unless decisively pushed to a new direction
      if (mag >= STICK_ENGAGE) {
        const nextDir: NavDir =
          Math.abs(ax) >= Math.abs(ay) ? (ax < 0 ? 'left' : 'right') : ay < 0 ? 'up' : 'down';
        this.stickLatchedDir = nextDir;
      }
      return { dir: this.stickLatchedDir, source: 'stick' };
    }

    if (mag >= STICK_ENGAGE) {
      const candidate: NavDir =
        Math.abs(ax) >= Math.abs(ay) ? (ax < 0 ? 'left' : 'right') : ay < 0 ? 'up' : 'down';
      // Suppress mechanical spring snap-back crossing center to opposite axis within 190 ms!
      if (
        this.lastStickDir &&
        isOppositeDir(candidate, this.lastStickDir) &&
        nowMs - this.stickReleasedAtMs < STICK_SNAPBACK_LOCKOUT_MS
      ) {
        return { dir: null, source: null };
      }
      this.stickLatchedDir = candidate;
      return { dir: candidate, source: 'stick' };
    }

    return { dir: null, source: null };
  }

  private resolveEditingElement(scope: HTMLElement): HTMLSelectElement | HTMLInputElement | null {
    if (this.editingEl?.isConnected && scope.contains(this.editingEl)) {
      return this.editingEl;
    }
    if (this.editingFocusId) {
      const found = scope.querySelector<HTMLElement>(`[data-focus-id="${this.editingFocusId}"]`);
      if (isEditableControl(found)) {
        this.editingEl = found;
        found.classList.add('gp-editing');
        if (found instanceof HTMLSelectElement) {
          this.openSelectPopup(found);
        }
        return found;
      }
    }
    if (this.editingEl || this.editingFocusId) {
      this.exitEditMode(false);
    }
    return null;
  }

  private enterEditMode(el: HTMLSelectElement | HTMLInputElement): void {
    this.exitEditMode(false);
    this.editingEl = el;
    this.editingFocusId = el.getAttribute('data-focus-id');
    this.editingOriginalValue = el.value;
    el.classList.add('gp-editing');
    document.body.classList.add('gamepad-editing-control');
    if (el instanceof HTMLSelectElement) {
      this.openSelectPopup(el);
    }
    this.callbacks.onFeedback?.('confirm');
  }

  private exitEditMode(revert: boolean): void {
    const el = this.editingEl;
    this.closeSelectPopup();
    if (el) {
      if (revert && el.isConnected && el.value !== this.editingOriginalValue) {
        el.value = this.editingOriginalValue;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      el.classList.remove('gp-editing');
    }
    this.editingEl = null;
    this.editingFocusId = null;
    this.editingOriginalValue = '';
    document.body.classList.remove('gamepad-editing-control');
  }

  private ensureInitialFocus(scope: HTMLElement): HTMLElement | null {
    const active = document.activeElement as HTMLElement | null;
    if (active && scope.contains(active) && isVisible(active)) return active;
    const pref =
      scope.querySelector<HTMLElement>('.modal-tabs button.selected:not(:disabled)') ??
      scope.querySelector<HTMLElement>('[data-focus-id="btn-deploy"]:not(:disabled)') ??
      getFocusable(scope)[0] ??
      null;
    if (pref) {
      pref.focus({ preventScroll: true });
      pref.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return pref;
  }

  private cycleTabs(scope: HTMLElement, delta: -1 | 1): void {
    this.exitEditMode(false);
    const tabs = Array.from(
      scope.querySelectorAll<HTMLButtonElement>('.modal-tabs button:not(:disabled)'),
    ).filter(isVisible);
    if (tabs.length < 2) return;
    let idx = tabs.findIndex((b) => b.classList.contains('selected'));
    if (idx < 0) idx = 0;
    const next = tabs[(idx + delta + tabs.length) % tabs.length];
    const nextFocusId = next.getAttribute('data-focus-id');
    next.click();
    // Re-query inside the freshly rendered DOM (never focus a detached button!)
    if (nextFocusId) {
      const fresh = scope.querySelector<HTMLElement>(`[data-focus-id="${nextFocusId}"]`);
      fresh?.focus({ preventScroll: true });
    } else if (next.isConnected) {
      next.focus({ preventScroll: true });
    }
    this.callbacks.onFeedback?.('move');
  }

  private adjustEditableControl(el: HTMLSelectElement | HTMLInputElement, delta: -1 | 1): boolean {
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
      this.syncSelectPopupSelection(el);
      this.callbacks.onFeedback?.('move');
      return true;
    }
    return false;
  }

  private activateFocused(scope: HTMLElement): void {
    const editing = this.resolveEditingElement(scope);
    if (editing) {
      // Confirm & exit Edit Mode, keeping focus locked on this exact control!
      this.exitEditMode(false);
      editing.focus({ preventScroll: true });
      this.callbacks.onFeedback?.('confirm');
      return;
    }

    const el = this.ensureInitialFocus(scope);
    if (!el) return;

    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.checked = !el.checked;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      this.callbacks.onFeedback?.('confirm');
      return;
    }

    if (isEditableControl(el)) {
      this.enterEditMode(el);
      return;
    }

    this.callbacks.onFeedback?.('confirm');
    el.click();
  }

  private moveFocus(scope: HTMLElement, dir: NavDir): void {
    const editing = this.resolveEditingElement(scope);
    if (editing) {
      // Inside Edit Mode: Left/Right (or Up/Down on <select>) adjusts the locked control smoothly!
      if (dir === 'left' || dir === 'right') {
        this.adjustEditableControl(editing, dir === 'right' ? 1 : -1);
      } else if (editing instanceof HTMLSelectElement) {
        this.adjustEditableControl(editing, dir === 'down' ? 1 : -1);
      }
      return;
    }

    const cur = this.ensureInitialFocus(scope);
    if (!cur) return;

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
    const editing = this.resolveEditingElement(scope);
    const focused = document.activeElement as HTMLElement | null;

    let html: string;
    if (editing instanceof HTMLSelectElement) {
      html = [
        '<kbd>▲ ▼</kbd> PICK OPTION',
        `<kbd>${ok}</kbd> SELECT`,
        `<kbd>${back}</kbd> CANCEL`,
      ].join('<span class="ghb-sep">·</span>');
    } else if (editing) {
      html = [
        '<kbd>◀ ▶</kbd> ADJUST VALUE',
        `<kbd>${ok}</kbd> DONE`,
        `<kbd>${back}</kbd> CANCEL`,
      ].join('<span class="ghb-sep">·</span>');
    } else {
      const actionLbl =
        focused instanceof HTMLSelectElement
          ? 'OPEN LIST'
          : isEditableControl(focused)
            ? 'EDIT VALUE'
            : 'SELECT';
      html = [
        '<kbd>D-PAD / STICK</kbd> MOVE',
        `<kbd>${ok}</kbd> ${actionLbl}`,
        `<kbd>${back}</kbd> RESUME`,
        `<kbd>${tabs}</kbd> TABS`,
      ].join('<span class="ghb-sep">·</span>');
    }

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
      this.exitEditMode(false);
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
      this.exitEditMode(false);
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
    const { dir, source } = this.readDirection(pad, nowMs);

    if ((dir || curConfirm || curBack || curMenu || curL1 || curR1) && !this.active) {
      this.setActive(true);
      this.ensureInitialFocus(scope);
      this.promoteHintBar();
    }

    if (curMenu && !this.prevMenu && nowMs - this.lastMenuToggleMs > 240) {
      this.lastMenuToggleMs = nowMs;
      this.exitEditMode(false);
      this.callbacks.onFeedback?.('back');
      this.callbacks.onMenuToggle();
    } else if (curBack && !this.prevBack) {
      const editing = this.resolveEditingElement(scope);
      if (editing) {
        // Back (○) cancels Edit Mode cleanly & reverts value WITHOUT closing the whole menu!
        this.exitEditMode(true);
        editing.focus({ preventScroll: true });
        this.callbacks.onFeedback?.('back');
      } else {
        this.callbacks.onFeedback?.('back');
        this.callbacks.onBack();
      }
    } else if (curConfirm && !this.prevConfirm) {
      this.activateFocused(scope);
    } else if (curL1 && !this.prevL1) {
      this.cycleTabs(scope, -1);
    } else if (curR1 && !this.prevR1) {
      this.cycleTabs(scope, 1);
    } else if (dir) {
      if (dir !== this.heldDir || source !== this.heldSource) {
        this.heldDir = dir;
        this.heldSource = source;
        this.nextRepeatMs = nowMs + REPEAT_INITIAL_MS;
        this.moveFocus(scope, dir);
      } else if (nowMs >= this.nextRepeatMs) {
        this.nextRepeatMs = nowMs + REPEAT_RATE_MS;
        this.moveFocus(scope, dir);
      }
    } else {
      this.heldDir = null;
      this.heldSource = null;
    }

    this.prevConfirm = curConfirm;
    this.prevBack = curBack;
    this.prevMenu = curMenu;
    this.prevL1 = curL1;
    this.prevR1 = curR1;
    this.updateHintBar(scope, pad);
  }
}
