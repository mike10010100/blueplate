import type { DiscoveredLobby } from '@mike10010100/skymatch';
import { ARMOR_CLASSES, GRENADES, PACK_LABELS, WEAPONS } from '../content/loadouts';
import {
  applyGamepadPreset,
  type ButtonPromptStyle,
  type ControlBindings,
  cloneBindings,
  createDefaultBindings,
  formatGamepadBinding,
  GAME_ACTIONS,
  GAMEPAD_PRESETS,
  type GameAction,
  type GamepadBinding,
  type GamepadPresetId,
  type ResolvedPromptFamily,
  resolvePromptFamily,
} from '../input/bindings';
import type { DualSenseDemoCue, DualSenseStatus } from '../input/dualsenseHaptics';
import { len3, MS_TO_KMH } from '../sim/detMath';
import type {
  ArmorClassId,
  BotDifficulty,
  GameModeId,
  PackId,
  SimEvent,
  WeaponId,
} from '../sim/types';
import type { GameWorld } from '../sim/world';
import type { VgsChatEntry, VgsController } from './vgs';

export interface MenuSelection {
  mode: GameModeId;
  botsPerTeam: number;
  botDifficulty: BotDifficulty;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  thirdPerson: boolean;
  muted: boolean;
}

export interface HudCallbacks {
  onApplyAndPlay: (sel: MenuSelection, restartMatch: boolean) => void;
  onAtprotoSignIn: (handle: string) => Promise<void>;
  onAtprotoSignOut: () => Promise<void>;
  onRefreshSkyMatch: () => Promise<DiscoveredLobby[]>;
  getBindings: () => ControlBindings;
  onUpdateBindings: (next: ControlBindings) => void;
  onCaptureStateChange: (capturing: boolean) => void;
  getDualSenseStatus: () => DualSenseStatus;
  onConnectDualSense: () => Promise<DualSenseStatus>;
  onPlayHapticDemo: (cue: DualSenseDemoCue) => void;
}

