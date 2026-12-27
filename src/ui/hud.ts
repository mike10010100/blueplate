import type { DiscoveredLobby } from '@mike10010100/skymatch';
import { ARMOR_CLASSES, GRENADES, PACK_LABELS, WEAPONS } from '../content/loadouts';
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
  private selection: MenuSelection;
  private atprotoHandle: string | null = null;
  private discoveredLobbies: DiscoveredLobby[] = [];
  private skyMatchStatus = 'SkyMatch ATProto Server Browser ready (Tier 0 Zero-Server)';

  private killLines: KillLine[] = [];
  private vgsFeed: VgsChatEntry[] = [];
  private accoladeText = '';
  private accoladeSub = '';
  private accoladeUntil = 0;
  private hitFlashUntil = 0;
  private hitFlashDirect = false;

  // Cached HUD DOM nodes for 120 FPS zero-GC updates
  private elCrosshair!: HTMLElement;
  private elScoreDs!: HTMLElement;
  private elScoreBe!: HTMLElement;
  private elFlagDs!: HTMLElement;
  private elFlagBe!: HTMLElement;
  private elModeBadge!: HTMLElement;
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

  setAtprotoHandle(handle: string | null): void {
    this.atprotoHandle = handle;
    if (this.dialog.open) this.renderDialogBody();
  }

  isMenuOpen(): boolean {
    return this.dialog.open;
  }

  openMenu(): void {
    this.renderDialogBody();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  closeMenu(): void {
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

  update(world: GameWorld, vgs: VgsController, pointerLocked: boolean): void {
    const p = world.getHuman();
    const speedKmh = Math.round(len3(p.vel.x, p.vel.y, p.vel.z) * MS_TO_KMH);
    const now = performance.now();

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

    // Speedometer + flight state telemetry pills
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
    this.elGrenade.textContent = `[G] ${GRENADES[p.grenadeType].name} ×${p.grenadeAmmo}`;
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

    // Pointer lock hint when menu closed
    this.elClickLock.style.display = !this.dialog.open && !pointerLocked ? 'block' : 'none';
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

      <div class="hud-hints">
        <div><strong>SPACE</strong> Ski · <strong>RMB</strong> Jet · <strong>SHIFT/CTRL</strong> Downjet</div>
        <div><strong>LMB</strong> Fire · <strong>G</strong> Nitron · <strong>V</strong> VGS (VGS=Shazbot!) · <strong>X</strong> 3rd-Person · <strong>TAB/B</strong> Menu</div>
      </div>

      <div class="accolade-banner" id="bp-accolade">
        <div id="bp-accolade-main"></div>
        <div class="accolade-sub" id="bp-accolade-sub"></div>
      </div>

      <div class="killfeed" id="bp-killfeed"></div>
      <div class="vgs-menu" id="bp-vgs-menu" style="display:none"></div>
      <div class="vgs-feed" id="bp-vgs-feed"></div>
      <div class="click-to-lock" id="bp-click-lock" style="display:none">CLICK ARENA TO LOCK MOUSE · TAB FOR LOADOUT</div>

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
    // Native <dialog> modal following modern-web-guidance (no manual role="dialog" / aria-modal)
    this.dialog = document.createElement('dialog');
    this.dialog.id = 'blueplate-menu';
    this.dialog.setAttribute('aria-labelledby', 'bp-menu-title');
    this.dialog.setAttribute('closedby', 'closerequest');
    this.overlayRoot.appendChild(this.dialog);

    this.dialog.addEventListener('close', () => {
      const rv = this.dialog.returnValue;
      this.dialog.returnValue = '';
      if (rv === 'deploy') {
        this.callbacks.onApplyAndPlay(this.selection, false);
      } else if (rv === 'restart') {
        this.callbacks.onApplyAndPlay(this.selection, true);
      }
    });

    this.renderDialogBody();
  }

  private renderDialogBody(): void {
    const armor = ARMOR_CLASSES[this.selection.armorClass];
    const packInfo = PACK_LABELS[this.selection.pack];

    this.dialog.innerHTML = `
      <div class="modal-shell">
        <div class="modal-header">
          <div>
            <h1 class="brand-title" id="bp-menu-title">BLUEPLATE</h1>
            <p class="brand-sub">High-Velocity Browser FPS-Z · Katabatic Spire · Powered by ATProto &amp; SkyMatch</p>
          </div>
          <form method="dialog">
            <button class="btn primary" value="deploy" autofocus>DROP IN &amp; SKI</button>
          </form>
        </div>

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

            <h2 style="margin-top:14px">Flight &amp; VGS Controls</h2>
            <div class="controls-grid">
              <div><strong>SPACE</strong> Hold to Ski</div>
              <div><strong>RMB</strong> Jetpack Up</div>
              <div><strong>SHIFT/CTRL</strong> Downjet</div>
              <div><strong>LMB</strong> Fire Weapon</div>
              <div><strong>G</strong> Nitron / Frag</div>
              <div><strong>Q / E</strong> Thrust / Shield</div>
              <div><strong>V → G → S</strong> Shazbot!</div>
              <div><strong>F</strong> Pass / Throw Flag</div>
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
            <p class="pack-desc" id="bp-skymatch-status">${escapeHtml(this.skyMatchStatus)}</p>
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

        <div class="modal-footer">
          <span class="brand-sub">Tip: Ski downhill into the side bowls, hold SHIFT/CTRL to Downjet into the slope, then shoot a Spinfusor disc behind you to hit 280+ km/h!</span>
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

    const diffSel = this.dialog.querySelector<HTMLSelectElement>('[data-bot-diff]');
    diffSel?.addEventListener('change', () => {
      this.selection.botDifficulty = diffSel.value as BotDifficulty;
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
  }
}