interface KillLine {
  text: string;
  midair: boolean;
  expiresAt: number;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class HudController {
  private readonly hudRoot: HTMLElement;
  private readonly overlayRoot: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private dialog!: HTMLDialogElement;
  private activeTab: 'loadout' | 'controller' = 'loadout';
  private selection: MenuSelection;
  private atprotoHandle: string | null = null;
  private discoveredLobbies: DiscoveredLobby[] = [];
  private skyMatchStatus = 'SkyMatch ATProto Server Browser ready (Tier 0 Zero-Server)';

  // Live controller remap capture state
  private capturingAction: GameAction | null = null;
  private captureRaf = 0;
  private monitorRaf = 0;
  private captureHeldButtons = new Set<number>();
  private captureInitialAxes: number[] = [];
  private captureKeyCancel: ((e: KeyboardEvent) => void) | null = null;

  private killLines: KillLine[] = [];
  private vgsFeed: VgsChatEntry[] = [];
  private accoladeText = '';
  private accoladeSub = '';
  private accoladeUntil = 0;
  private hitFlashUntil = 0;
  private hitFlashDirect = false;
  private lastHintModeKey = '';

  // Cached HUD DOM nodes
  private elCrosshair!: HTMLElement;
  private elScoreDs!: HTMLElement;
  private elScoreBe!: HTMLElement;
  private elFlagDs!: HTMLElement;
  private elFlagBe!: HTMLElement;
  private elModeBadge!: HTMLElement;
  private elHints!: HTMLElement;
  private elHpText!: HTMLElement;
  private elEnText!: HTMLElement;
  private elHpBar!: HTMLElement;
  private elEnBar!: HTMLElement;
  private elSpeedVal!: HTMLElement;
  private elPillSki!: HTMLElement;
  private elPillJet!: HTMLElement;
  private elPillDownjet!: HTMLElement;
  private elPillShield!: HTMLElement;
  private elWep0!: HTMLElement;
  private elWep1!: HTMLElement;
  private elGrenade!: HTMLElement;
  private elPackLine!: HTMLElement;
  private elAccolade!: HTMLElement;
  private elAccoladeMain!: HTMLElement;
  private elAccoladeSub!: HTMLElement;
  private elKillfeed!: HTMLElement;
  private elVgsFeed!: HTMLElement;
  private elVgsMenu!: HTMLElement;
  private elClickLock!: HTMLElement;

  constructor(
    hudRoot: HTMLElement,
    overlayRoot: HTMLElement,
    initial: MenuSelection,
    callbacks: HudCallbacks,
  ) {
    this.hudRoot = hudRoot;
    this.overlayRoot = overlayRoot;
    this.selection = { ...initial, weapons: [...initial.weapons] };
    this.callbacks = callbacks;

    this.mountHud();
    this.mountDialog();
  }

  getActiveDialogElement(): HTMLElement | null {
    return this.dialog.open ? this.dialog : null;
  }

  isCapturingRemap(): boolean {
    return this.capturingAction !== null;
  }

  setAtprotoHandle(handle: string | null): void {
    this.atprotoHandle = handle;
    if (this.dialog.open && !this.capturingAction) this.renderDialogBody();
  }

  refreshDualSenseUi(): void {
    if (this.dialog.open && this.activeTab === 'controller' && !this.capturingAction) {
      this.renderDialogBody();
    }
  }

  isMenuOpen(): boolean {
    return this.dialog.open;
  }

  openMenu(): void {
    this.stopRemapCapture();
    this.renderDialogBody();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.startLivePadMonitor();
  }

  closeMenu(): void {
    this.stopRemapCapture();
    this.stopLivePadMonitor();
    if (this.dialog.open) {
      this.dialog.close();
    }
  }

  pushVgsEntry(entry: VgsChatEntry): void {
    this.vgsFeed.push(entry);
    if (this.vgsFeed.length > 6) this.vgsFeed.shift();
    this.renderVgsFeed();
  }

  ingestEvents(events: readonly SimEvent[], world: GameWorld): void {
    const humanId = world.getHuman().id;
    const now = performance.now();

    for (const ev of events) {
      if (ev.type === 'hit' && ev.actorId === humanId && ev.targetId !== humanId) {
        this.hitFlashUntil = now + (ev.isDirect ? 220 : 120);
        this.hitFlashDirect = Boolean(ev.isDirect);
      } else if (ev.type === 'accolade' && ev.actorId === humanId && ev.label) {
        this.accoladeText = ev.label;
        this.accoladeSub = ev.value ? `MIDAIR DIRECT · ${ev.value}M ALTITUDE` : 'MIDAIR DIRECT HIT';
        this.accoladeUntil = now + 2200;
      } else if (ev.type === 'flag_cap' && ev.label) {
        const actor = world.players.find((p) => p.id === ev.actorId);
        this.accoladeText = ev.label;
        this.accoladeSub = actor
          ? `${actor.handle} SCORED FOR ${ev.team === 0 ? 'DIAMOND SWORD' : 'BLOOD EAGLE'}`
          : '';
        this.accoladeUntil = now + 2400;
      } else if (ev.type === 'kill') {
        const killer = world.players.find((p) => p.id === ev.actorId);
        const victim = world.players.find((p) => p.id === ev.targetId);
        const kName = killer ? killer.handle : 'TERRAIN';
        const vName = victim ? victim.handle : 'UNKNOWN';
        const wep = ev.weaponId ? ev.weaponId.replace(/_/g, ' ').toUpperCase() : 'IMPACT';
        this.killLines.push({
          text: `${kName} [${wep}${ev.isMidair ? ' ★' : ''}] ${vName}`,
          midair: Boolean(ev.isMidair),
          expiresAt: now + 7500,
        });
        if (this.killLines.length > 5) this.killLines.shift();
      }
    }
  }

  update(
    world: GameWorld,
    vgs: VgsController,
    pointerLocked: boolean,
    usingGamepad: boolean,
    promptFamily: ResolvedPromptFamily,
  ): void {
    const p = world.getHuman();
    const speedKmh = Math.round(len3(p.vel.x, p.vel.y, p.vel.z) * MS_TO_KMH);
    const now = performance.now();

    // Update top-left hints dynamically when switching between Mouse+KB and Controller!
    const bindings = this.callbacks.getBindings();
    const hintKey = `${usingGamepad ? 'gp' : 'kb'}:${promptFamily}:${bindings.southpawSticks ? 'sp' : 'std'}:${JSON.stringify(bindings.gamepad.ski)}:${JSON.stringify(bindings.gamepad.jet)}:${JSON.stringify(bindings.gamepad.downjet)}:${JSON.stringify(bindings.gamepad.fire)}`;
    if (hintKey !== this.lastHintModeKey) {
      this.lastHintModeKey = hintKey;
      if (usingGamepad) {
        const fmt = (act: GameAction) =>
          bindings.gamepad[act][0]
            ? formatGamepadBinding(bindings.gamepad[act][0], promptFamily)
            : 'UNBOUND';
        const moveStick = bindings.southpawSticks ? 'R-STICK' : 'L-STICK';
        const aimStick = bindings.southpawSticks ? 'L-STICK' : 'R-STICK';
        this.elHints.innerHTML = `
          <div><strong>${moveStick}</strong> Move · <strong>${aimStick}</strong> Aim · <strong>${escapeHtml(fmt('ski'))}</strong> Ski · <strong>${escapeHtml(fmt('jet'))}</strong> Jet · <strong>${escapeHtml(fmt('downjet'))}</strong> Downjet</div>
          <div><strong>${escapeHtml(fmt('fire'))}</strong> Fire · <strong>${escapeHtml(fmt('grenade'))}</strong> Nitron · <strong>${escapeHtml(fmt('swapWeapon'))}</strong> Swap · <strong>${escapeHtml(fmt('vgsShazbot'))}</strong> Shazbot! · <strong>${escapeHtml(fmt('menu'))}</strong> Menu</div>
        `;
      } else {
        this.elHints.innerHTML = `
          <div><strong>SPACE</strong> Ski · <strong>RMB</strong> Jet · <strong>SHIFT/CTRL</strong> Downjet</div>
          <div><strong>LMB</strong> Fire · <strong>G</strong> Nitron · <strong>V</strong> VGS (VGS=Shazbot!) · <strong>X</strong> 3rd-Person · <strong>TAB/B</strong> Menu</div>
        `;
      }
    }

    // Crosshair hit flash
    const flashing = now < this.hitFlashUntil;
    this.elCrosshair.className = flashing
      ? this.hitFlashDirect
        ? 'crosshair direct'
        : 'crosshair hit'
      : 'crosshair';

    // Top scoreboard
    this.elScoreDs.textContent = String(world.teamScores[0]);
    this.elScoreBe.textContent = String(world.teamScores[1]);
    this.elModeBadge.textContent = `${world.map.name} · ${world.config.mode.toUpperCase()}`;

    if (world.config.mode === 'ctf') {
      const f0 = world.flags[0];
      const f1 = world.flags[1];
      this.elFlagDs.textContent = f0.atHome ? 'HOME' : f0.carrierId ? 'TAKEN' : 'DROPPED';
      this.elFlagDs.className = f0.atHome ? 'flag-pill' : 'flag-pill taken';
      this.elFlagBe.textContent = f1.atHome ? 'HOME' : f1.carrierId ? 'TAKEN' : 'DROPPED';
      this.elFlagBe.className = f1.atHome ? 'flag-pill' : 'flag-pill taken';
    } else {
      this.elFlagDs.textContent = `BP ${p.bluePlates}`;
      this.elFlagDs.className = 'flag-pill';
      this.elFlagBe.textContent = `MAX ${Math.round(p.topSpeedKmh)}`;
      this.elFlagBe.className = 'flag-pill';
    }

    // Health & Energy meters
    const hpPct = Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100));
    const enPct = Math.max(0, Math.min(100, (p.energy / p.maxEnergy) * 100));
    this.elHpText.textContent = `${Math.ceil(p.hp)} / ${p.maxHp}`;
    this.elEnText.textContent = `${Math.round(p.energy)} / ${p.maxEnergy}`;
    this.elHpBar.style.width = `${hpPct}%`;
    this.elHpBar.className = hpPct < 30 ? 'bar-fill hp low' : 'bar-fill hp';
    this.elEnBar.style.width = `${enPct}%`;

    // Speedometer + flight state pills
    this.elSpeedVal.textContent = String(speedKmh);
    this.elSpeedVal.className =
      speedKmh >= 240 ? 'speed-val blazing' : speedKmh >= 150 ? 'speed-val fast' : 'speed-val';
    this.elPillSki.className = p.skiing ? 'pill-tag on-ski' : 'pill-tag';
    this.elPillJet.className = p.jetting ? 'pill-tag on-jet' : 'pill-tag';
    this.elPillDownjet.className = p.downjetting ? 'pill-tag on-downjet' : 'pill-tag';
    this.elPillDownjet.style.display = p.pack === 'downjet' ? '' : 'none';
    this.elPillShield.className = p.shieldActive ? 'pill-tag on-shield' : 'pill-tag';
    this.elPillShield.style.display = p.pack === 'shield' ? '' : 'none';

    // Weapons & pack card
    const w0 = WEAPONS[p.weapons[0]];
    const w1 = WEAPONS[p.weapons[1]];
    this.elWep0.textContent = `[1] ${w0.shortName}`;
    this.elWep0.className = p.activeSlot === 0 ? 'weapon-item active' : 'weapon-item';
    this.elWep1.textContent = `[2] ${w1.shortName}`;
    this.elWep1.className = p.activeSlot === 1 ? 'weapon-item active' : 'weapon-item';
    const gKey = usingGamepad
      ? formatGamepadBinding(
          bindings.gamepad.grenade[0] ?? { kind: 'button', index: 1 },
          promptFamily,
        )
      : 'G';
    this.elGrenade.textContent = `[${gKey}] ${GRENADES[p.grenadeType].name} ×${p.grenadeAmmo}`;
    const cdText =
      p.pack === 'thrust' && p.thrustCooldown > 0
        ? ` (${p.thrustCooldown.toFixed(1)}s)`
        : p.pack === 'shield' && p.shieldActive
          ? ' [ON]'
          : '';
    this.elPackLine.textContent = `PACK: ${PACK_LABELS[p.pack].name.toUpperCase()}${cdText}`;

    // Accolade banner
    if (now < this.accoladeUntil) {
      this.elAccoladeMain.textContent = this.accoladeText;
      this.elAccoladeSub.textContent = this.accoladeSub;
      this.elAccolade.className = 'accolade-banner show';
    } else {
      this.elAccolade.className = 'accolade-banner';
    }

    // Killfeed pruning
    this.killLines = this.killLines.filter((k) => k.expiresAt > now);
    this.elKillfeed.innerHTML = this.killLines
      .map((k) => `<div class="kill-line${k.midair ? ' midair' : ''}">${escapeHtml(k.text)}</div>`)
      .join('');

    // VGS live menu
    if (vgs.isOpen()) {
      const opts = vgs.getOptions();
      this.elVgsMenu.style.display = 'block';
      this.elVgsMenu.innerHTML = `
        <div class="vgs-menu-title">${escapeHtml(vgs.getPath())} · QUICK VOICE</div>
        ${opts
          .map(
            (o) =>
              `<div class="vgs-opt"><span class="vgs-key">${escapeHtml(o.key)}</span><span>${escapeHtml(o.label)}${o.isBranch ? ' ▸' : ''}</span></div>`,
          )
          .join('')}
      `;
    } else {
      this.elVgsMenu.style.display = 'none';
    }

    // Hide pointer-lock prompt completely when playing with a controller!
    this.elClickLock.style.display =
      !this.dialog.open && !pointerLocked && !usingGamepad ? 'block' : 'none';
  }

  private renderVgsFeed(): void {
    this.elVgsFeed.innerHTML = this.vgsFeed
      .map(
        (m) =>
          `<div class="vgs-msg${m.team === 1 ? ' team-be' : ''}"><strong>${escapeHtml(m.senderHandle)}</strong> [${escapeHtml(m.code)}]: ${escapeHtml(m.text)}</div>`,
      )
      .join('');
  }

  private mountHud(): void {
    this.hudRoot.innerHTML = `
      <div class="crosshair" id="bp-crosshair">
        <div class="crosshair-ring"></div>
        <div class="crosshair-dot"></div>
      </div>

      <div class="hud-top">
        <div class="score-team ds"><span>DS</span><span class="score-num" id="bp-score-ds">0</span><span class="flag-pill" id="bp-flag-ds">HOME</span></div>
        <div class="hud-mode-badge" id="bp-mode-badge">KATABATIC SPIRE · CTF</div>
        <div class="score-team be"><span class="flag-pill" id="bp-flag-be">HOME</span><span class="score-num" id="bp-score-be">0</span><span>BE</span></div>
      </div>

      <div class="hud-hints" id="bp-hints"></div>

      <div class="accolade-banner" id="bp-accolade">
        <div id="bp-accolade-main"></div>
        <div class="accolade-sub" id="bp-accolade-sub"></div>
      </div>

      <div class="killfeed" id="bp-killfeed"></div>
      <div class="vgs-menu" id="bp-vgs-menu" style="display:none"></div>
      <div class="vgs-feed" id="bp-vgs-feed"></div>
      <div class="click-to-lock" id="bp-click-lock" style="display:none">CLICK ARENA TO LOCK MOUSE · OR MOVE CONTROLLER STICKS · TAB FOR MENU</div>

      <div class="hud-bottom">
        <div class="meter-card">
          <div class="meter-row"><span>ARMOR</span><strong id="bp-hp-text">900 / 900</strong></div>
          <div class="bar-track"><div class="bar-fill hp" id="bp-hp-bar" style="width:100%"></div></div>
          <div class="meter-row"><span>ENERGY</span><strong id="bp-en-text">115 / 115</strong></div>
          <div class="bar-track"><div class="bar-fill en" id="bp-en-bar" style="width:100%"></div></div>
        </div>

        <div class="speed-card">
          <div class="speed-val" id="bp-speed-val">0</div>
          <div class="speed-unit">KM / H</div>
          <div class="flight-pills">
            <span class="pill-tag" id="bp-pill-ski">SKI</span>
            <span class="pill-tag" id="bp-pill-jet">JET</span>
            <span class="pill-tag" id="bp-pill-downjet">DOWNJET</span>
            <span class="pill-tag" id="bp-pill-shield">SHIELD</span>
          </div>
        </div>

        <div class="meter-card">
          <div class="weapon-list">
            <div class="weapon-item active" id="bp-wep-0">[1] L-FUSOR</div>
            <div class="weapon-item" id="bp-wep-1">[2] CHAINGUN</div>
            <div class="meter-row" style="margin:2px 0 0"><span id="bp-grenade">[G] Impact Nitron ×3</span></div>
            <div class="meter-row" style="margin:0"><strong id="bp-pack-line">PACK: DOWNJET PACK</strong></div>
          </div>
        </div>
      </div>
    `;

    this.elCrosshair = this.hudRoot.querySelector('#bp-crosshair') as HTMLElement;
    this.elScoreDs = this.hudRoot.querySelector('#bp-score-ds') as HTMLElement;
    this.elScoreBe = this.hudRoot.querySelector('#bp-score-be') as HTMLElement;
    this.elFlagDs = this.hudRoot.querySelector('#bp-flag-ds') as HTMLElement;
    this.elFlagBe = this.hudRoot.querySelector('#bp-flag-be') as HTMLElement;
    this.elModeBadge = this.hudRoot.querySelector('#bp-mode-badge') as HTMLElement;
    this.elHints = this.hudRoot.querySelector('#bp-hints') as HTMLElement;
    this.elHpText = this.hudRoot.querySelector('#bp-hp-text') as HTMLElement;
    this.elEnText = this.hudRoot.querySelector('#bp-en-text') as HTMLElement;
    this.elHpBar = this.hudRoot.querySelector('#bp-hp-bar') as HTMLElement;
    this.elEnBar = this.hudRoot.querySelector('#bp-en-bar') as HTMLElement;
    this.elSpeedVal = this.hudRoot.querySelector('#bp-speed-val') as HTMLElement;
    this.elPillSki = this.hudRoot.querySelector('#bp-pill-ski') as HTMLElement;
    this.elPillJet = this.hudRoot.querySelector('#bp-pill-jet') as HTMLElement;
    this.elPillDownjet = this.hudRoot.querySelector('#bp-pill-downjet') as HTMLElement;
    this.elPillShield = this.hudRoot.querySelector('#bp-pill-shield') as HTMLElement;
    this.elWep0 = this.hudRoot.querySelector('#bp-wep-0') as HTMLElement;
    this.elWep1 = this.hudRoot.querySelector('#bp-wep-1') as HTMLElement;
    this.elGrenade = this.hudRoot.querySelector('#bp-grenade') as HTMLElement;
    this.elPackLine = this.hudRoot.querySelector('#bp-pack-line') as HTMLElement;
    this.elAccolade = this.hudRoot.querySelector('#bp-accolade') as HTMLElement;
    this.elAccoladeMain = this.hudRoot.querySelector('#bp-accolade-main') as HTMLElement;
    this.elAccoladeSub = this.hudRoot.querySelector('#bp-accolade-sub') as HTMLElement;
    this.elKillfeed = this.hudRoot.querySelector('#bp-killfeed') as HTMLElement;
    this.elVgsFeed = this.hudRoot.querySelector('#bp-vgs-feed') as HTMLElement;
    this.elVgsMenu = this.hudRoot.querySelector('#bp-vgs-menu') as HTMLElement;
    this.elClickLock = this.hudRoot.querySelector('#bp-click-lock') as HTMLElement;
  }

  private mountDialog(): void {
    this.dialog = document.createElement('dialog');
    this.dialog.id = 'blueplate-menu';
    this.dialog.setAttribute('aria-labelledby', 'bp-menu-title');
    this.dialog.setAttribute('closedby', 'closerequest');
    this.overlayRoot.appendChild(this.dialog);

    this.dialog.addEventListener('close', () => {
      this.stopRemapCapture();
      this.stopLivePadMonitor();
      const rv = this.dialog.returnValue;
      this.dialog.returnValue = '';
      if (rv === 'deploy') {
        this.callbacks.onApplyAndPlay(this.selection, false);
      } else if (rv === 'restart') {
        this.callbacks.onApplyAndPlay(this.selection, true);
      } else {
        this.callbacks.onApplyAndPlay(this.selection, false);
      }
    });

    this.renderDialogBody();
  }

  private getPrimaryGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function')
      return null;
    return (
      Array.from(navigator.getGamepads()).find((g): g is Gamepad => Boolean(g?.connected)) ?? null
    );
  }

  private startLivePadMonitor(): void {
    this.stopLivePadMonitor();
    const tick = () => {
      if (!this.dialog.open) return;
      const el = this.dialog.querySelector<HTMLElement>('[data-gp-live]');
      if (el) {
        const pad = this.getPrimaryGamepad();
        if (!pad) {
          el.textContent =
            'No gamepad detected yet — press any button on your DualSense, Xbox, or Switch Pro controller to wake it up.';
        } else {
          const lx = (pad.axes[0] ?? 0).toFixed(2);
          const ly = (pad.axes[1] ?? 0).toFixed(2);
          const rx = (pad.axes[2] ?? 0).toFixed(2);
          const ry = (pad.axes[3] ?? 0).toFixed(2);
          const l2 = Math.round((pad.buttons[6]?.value ?? 0) * 100);
          const r2 = Math.round((pad.buttons[7]?.value ?? 0) * 100);
          el.textContent = `${pad.id.slice(0, 38)} · L(${lx},${ly}) · R-CAM(${rx},${ry}) · L2:${l2}% · R2:${r2}%`;
        }
      }
      this.monitorRaf = requestAnimationFrame(tick);
    };
    this.monitorRaf = requestAnimationFrame(tick);
  }

  private stopLivePadMonitor(): void {
    if (this.monitorRaf) {
      cancelAnimationFrame(this.monitorRaf);
      this.monitorRaf = 0;
    }
  }

  private startRemapCapture(action: GameAction): void {
    this.stopRemapCapture();
    this.capturingAction = action;
    this.callbacks.onCaptureStateChange(true);
    this.captureHeldButtons.clear();
    this.captureInitialAxes = [];
    const pad = this.getPrimaryGamepad();
    if (pad) {
      for (let i = 0; i < pad.buttons.length; i++) {
        if (pad.buttons[i]?.pressed || (pad.buttons[i]?.value ?? 0) > 0.35) {
          this.captureHeldButtons.add(i);
        }
      }
      this.captureInitialAxes = Array.from(pad.axes);
    }
    this.captureKeyCancel = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        this.stopRemapCapture();
        this.renderDialogBody();
      }
    };
    window.addEventListener('keydown', this.captureKeyCancel, true);
    this.renderDialogBody();

    const startMs = performance.now();
    const pollCapture = () => {
      if (!this.capturingAction) return;
      const gp = this.getPrimaryGamepad();
      if (gp) {
        for (const idx of Array.from(this.captureHeldButtons)) {
          const b = gp.buttons[idx];
          if (!b || (!b.pressed && (b.value ?? 0) < 0.2)) {
            this.captureHeldButtons.delete(idx);
          }
        }
        if (performance.now() - startMs > 120) {
          let bound: GamepadBinding | null = null;
          for (let i = 0; i < gp.buttons.length; i++) {
            if (this.captureHeldButtons.has(i)) continue;
            const b = gp.buttons[i];
            if (b && (b.pressed || (b.value ?? 0) > 0.55)) {
              bound = { kind: 'button', index: i };
              break;
            }
          }
          if (!bound) {
            for (let a = 0; a < gp.axes.length; a++) {
              const v = gp.axes[a] ?? 0;
              const baseV = this.captureInitialAxes[a] ?? 0;
              if (Math.abs(baseV) > 0.5 && Math.abs(v) > 0.4) continue;
              if (Math.abs(v) > 0.68) {
                bound = { kind: 'axis', index: a, dir: v > 0 ? 1 : -1 };
                break;
              }
            }
          }
          if (bound) {
            const next = cloneBindings(this.callbacks.getBindings());
            next.gamepad[this.capturingAction] = [bound];
            this.callbacks.onUpdateBindings(next);
            this.stopRemapCapture();
            this.renderDialogBody();
            return;
          }
        }
      }
      this.captureRaf = requestAnimationFrame(pollCapture);
    };
    this.captureRaf = requestAnimationFrame(pollCapture);
  }

  private stopRemapCapture(): void {
    const was = this.capturingAction !== null;
    this.capturingAction = null;
    if (this.captureRaf) {
      cancelAnimationFrame(this.captureRaf);
      this.captureRaf = 0;
    }
    if (this.captureKeyCancel) {
      window.removeEventListener('keydown', this.captureKeyCancel, true);
      this.captureKeyCancel = null;
    }
    if (was) {
      this.callbacks.onCaptureStateChange(false);
    }
  }

  private renderLoadoutTab(): string {
    const armor = ARMOR_CLASSES[this.selection.armorClass];
    const packInfo = PACK_LABELS[this.selection.pack];
    return `
      <div class="modal-grid">
        <section class="card">
          <h2>1. Armor Class</h2>
          <div class="btn-row">
            ${(['light', 'medium', 'heavy'] as ArmorClassId[])
              .map(
                (id) =>
                  `<button type="button" class="btn${this.selection.armorClass === id ? ' selected' : ''}" data-class="${id}">${ARMOR_CLASSES[id].name.toUpperCase()} (${ARMOR_CLASSES[id].callsign})</button>`,
              )
              .join('')}
          </div>
          <p class="pack-desc">HP: ${armor.maxHp} · Base Energy: ${armor.maxEnergy} · Soft Ski Cap: ${Math.round(armor.skiMaxSoftSpeed * MS_TO_KMH)} km/h</p>

          <h2 style="margin-top:14px">2. Thruster / Utility Pack</h2>
          <div class="btn-row">
            ${armor.allowedPacks
              .map(
                (pid) =>
                  `<button type="button" class="btn${this.selection.pack === pid ? ' selected' : ''}" data-pack="${pid}">${PACK_LABELS[pid].name}</button>`,
              )
              .join('')}
          </div>
          <p class="pack-desc">${escapeHtml(packInfo.desc)}</p>

          <h2 style="margin-top:14px">3. Weapon Slots</h2>
          <label class="field">
            Primary [1]
            <select data-wep-slot="0">
              ${armor.allowedWeapons
                .map(
                  (wid) =>
                    `<option value="${wid}"${this.selection.weapons[0] === wid ? ' selected' : ''}>${WEAPONS[wid].name}</option>`,
                )
                .join('')}
            </select>
          </label>
          <label class="field">
            Secondary [2]
            <select data-wep-slot="1">
              ${armor.allowedWeapons
                .map(
                  (wid) =>
                    `<option value="${wid}"${this.selection.weapons[1] === wid ? ' selected' : ''}>${WEAPONS[wid].name}</option>`,
                )
                .join('')}
            </select>
          </label>
        </section>

        <section class="card">
          <h2>Match Mode &amp; Skiing Bots</h2>
          <div class="btn-row" style="margin-bottom:10px">
            ${(['ctf', 'tdm', 'sandbox'] as GameModeId[])
              .map(
                (m) =>
                  `<button type="button" class="btn${this.selection.mode === m ? ' selected' : ''}" data-mode="${m}">${m === 'ctf' ? '5v5 CTF' : m === 'tdm' ? '5v5 TDM' : 'SOLO DRONES'}</button>`,
              )
              .join('')}
          </div>
          <label class="field">
            Bot Skill
            <select data-bot-diff>
              <option value="rookie"${this.selection.botDifficulty === 'rookie' ? ' selected' : ''}>Rookie</option>
              <option value="veteran"${this.selection.botDifficulty === 'veteran' ? ' selected' : ''}>Veteran</option>
              <option value="shazbot"${this.selection.botDifficulty === 'shazbot' ? ' selected' : ''}>Shazbot (Ace)</option>
            </select>
          </label>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn${this.selection.thirdPerson ? ' selected' : ''}" data-toggle-cam>
              ${this.selection.thirdPerson ? 'CAMERA: 3RD-PERSON' : 'CAMERA: 1ST-PERSON'}
            </button>
            <button type="button" class="btn${this.selection.muted ? ' selected' : ''}" data-toggle-mute>
              ${this.selection.muted ? 'AUDIO: MUTED' : 'AUDIO: ON'}
            </button>
          </div>

          <h2 style="margin-top:14px">Flight &amp; Twin-Stick Controls</h2>
          <div class="controls-grid">
            <div><strong>L-Stick / WASD</strong> Move &amp; Carve</div>
            <div><strong>R-Stick / Mouse</strong> Free 3D Aim</div>
            <div><strong>L1 / SPACE</strong> Hold to Ski</div>
            <div><strong>L2 / RMB</strong> Jetpack Up</div>
            <div><strong>R1 / SHIFT</strong> Downjet Pack</div>
            <div><strong>R2 / LMB</strong> Fire Weapon</div>
            <div><strong>○ / G</strong> Nitron / Frag</div>
            <div><strong>D→ / V-G-S</strong> Shazbot!</div>
          </div>
        </section>

        <section class="card">
          <h2>ATProto Identity &amp; SkyMatch</h2>
          ${
            this.atprotoHandle
              ? `<p class="pack-desc" style="margin-top:0;color:var(--emerald)">Signed in as <strong>@${escapeHtml(this.atprotoHandle)}</strong></p>
                 <div class="btn-row" style="margin-top:8px">
                   <button type="button" class="btn" data-at-signout>Sign Out</button>
                   <button type="button" class="btn" data-skymatch-scan>Scan Live Lobbies</button>
                 </div>`
              : `<label class="field">
                   Bluesky Handle (OAuth 2.1 + DPoP)
                   <input type="text" id="bp-at-handle" placeholder="you.bsky.social" autocomplete="username" />
                 </label>
                 <div class="btn-row">
                   <button type="button" class="btn" data-at-signin>Sign in with Bluesky</button>
                   <button type="button" class="btn" data-skymatch-scan>Scan Live Lobbies</button>
                 </div>`
          }
          <p class="pack-desc">${escapeHtml(this.skyMatchStatus)}</p>
          ${
            this.discoveredLobbies.length > 0
              ? `<div style="margin-top:8px;font-family:var(--font-mono);font-size:11px">
                  ${this.discoveredLobbies
                    .slice(0, 4)
                    .map(
                      (l) =>
                        `<div>• ${escapeHtml(l.record.hostHandle)} · ${escapeHtml(l.record.mode.toUpperCase())} (${l.record.playerCount}/${l.record.maxPlayers})</div>`,
                    )
                    .join('')}
                 </div>`
              : ''
          }
        </section>
      </div>
    `;
  }

  private renderControllerTab(): string {
    const b = this.callbacks.getBindings();
    const ds = this.callbacks.getDualSenseStatus();
    const pad = this.getPrimaryGamepad();
    const fam = resolvePromptFamily(b.buttonPromptStyle, pad?.id);

    const dsBadge = ds.connected
      ? `CONNECTED (${(ds.transport ?? 'usb').toUpperCase()} · ${ds.productName ?? 'DualSense'})`
      : ds.webHidSupported
        ? 'PAIR PS5 DUALSENSE (ADAPTIVE TRIGGERS + V2 HAPTICS + LEDS)'
        : 'WebHID DualSense requires Chrome/Edge/Brave HTTPS (Standard rumble active)';

    return `
      <div class="gp-live-bar" data-gp-live>Checking for connected gamepad...</div>
      ${
        this.capturingAction
          ? `<div class="gp-capture-banner">LISTENING FOR "${escapeHtml(GAME_ACTIONS.find((a) => a.id === this.capturingAction)?.label ?? this.capturingAction)}" — Press any controller button, trigger, or stick direction (ESC to cancel)...</div>`
          : ''
      }

      <div class="modal-grid">
        <section class="card">
          <h2>Twin-Stick Aim &amp; Presets</h2>
          <div class="btn-row" style="margin-bottom:10px">
            ${GAMEPAD_PRESETS.map(
              (pr) =>
                `<button type="button" class="btn" data-gp-preset="${pr.id}">${escapeHtml(pr.label)}</button>`,
            ).join('')}
            <button type="button" class="btn" data-gp-reset>RESET DEFAULTS</button>
          </div>
          <label class="slider-row">
            <span>Right-Stick Aim Sens (${b.lookSensitivity.toFixed(2)}×)</span>
            <input type="range" min="0.5" max="2.5" step="0.05" value="${b.lookSensitivity}" data-gp-slider="lookSensitivity" />
          </label>
          <label class="slider-row">
            <span>Stick Deadzone (${Math.round(b.gamepadDeadzone * 100)}%)</span>
            <input type="range" min="0.04" max="0.32" step="0.01" value="${b.gamepadDeadzone}" data-gp-slider="gamepadDeadzone" />
          </label>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn${b.invertY ? ' selected' : ''}" data-gp-toggle="invertY">
              INVERT LOOK Y: ${b.invertY ? 'ON' : 'OFF'}
            </button>
            <button type="button" class="btn${b.southpawSticks ? ' selected' : ''}" data-gp-toggle="southpawSticks">
              SOUTHPAW STICKS: ${b.southpawSticks ? 'ON' : 'OFF'}
            </button>
          </div>
          <label class="field" style="margin-top:10px">
            Button Glyph Style
            <select data-gp-glyphs>
              ${(['auto', 'playstation', 'xbox', 'nintendo', 'generic'] as ButtonPromptStyle[])
                .map(
                  (st) =>
                    `<option value="${st}"${b.buttonPromptStyle === st ? ' selected' : ''}>${st.toUpperCase()}</option>`,
                )
                .join('')}
            </select>
          </label>
        </section>

        <section class="card">
          <h2>PS5 DualSense &amp; Haptics Feel Lab</h2>
          <div class="btn-row" style="margin-bottom:10px">
            <button type="button" class="btn${ds.connected ? ' selected' : ' primary'}" data-ds-connect${ds.webHidSupported ? '' : ' disabled'}>
              ${escapeHtml(dsBadge)}
            </button>
          </div>
          ${ds.lastError ? `<p class="pack-desc" style="color:var(--crimson)">${escapeHtml(ds.lastError)}</p>` : ''}
          <div class="btn-row" style="margin-bottom:8px">
            <button type="button" class="btn${b.hapticsEnabled ? ' selected' : ''}" data-gp-toggle="hapticsEnabled">
              HAPTICS: ${b.hapticsEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <label class="slider-row">
            <span>Body Rumble (${Math.round(b.hapticsIntensity * 100)}%)</span>
            <input type="range" min="0" max="1" step="0.05" value="${b.hapticsIntensity}" data-gp-slider="hapticsIntensity" />
          </label>
          <label class="slider-row">
            <span>Adaptive Trigger Force (${Math.round(b.triggerResistanceIntensity * 100)}%)</span>
            <input type="range" min="0" max="1" step="0.05" value="${b.triggerResistanceIntensity}" data-gp-slider="triggerResistanceIntensity" />
          </label>
          <p class="pack-desc" style="margin-bottom:8px">Test tactile cues right on your controller:</p>
          <div class="btn-row">
            <button type="button" class="btn" data-demo-cue="spinfusor">Spinfusor Kick</button>
            <button type="button" class="btn" data-demo-cue="downjet">Downjet Plunge</button>
            <button type="button" class="btn" data-demo-cue="ski-carve">Ski Carve</button>
            <button type="button" class="btn" data-demo-cue="blueplate">Blue Plate!</button>
            <button type="button" class="btn" data-demo-cue="low-energy">Low Energy Jet</button>
          </div>
        </section>
      </div>

      <section class="card" style="margin-top:12px">
        <h2>Gamepad Action Remapping (Click or Press ✕/A to Rebind)</h2>
        <div class="remap-list">
          ${GAME_ACTIONS.map((act) => {
            const list = b.gamepad[act.id] ?? [];
            const formatted =
              list.length > 0
                ? list.map((gb) => formatGamepadBinding(gb, fam)).join(' / ')
                : 'UNBOUND';
            return `
              <div class="remap-row">
                <div class="remap-label">
                  <strong>${escapeHtml(act.label)}</strong>
                  <span>${escapeHtml(act.desc)}</span>
                </div>
                <div>
                  <span class="remap-val">${escapeHtml(formatted)}</span>
                  <button type="button" class="btn" data-rebind-gp="${act.id}">REBIND</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  private renderDialogBody(): void {
    this.dialog.innerHTML = `
      <div class="modal-shell">
        <div class="modal-header">
          <div>
            <h1 class="brand-title" id="bp-menu-title">BLUEPLATE</h1>
            <p class="brand-sub">High-Velocity Browser FPS-Z · Katabatic Spire · ATProto &amp; DualSense Ready</p>
          </div>
          <form method="dialog">
            <button class="btn primary" value="deploy" autofocus>DROP IN &amp; SKI</button>
          </form>
        </div>

        <div class="modal-tabs" role="tablist">
          <button type="button" class="btn${this.activeTab === 'loadout' ? ' selected' : ''}" data-menu-tab="loadout">LOADOUT &amp; MATCH</button>
          <button type="button" class="btn${this.activeTab === 'controller' ? ' selected' : ''}" data-menu-tab="controller">CONTROLLER &amp; DUALSENSE LAB</button>
        </div>

        ${this.activeTab === 'loadout' ? this.renderLoadoutTab() : this.renderControllerTab()}

        <div class="modal-footer">
          <span class="brand-sub">Controller ready: L-Stick Move · R-Stick Free 3D Camera (dual-zone turn boost) · L1/✕ Ski · L2 Jet · R1 Downjet · R2 Fire</span>
          <form method="dialog" class="btn-row">
            <button class="btn" value="restart">RESTART MATCH</button>
            <button class="btn primary" value="deploy">PLAY NOW</button>
          </form>
        </div>
      </div>
    `;

    this.bindDialogEvents();
  }

  private bindDialogEvents(): void {
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-menu-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stopRemapCapture();
        this.activeTab = btn.dataset.menuTab === 'controller' ? 'controller' : 'loadout';
        this.renderDialogBody();
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.class as ArmorClassId;
        const spec = ARMOR_CLASSES[id];
        this.selection.armorClass = id;
        this.selection.pack = spec.defaultPack;
        this.selection.weapons = [...spec.defaultWeapons];
        this.renderDialogBody();
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-pack]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selection.pack = btn.dataset.pack as PackId;
        this.renderDialogBody();
      });
    });

    this.dialog.querySelectorAll<HTMLSelectElement>('[data-wep-slot]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const slot = Number(sel.dataset.wepSlot) as 0 | 1;
        this.selection.weapons[slot] = sel.value as WeaponId;
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selection.mode = btn.dataset.mode as GameModeId;
        this.renderDialogBody();
      });
    });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-bot-diff]')
      ?.addEventListener('change', (e) => {
        this.selection.botDifficulty = (e.target as HTMLSelectElement).value as BotDifficulty;
      });

    this.dialog.querySelector('[data-toggle-cam]')?.addEventListener('click', () => {
      this.selection.thirdPerson = !this.selection.thirdPerson;
      this.renderDialogBody();
    });

    this.dialog.querySelector('[data-toggle-mute]')?.addEventListener('click', () => {
      this.selection.muted = !this.selection.muted;
      this.renderDialogBody();
    });

    this.dialog.querySelector('[data-at-signin]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-at-handle');
      const handle = inp?.value.trim() ?? '';
      if (!handle) {
        this.skyMatchStatus = 'Enter your Bluesky handle first (e.g. alice.bsky.social)';
        this.renderDialogBody();
        return;
      }
      this.skyMatchStatus = `Redirecting to ATProto OAuth for @${handle}...`;
      this.renderDialogBody();
      try {
        await this.callbacks.onAtprotoSignIn(handle);
      } catch (err) {
        this.skyMatchStatus = err instanceof Error ? err.message : 'ATProto sign-in failed';
        this.renderDialogBody();
      }
    });

    this.dialog.querySelector('[data-at-signout]')?.addEventListener('click', async () => {
      await this.callbacks.onAtprotoSignOut();
      this.atprotoHandle = null;
      this.skyMatchStatus = 'Signed out of ATProto session.';
      this.renderDialogBody();
    });

    this.dialog.querySelector('[data-skymatch-scan]')?.addEventListener('click', async () => {
      this.skyMatchStatus = 'Scanning Bluesky Relay for live BLUEPLATE SkyMatch lobbies...';
      this.renderDialogBody();
      try {
        const list = await this.callbacks.onRefreshSkyMatch();
        this.discoveredLobbies = list;
        this.skyMatchStatus =
          list.length > 0
            ? `Found ${list.length} live ATProto room(s)!`
            : 'No public ATProto rooms live right now — play with skiing bots or host in Phase 4!';
      } catch (err) {
        this.skyMatchStatus = err instanceof Error ? err.message : 'Relay scan failed';
      }
      this.renderDialogBody();
    });

    // Controller & DualSense Lab bindings
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-gp-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.dataset.gpPreset as GamepadPresetId;
        const next = applyGamepadPreset(this.callbacks.getBindings(), presetId);
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody();
      });
    });

    this.dialog.querySelector('[data-gp-reset]')?.addEventListener('click', () => {
      this.callbacks.onUpdateBindings(createDefaultBindings());
      this.renderDialogBody();
    });

    this.dialog.querySelectorAll<HTMLInputElement>('[data-gp-slider]').forEach((sl) => {
      sl.addEventListener('change', () => {
        const key = sl.dataset.gpSlider as
          | 'lookSensitivity'
          | 'gamepadDeadzone'
          | 'hapticsIntensity'
          | 'triggerResistanceIntensity';
        const next = cloneBindings(this.callbacks.getBindings());
        next[key] = Number(sl.value);
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody();
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-gp-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.gpToggle as 'invertY' | 'southpawSticks' | 'hapticsEnabled';
        const next = cloneBindings(this.callbacks.getBindings());
        next[key] = !next[key];
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody();
      });
    });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-gp-glyphs]')
      ?.addEventListener('change', (e) => {
        const next = cloneBindings(this.callbacks.getBindings());
        next.buttonPromptStyle = (e.target as HTMLSelectElement).value as ButtonPromptStyle;
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody();
      });

    this.dialog.querySelector('[data-ds-connect]')?.addEventListener('click', async () => {
      await this.callbacks.onConnectDualSense();
      this.renderDialogBody();
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-demo-cue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.callbacks.onPlayHapticDemo(btn.dataset.demoCue as DualSenseDemoCue);
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-rebind-gp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.startRemapCapture(btn.dataset.rebindGp as GameAction);
      });
    });
  }
}
