import type { DiscoveredLobby, LobbyVisibility } from '@mike10010100/skymatch';
import { ARMOR_CLASSES, GRENADES, PACK_LABELS, WEAPONS } from '../content/loadouts';
import { ALL_MAPS, getMapById } from '../content/maps';
import {
  applyGamepadPreset,
  applyKeyboardPreset,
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
import type { NetStatusView } from '../net/netSession';
import type { TacticalScreenMarker } from '../render/renderer';
import {
  createForgeTemplate,
  type ForgeBrushTool,
  type ForgeMapData,
  type ForgePresetId,
} from '../sim/customMap';
import { dist3, len3, MS_TO_KMH } from '../sim/detMath';
import { formatTimeMs, type TimeTrialPhase } from '../sim/timeTrial';
import type {
  ArmorClassId,
  BiomeKind,
  BotDifficulty,
  GameModeId,
  MapDefinition,
  MapId,
  PackId,
  SimEvent,
  WeaponId,
} from '../sim/types';
import { VEHICLE_SPECS } from '../sim/vehicles';
import type { GameWorld } from '../sim/world';
import type { CommunityCustomMap } from '../storage/atprotoMaps';
import type { LocalPbRecord, RouteLeaderboardEntry } from '../storage/atprotoRoutes';
import {
  type CommunityTribe,
  getTribeEmblemGlyph,
  normalizeTribeDraft,
  TRIBE_EMBLEMS,
  type TribeDraft,
  type TribeEmblemId,
} from '../storage/atprotoTribes';
import type { DailyRouteChallenge } from '../storage/drandDaily';
import { bindMapForgeCanvas } from './mapForge';
import type { VgsChatEntry, VgsController } from './vgs';

export interface MenuSelection {
  mapId: MapId;
  mode: GameModeId;
  botsPerTeam: number;
  botDifficulty: BotDifficulty;
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: [WeaponId, WeaponId];
  thirdPerson: boolean;
  muted: boolean;
  basePlayEnabled: boolean;
}

export interface TimeTrialHudSnapshot {
  active: boolean;
  phase: TimeTrialPhase;
  elapsedMs: number;
  grabSplitMs: number;
  parTimesMs: MapDefinition['parTimesMs'];
  pbTimeMs: number | null;
  ghostLabel: string | null;
  ghostDeltaMs: number | null;
  dailyLabel: string | null;
  finishedRun: LocalPbRecord | null;
  isNewPb: boolean;
  verifyStatus: 'idle' | 'verifying' | 'verified' | 'invalid';
  publishStatus: string | null;
  publishedUri: string | null;
  shareStatus: string | null;
}

export interface HudCallbacks {
  onApplyAndPlay: (sel: MenuSelection, restartMatch: boolean) => void;
  onAtprotoSignIn: (handle: string) => Promise<void>;
  onAtprotoSignOut: () => Promise<void>;
  onRefreshSkyMatch: (opts: {
    onlyFollowed: boolean;
    region: string;
  }) => Promise<DiscoveredLobby[]>;
  onHostAtprotoRoom: (opts: { visibility: LobbyVisibility; region: string }) => Promise<void>;
  onQuickPlay: (opts: { region: string }) => Promise<string>;
  onJoinAtprotoRoom: (lobbyUri: string) => Promise<void>;
  onJoinLobbyEntry: (lobby: DiscoveredLobby) => Promise<void>;
  onJoinDedicatedServer: (wsUrl: string) => Promise<void>;
  onCreateManualOffer: () => Promise<string>;
  onAcceptManualAnswer: (code: string) => Promise<void>;
  onJoinManualOffer: (code: string) => Promise<string>;
  onPostMatchToBluesky: () => Promise<void>;
  onLeaveMultiplayer: () => Promise<void>;
  onRematch: () => void;
  onNextMap: () => void;
  onEquipTribe: (draft: TribeDraft | null) => void;
  onPublishTribe: (draft: TribeDraft) => Promise<string>;
  onPostTribeScrim: (draft: TribeDraft, tribeUri: string | null) => Promise<void>;
  onScanCommunityTribes: () => Promise<CommunityTribe[]>;
  onRetryTimeTrial: () => void;
  onPublishRoute: () => Promise<void>;
  onShareRouteBluesky: () => Promise<void>;
  onRaceDailyRoute: () => void;
  onRefreshLeaderboard: (mapId: MapId) => Promise<RouteLeaderboardEntry[]>;
  onRaceLeaderboardGhost: (entry: RouteLeaderboardEntry) => Promise<void>;
  onTestForgeMap: (data: ForgeMapData) => void;
  onExportForgeMap: (data: ForgeMapData) => Promise<string>;
  onImportForgeMap: (bpmCode: string) => Promise<ForgeMapData>;
  onPublishForgeMap: (data: ForgeMapData) => Promise<string>;
  onScanCommunityMaps: () => Promise<CommunityCustomMap[]>;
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

interface FloatingDamagePopup {
  id: number;
  wx: number;
  wy: number;
  wz: number;
  amount: number;
  isDirect: boolean;
  isMidair: boolean;
  bornAt: number;
  jitterX: number;
  el: HTMLElement;
}

export type WorldPointProjector = (
  x: number,
  y: number,
  z: number,
) => { sx: number; sy: number; visible: boolean };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type MenuTab = 'play' | 'multiplayer' | 'forge' | 'controller' | 'atproto';

export class HudController {
  private readonly hudRoot: HTMLElement;
  private readonly overlayRoot: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private dialog!: HTMLDialogElement;
  private activeTab: MenuTab = 'play';
  private selection: MenuSelection;
  private atprotoHandle: string | null = null;
  private discoveredLobbies: DiscoveredLobby[] = [];
  private skyMatchStatus = 'SkyMatch ATProto Server Browser ready (Tier 0 Zero-Server)';
  private mpRegion = 'global';
  private mpVisibility: LobbyVisibility = 'public';
  private mpOnlyFollowed = false;
  private mpInviteFeedback: string | null = null;
  private netStatus: NetStatusView = {
    role: 'idle',
    isDedicated: false,
    dedicatedUrl: null,
    roomId: '',
    lobbyUri: null,
    inviteUrl: null,
    manualOfferCode: null,
    manualAnswerCode: null,
    signalingState: 'Idle',
    iceWarning: null,
    connectedPeerCount: 0,
    averageRttMs: 0,
    interpDelayMs: 40,
    hostAnomalyFlagged: false,
    hostAnomalyReason: null,
    peers: [],
  };
  private mpDedicatedUrlInput = 'ws://127.0.0.1:8787/ws';
  private dailyRoute: DailyRouteChallenge | null = null;
  private leaderboardEntries: RouteLeaderboardEntry[] = [];
  private leaderboardStatus = 'Press Refresh to scan SIM-verified ATProto runs + local PB';
  private lastTtFinishKey = '';

  // Phase 6 Sovereign ATProto Tribes / Clans state
  private activeTribe: TribeDraft | null = null;
  private tribeDraft: TribeDraft = normalizeTribeDraft({
    tag: 'DS',
    name: 'Diamond Sword Vanguard',
    motto: 'Shazbot! Fast routes & blue plates.',
    primaryHex: '#38e8ff',
    accentHex: '#ff365d',
    emblem: 'disc',
  });
  private publishedTribeUri: string | null = null;
  private tribeStatus =
    'Equip a [TAG] locally or publish your sovereign Tribe to your ATProto PDS!';
  private communityTribes: CommunityTribe[] = [];

  // Phase 5 Map Forge editor state
  private forgeData: ForgeMapData = createForgeTemplate('twin-bowls', 'alpine');
  private forgeTool: ForgeBrushTool = 'bowl';
  private forgeMirrorCtf = true;
  private forgeBrushRadius = 3.2;
  private forgeStatus = 'Paint hills & ski-bowls on the canvas, then click TEST SKI MAP!';
  private forgeExportCode = '';
  private communityMaps: CommunityCustomMap[] = [];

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

  // Tribes: Ascend Combat Hit Feedback state
  private hitFlashUntil = 0;
  private hitFlashKind: 'none' | 'splash' | 'direct' | 'kill' = 'none';
  private hitBurstDmg = 0;
  private hitBurstDirect = false;
  private hitBurstUntil = 0;
  private killConfirmText = '';
  private killConfirmSub = '';
  private killConfirmUntil = 0;
  private recentlyDamagedEntities = new Map<number, number>(); // entityId -> expiresAtMs
  private lockedTargetId: number | null = null; // Player ID (>0) or Drone ID (<0)
  private lockedTargetName = '';
  private lockedTargetClass = '';
  private lockedTargetHp = 0;
  private lockedTargetMaxHp = 100;
  private lockedTargetGhostPct = 100;
  private lockedTargetDist = 0;
  private lockedTargetUntil = 0;
  private lockedTargetDead = false;
  private dmgPopups: FloatingDamagePopup[] = [];
  private nextPopupId = 1;
  private incomingDmgUntil = 0;
  private incomingDmgBearingDeg = 0;
  private lastHintModeKey = '';

  // Cached HUD DOM nodes
  private elTacticalLayer!: HTMLElement;
  private elDmgLayer!: HTMLElement;
  private tacticalNodes = new Map<string, HTMLElement>();
  private elRadarCanvas!: HTMLCanvasElement;
  private radarCtx: CanvasRenderingContext2D | null = null;
  private elCrosshair!: HTMLElement;
  private elHitDmg!: HTMLElement;
  private elDmgArc!: HTMLElement;
  private elDmgVignette!: HTMLElement;
  private elZoomOverlay!: HTMLElement;
  private elZoomBadge!: HTMLElement;
  private elTargetCard!: HTMLElement;
  private elTargetName!: HTMLElement;
  private elTargetDist!: HTMLElement;
  private elTargetHpNum!: HTMLElement;
  private elTargetHpFill!: HTMLElement;
  private elTargetHpGhost!: HTMLElement;
  private elKillConfirm!: HTMLElement;
  private elKillConfirmMain!: HTMLElement;
  private elKillConfirmSub!: HTMLElement;
  private elReloadWrap!: HTMLElement;
  private elReloadFill!: HTMLElement;
  private elScoreDs!: HTMLElement;
  private elScoreBe!: HTMLElement;
  private elScoreLblDs!: HTMLElement;
  private elScoreLblBe!: HTMLElement;
  private elFlagDs!: HTMLElement;
  private elFlagBe!: HTMLElement;
  private elModeBadge!: HTMLElement;
  private elTtPanel!: HTMLElement;
  private elTtClock!: HTMLElement;
  private elTtDelta!: HTMLElement;
  private elTtSteps!: HTMLElement;
  private elTtFinish!: HTMLElement;
  private elNetPill!: HTMLElement;
  private elInteractPrompt!: HTMLElement;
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
  private elScoreboard!: HTMLElement;
  private elKillcamBanner!: HTMLElement;
  private elPodium!: HTMLElement;
  private lastScoreboardRenderMs = 0;
  private podiumOpen = false;
  private podiumDeadlineMs = 0;
  private podiumAutoRotated = false;
  private lastPodiumTickSec = -1;

  isPodiumOpen(): boolean {
    return this.podiumOpen;
  }

  resetPodium(): void {
    this.podiumOpen = false;
    this.podiumAutoRotated = false;
    this.podiumDeadlineMs = 0;
    this.lastPodiumTickSec = -1;
    if (this.elPodium) this.elPodium.className = 'podium-overlay';
  }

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

  setDailyRoute(daily: DailyRouteChallenge): void {
    this.dailyRoute = daily;
    if (this.dialog.open && this.activeTab === 'atproto' && !this.capturingAction) {
      this.renderDialogBody();
    }
  }

  setLeaderboardEntries(entries: RouteLeaderboardEntry[], status?: string): void {
    this.leaderboardEntries = entries;
    if (status) this.leaderboardStatus = status;
    if (this.dialog.open && this.activeTab === 'atproto' && !this.capturingAction) {
      this.renderDialogBody();
    }
  }

  syncSelection(sel: MenuSelection): void {
    this.selection = { ...sel, weapons: [...sel.weapons] };
    if (this.dialog.open && !this.capturingAction) this.renderDialogBody();
  }

  setForgeMapData(data: ForgeMapData): void {
    this.forgeData = {
      title: data.title,
      biome: data.biome,
      heights: new Float32Array(data.heights),
      structures: data.structures.map((s) => ({ ...s })),
    };
    if (this.dialog.open && this.activeTab === 'forge' && !this.capturingAction) {
      this.renderDialogBody();
    }
  }

  getForgeMapData(): ForgeMapData {
    return this.forgeData;
  }

  setNetStatus(status: NetStatusView): void {
    const prev = this.netStatus;
    const structuralChanged =
      prev.role !== status.role ||
      prev.isDedicated !== status.isDedicated ||
      prev.roomId !== status.roomId ||
      prev.signalingState !== status.signalingState ||
      prev.manualOfferCode !== status.manualOfferCode ||
      prev.manualAnswerCode !== status.manualAnswerCode ||
      prev.inviteUrl !== status.inviteUrl ||
      prev.iceWarning !== status.iceWarning ||
      prev.hostAnomalyFlagged !== status.hostAnomalyFlagged ||
      prev.connectedPeerCount !== status.connectedPeerCount;
    this.netStatus = status;
    this.updateNetPill();
    if (
      structuralChanged &&
      this.dialog.open &&
      this.activeTab === 'multiplayer' &&
      !this.capturingAction
    ) {
      this.renderDialogBody();
    }
  }

  setActiveTribe(tribe: TribeDraft | null): void {
    this.activeTribe = tribe;
    if (tribe) {
      this.tribeDraft = normalizeTribeDraft(tribe);
    }
    if (this.dialog.open && this.activeTab === 'atproto' && !this.capturingAction) {
      this.renderDialogBody();
    }
  }

  private updateNetPill(): void {
    if (!this.elNetPill) return;
    const st = this.netStatus;
    if (st.role === 'idle') {
      this.elNetPill.className = 'net-status-pill';
      return;
    }
    if (st.hostAnomalyFlagged) {
      this.elNetPill.className = 'net-status-pill show warn';
      this.elNetPill.textContent = '⚠ HOST PHYSICS ANOMALY';
      return;
    }
    const totalP = st.connectedPeerCount + 1;
    const rttStr = st.averageRttMs > 0 ? ` · ${st.averageRttMs}ms` : '';
    if (st.isDedicated) {
      this.elNetPill.className = 'net-status-pill show guest';
      this.elNetPill.textContent = `DEDICATED 16v16 · ${totalP}P${rttStr}`;
    } else if (st.role === 'host') {
      this.elNetPill.className = 'net-status-pill show';
      this.elNetPill.textContent = `HOST P2P · ${totalP}P${rttStr}`;
    } else {
      this.elNetPill.className = 'net-status-pill show guest';
      this.elNetPill.textContent = `LIVE P2P · ${st.interpDelayMs}ms BUF${rttStr}`;
    }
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
    this.renderDialogBody('btn-deploy');
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.dialog.querySelector<HTMLElement>('[data-focus-id="btn-deploy"]')?.focus({
      preventScroll: true,
    });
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

  ingestEvents(events: readonly SimEvent[], world: GameWorld, now = performance.now()): void {
    const human = world.getHuman();
    const humanId = human.id;

    for (const ev of events) {
      if (ev.type === 'hit' && ev.actorId === humanId && ev.targetId !== humanId) {
        const dmg = ev.value ?? 0;
        const isDirect = Boolean(ev.isDirect);
        const isMidair = Boolean(ev.isMidair);

        // Escalate X-hitmarker (don't downgrade an active kill flash!)
        if (now >= this.hitFlashUntil || this.hitFlashKind !== 'kill') {
          this.hitFlashKind = isDirect ? 'direct' : 'splash';
          this.hitFlashUntil = now + (isDirect ? 460 : 300);
        }

        // Accumulate rapid burst damage next to crosshair (e.g. Chaingun spray or splash+direct!)
        if (now < this.hitBurstUntil && this.lockedTargetId === (ev.targetId ?? null)) {
          this.hitBurstDmg += dmg;
          this.hitBurstDirect = this.hitBurstDirect || isDirect;
        } else {
          this.hitBurstDmg = dmg;
          this.hitBurstDirect = isDirect;
        }
        this.hitBurstUntil = now + 1150;

        // Floating world-space Tribes: Ascend damage popup!
        if (ev.pos && dmg > 0) {
          this.spawnDamagePopup(ev.pos.x, ev.pos.y + 2.2, ev.pos.z, dmg, isDirect, isMidair, now);
        }

        // Lock Tribes: Ascend Target Health Card onto the enemy / drone we just damaged!
        if (ev.targetId !== undefined) {
          const tid = ev.targetId;
          this.recentlyDamagedEntities.set(tid, now + 5000);
          const prevTargetId = this.lockedTargetId;
          const prevHpPct =
            this.lockedTargetMaxHp > 0 ? (this.lockedTargetHp / this.lockedTargetMaxHp) * 100 : 100;

          if (tid > 0) {
            const target = world.players.find((pl) => pl.id === tid);
            if (target) {
              const beforeHitPct = Math.min(
                100,
                ((target.hp + dmg) / Math.max(1, target.maxHp)) * 100,
              );
              this.lockedTargetId = target.id;
              this.lockedTargetName = target.handle;
              this.lockedTargetClass = ARMOR_CLASSES[target.armorClass].name.toUpperCase();
              this.lockedTargetHp = Math.ceil(target.hp);
              this.lockedTargetMaxHp = target.maxHp;
              this.lockedTargetGhostPct =
                prevTargetId === target.id ? Math.max(prevHpPct, beforeHitPct) : beforeHitPct;
              this.lockedTargetDead = !target.alive || target.hp <= 0;
              this.lockedTargetUntil = now + (this.lockedTargetDead ? 2000 : 4500);
            }
          } else if (tid < 0) {
            const dr = world.drones.find((d) => d.id === -tid);
            if (dr) {
              const beforeHitPct = Math.min(100, ((dr.hp + dmg) / Math.max(1, dr.maxHp)) * 100);
              this.lockedTargetId = -dr.id;
              this.lockedTargetName = 'PRACTICE DRONE';
              this.lockedTargetClass = 'TARGET';
              this.lockedTargetHp = Math.ceil(dr.hp);
              this.lockedTargetMaxHp = dr.maxHp;
              this.lockedTargetGhostPct =
                prevTargetId === -dr.id ? Math.max(prevHpPct, beforeHitPct) : beforeHitPct;
              this.lockedTargetDead = dr.hp <= 0;
              this.lockedTargetUntil = now + (this.lockedTargetDead ? 2000 : 4500);
            }
          }
        }
      } else if (ev.type === 'hit' && ev.targetId === humanId && ev.actorId !== humanId) {
        // Incoming enemy hit -> compute relative directional bearing arc around crosshair!
        const attacker = world.players.find((pl) => pl.id === ev.actorId);
        if (attacker) {
          const dx = attacker.pos.x - human.pos.x;
          const dz = attacker.pos.z - human.pos.z;
          const sinY = Math.sin(human.yaw);
          const cosY = Math.cos(human.yaw);
          const localFwd = dx * -sinY + dz * -cosY;
          const localRight = dx * cosY + dz * -sinY;
          this.incomingDmgBearingDeg = (Math.atan2(localRight, localFwd) * 180) / Math.PI;
        }
        this.incomingDmgUntil = now + 700;
      } else if (ev.type === 'accolade' && ev.actorId === humanId && ev.label) {
        this.accoladeText = ev.label;
        if (ev.label === 'HIGH-SPEED GRAB' || ev.label === 'E-GRAB' || ev.label === 'FLAG PASS') {
          this.accoladeSub = ev.value ? `FLAG PLAY · ${ev.value} KM/H` : 'CLUTCH FLAG PLAY';
        } else if (ev.label === 'ARTILLERY SHOT') {
          this.accoladeSub = ev.value ? `LONG-RANGE MORTAR · ${ev.value}M` : 'LONG-RANGE MORTAR';
        } else if (ev.label === 'GENERHATER') {
          this.accoladeSub = 'ENEMY GENERATOR DESTROYED · +250';
        } else if (ev.label === 'FLAG DEFENDER') {
          this.accoladeSub = 'CARRIER ELIMINATED · +200';
        } else if (
          ev.label === 'KILLING SPREE' ||
          ev.label === 'RAMPAGE' ||
          ev.label === 'UNSTOPPABLE'
        ) {
          this.accoladeSub = ev.value ? `${ev.value} ELIMINATIONS IN A ROW` : 'STREAK BONUS';
        } else {
          this.accoladeSub = ev.value
            ? `MIDAIR DIRECT · ${ev.value}M ALTITUDE`
            : 'MIDAIR DIRECT HIT';
        }
        this.accoladeUntil = now + 2400;
      } else if (ev.type === 'pickup' && ev.actorId === humanId) {
        this.accoladeText = 'AMMO & HEALTH NUGGET';
        this.accoladeSub = '+35% ARMOR · +1 GRENADE · MAG REFILLED';
        this.accoladeUntil = now + 1350;
      } else if (ev.type === 'flag_cap' && ev.label) {
        const actor = world.players.find((p) => p.id === ev.actorId);
        this.accoladeText = ev.label;
        this.accoladeSub = actor
          ? `${actor.handle} SCORED FOR ${ev.team === 0 ? 'DIAMOND SWORD' : 'BLOOD EAGLE'}`
          : '';
        this.accoladeUntil = now + 2400;
      } else if (
        (ev.type === 'base_destroyed' ||
          ev.type === 'base_repaired' ||
          ev.type === 'vehicle_destroyed') &&
        ev.label
      ) {
        this.accoladeText = ev.label;
        this.accoladeSub =
          ev.type === 'base_destroyed'
            ? 'BASE POWER GRID COMPROMISED'
            : ev.type === 'base_repaired'
              ? 'BASE SYSTEMS RESTORED'
              : 'VEHICLE ELIMINATED';
        this.accoladeUntil = now + 2600;
      } else if (ev.type === 'resupply' && ev.actorId === humanId) {
        this.accoladeText = 'INVENTORY RESUPPLIED';
        this.accoladeSub = 'ARMOR · ENERGY · NITRONS AT 100%';
        this.accoladeUntil = now + 1500;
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

        if (ev.actorId === humanId && ev.targetId !== humanId) {
          this.hitFlashKind = 'kill';
          this.hitFlashUntil = now + 520;
          this.killConfirmText = `ELIMINATED ${vName}`;
          this.killConfirmSub = `${wep}${ev.isMidair ? ' · ★ MIDAIR' : ''} · +100`;
          this.killConfirmUntil = now + 2400;
          if (this.lockedTargetId === ev.targetId) {
            this.lockedTargetHp = 0;
            this.lockedTargetDead = true;
            this.lockedTargetUntil = now + 2000;
          }
        }
      }
    }
  }

  private spawnDamagePopup(
    wx: number,
    wy: number,
    wz: number,
    amount: number,
    isDirect: boolean,
    isMidair: boolean,
    now: number,
  ): void {
    const el = document.createElement('div');
    el.className = isMidair
      ? 'dmg-popup midair'
      : isDirect
        ? 'dmg-popup direct'
        : 'dmg-popup splash';
    el.setAttribute('data-dmg-popup', String(amount));
    el.textContent = isMidair ? `${amount} ★` : isDirect ? `${amount}!` : `${amount}`;
    this.elDmgLayer.appendChild(el);
    this.dmgPopups.push({
      id: this.nextPopupId++,
      wx,
      wy,
      wz,
      amount,
      isDirect,
      isMidair,
      bornAt: now,
      jitterX: (Math.random() - 0.5) * 26,
      el,
    });
    while (this.dmgPopups.length > 18) {
      const old = this.dmgPopups.shift();
      old?.el.remove();
    }
  }

  update(
    world: GameWorld,
    vgs: VgsController,
    pointerLocked: boolean,
    usingGamepad: boolean,
    promptFamily: ResolvedPromptFamily,
    autoSkiActive = false,
    tacticalMarkers: readonly TacticalScreenMarker[] = [],
    projectWorld?: WorldPointProjector,
    tt?: TimeTrialHudSnapshot,
    ghostRadarPos?: { x: number; z: number } | null,
    frameNowMs?: number,
    zoomLevel: 1 | 2 | 4 = 1,
    scoreboardHeld = false,
  ): void {
    const p = world.getHuman();
    const speedKmh = Math.round(len3(p.vel.x, p.vel.y, p.vel.z) * MS_TO_KMH);
    const now = frameNowMs ?? performance.now();

    // Prune expired recently-damaged trackers
    for (const [id, exp] of this.recentlyDamagedEntities) {
      if (exp <= now) this.recentlyDamagedEntities.delete(id);
    }

    // Update crisp screen-space IFF markers, floating damage numbers, target HP card & radar
    this.updateTacticalMarkers(tacticalMarkers, now);
    this.updateFloatingDamagePopups(projectWorld, now);
    this.updateTargetHealthCard(world, tacticalMarkers, now);
    this.drawTacticalRadar(world, now, ghostRadarPos);

    // Crisp single-row core flight bar (dynamically adapts to PlayStation / Xbox / Switch / KB+Mouse)
    const bindings = this.callbacks.getBindings();
    const hintKey = `${usingGamepad ? 'gp' : 'kb'}:${bindings.rmbAction}:${promptFamily}:${JSON.stringify(bindings.gamepad.ski)}:${JSON.stringify(bindings.gamepad.toggleSki)}:${JSON.stringify(bindings.gamepad.jet)}:${JSON.stringify(bindings.gamepad.downjet)}:${JSON.stringify(bindings.gamepad.fire)}:${JSON.stringify(bindings.gamepad.grenade)}:${JSON.stringify(bindings.gamepad.menu)}`;
    if (hintKey !== this.lastHintModeKey) {
      this.lastHintModeKey = hintKey;
      if (usingGamepad) {
        const fmt = (act: GameAction) =>
          bindings.gamepad[act][0]
            ? formatGamepadBinding(bindings.gamepad[act][0], promptFamily)
            : '—';
        this.elHints.innerHTML = `
          <span class="hud-pill"><kbd>${escapeHtml(fmt('toggleSki'))}/${escapeHtml(fmt('ski'))}</kbd> SKI</span>
          <span class="hud-pill"><kbd>${escapeHtml(fmt('jet'))}</kbd> JET</span>
          <span class="hud-pill"><kbd>${escapeHtml(fmt('downjet'))}</kbd> DIVE</span>
          <span class="hud-pill"><kbd>${escapeHtml(fmt('fire'))}</kbd> FIRE</span>
          <span class="hud-pill"><kbd>${escapeHtml(fmt('grenade'))}</kbd> NITRON</span>
        `;
      } else if (bindings.rmbAction === 'ski') {
        this.elHints.innerHTML = `
          <span class="hud-pill"><kbd>SPACE</kbd> JET UP</span>
          <span class="hud-pill"><kbd>SHIFT</kbd> DIVE</span>
          <span class="hud-pill"><kbd>RMB/Z</kbd> SKI</span>
          <span class="hud-pill"><kbd>TAB</kbd> SCORES</span>
          <span class="hud-pill dim"><kbd>M</kbd> MENU</span>
        `;
      } else {
        this.elHints.innerHTML = `
          <span class="hud-pill"><kbd>SPACE</kbd> SKI</span>
          <span class="hud-pill"><kbd>RMB</kbd> JET</span>
          <span class="hud-pill"><kbd>SHIFT</kbd> DIVE</span>
          <span class="hud-pill"><kbd>TAB</kbd> SCORES</span>
          <span class="hud-pill dim"><kbd>M</kbd> MENU</span>
        `;
      }
    }

    // Authentic Tribes: Ascend 2x / 4x Optical Visor Zoom overlay
    if (zoomLevel > 1 && !this.dialog.open) {
      this.elZoomOverlay.className = zoomLevel === 4 ? 'zoom-overlay z4' : 'zoom-overlay z2';
      this.elZoomBadge.textContent = `${zoomLevel}.0× OPTICS`;
    } else {
      this.elZoomOverlay.className = 'zoom-overlay';
    }

    // Weapon-adaptive Tribes reticle + 4-tick X-hitmarker flash + burst damage number!
    const activeWepId = p.weapons[p.activeSlot];
    const activeSpec = WEAPONS[activeWepId];
    const wepReticleCls = activeWepId.includes('spinfusor')
      ? 'wep-fusor'
      : activeWepId === 'chaingun'
        ? 'wep-chain'
        : activeWepId === 'bxt_sniper'
          ? 'wep-rail'
          : 'wep-arc';
    const flashing = now < this.hitFlashUntil;
    this.elCrosshair.className = flashing
      ? `crosshair ${wepReticleCls} ${this.hitFlashKind}`
      : `crosshair ${wepReticleCls}`;

    if (now < this.hitBurstUntil && this.hitBurstDmg > 0) {
      this.elHitDmg.textContent = `+${this.hitBurstDmg}`;
      this.elHitDmg.className =
        this.hitFlashKind === 'kill'
          ? 'crosshair-hit-dmg show kill'
          : this.hitBurstDirect
            ? 'crosshair-hit-dmg show direct'
            : 'crosshair-hit-dmg show';
    } else {
      this.elHitDmg.className = 'crosshair-hit-dmg';
    }

    if (now < this.incomingDmgUntil) {
      const alpha = Math.max(0, Math.min(1, (this.incomingDmgUntil - now) / 700));
      this.elDmgArc.style.opacity = alpha.toFixed(2);
      this.elDmgArc.style.transform = `translate(-50%, -50%) rotate(${this.incomingDmgBearingDeg.toFixed(1)}deg)`;
      this.elDmgVignette.style.opacity = (alpha * 0.72).toFixed(2);
    } else {
      this.elDmgArc.style.opacity = '0';
      this.elDmgVignette.style.opacity = '0';
    }

    if (now < this.killConfirmUntil) {
      this.elKillConfirmMain.textContent = this.killConfirmText;
      this.elKillConfirmSub.textContent = this.killConfirmSub;
      this.elKillConfirm.className = 'kill-confirm-banner show';
    } else {
      this.elKillConfirm.className = 'kill-confirm-banner';
    }

    if (p.reloadTimer > 0 && activeSpec.reloadSec) {
      const pct = Math.max(0, Math.min(100, (1 - p.reloadTimer / activeSpec.reloadSec) * 100));
      this.elReloadWrap.style.opacity = '1';
      this.elReloadFill.style.width = `${pct}%`;
    } else if (p.fireCooldown > 0.02 && activeSpec.fireIntervalSec >= 0.45) {
      const pct = Math.max(
        0,
        Math.min(100, (1 - p.fireCooldown / activeSpec.fireIntervalSec) * 100),
      );
      this.elReloadWrap.style.opacity = '1';
      this.elReloadFill.style.width = `${pct}%`;
    } else {
      this.elReloadWrap.style.opacity = '0';
    }

    // Top scoreboard (adapts cleanly for CTF, TDM, Rabbit, Honor Arena, Time Trial & Solo Drones)
    const modeTag =
      world.config.mode === 'arena'
        ? 'HONOR ARENA'
        : world.config.mode === 'timetrial'
          ? 'TIME TRIAL'
          : world.config.mode === 'rabbit'
            ? `RABBIT · ${world.scoreLimit}`
            : world.config.mode.toUpperCase();
    this.elModeBadge.textContent = `${world.map.name.toUpperCase()} · ${modeTag}`;

    if (world.config.mode === 'ctf') {
      this.elFlagDs.style.display = '';
      this.elFlagBe.style.display = '';
      this.elScoreLblDs.textContent = 'DS';
      this.elScoreLblBe.textContent = 'BE';
      this.elScoreDs.textContent = String(world.teamScores[0]);
      this.elScoreBe.textContent = String(world.teamScores[1]);
      const f0 = world.flags[0];
      const f1 = world.flags[1];
      this.elFlagDs.textContent = f0.atHome ? 'HOME' : f0.carrierId ? 'TAKEN' : 'DROPPED';
      this.elFlagDs.className = f0.atHome ? 'flag-pill' : 'flag-pill taken';
      this.elFlagBe.textContent = f1.atHome ? 'HOME' : f1.carrierId ? 'TAKEN' : 'DROPPED';
      this.elFlagBe.className = f1.atHome ? 'flag-pill' : 'flag-pill taken';
    } else if (world.config.mode === 'rabbit') {
      this.elFlagDs.style.display = '';
      this.elFlagBe.style.display = '';
      this.elScoreLblDs.textContent = 'YOU';
      this.elScoreLblBe.textContent = 'TOP BOT';
      this.elScoreDs.textContent = String(world.teamScores[0]);
      this.elScoreBe.textContent = String(world.teamScores[1]);
      const humanIsRabbit = world.rabbitHolderId === p.id;
      const rabbitPlayer =
        world.rabbitHolderId !== null
          ? world.players.find((pl) => pl.id === world.rabbitHolderId)
          : undefined;
      this.elFlagDs.textContent = humanIsRabbit ? '★ YOU ARE RABBIT!' : 'HUNT RABBIT';
      this.elFlagDs.className = humanIsRabbit ? 'flag-pill taken' : 'flag-pill';
      this.elFlagBe.textContent = rabbitPlayer
        ? `RABBIT: ${rabbitPlayer.handle.slice(0, 14)}`
        : 'FLAG FREE';
      this.elFlagBe.className = rabbitPlayer ? 'flag-pill taken' : 'flag-pill';
    } else if (world.config.mode === 'timetrial' && tt) {
      // Keep top bar ultra-clean & single-line in Time Trial (details live in #bp-tt-panel right below!)
      this.elFlagDs.style.display = 'none';
      this.elFlagBe.style.display = 'none';
      this.elScoreLblDs.textContent = 'GOLD';
      this.elScoreLblBe.textContent = 'PB';
      this.elScoreDs.textContent = formatTimeMs(tt.parTimesMs.gold);
      this.elScoreBe.textContent = tt.pbTimeMs ? formatTimeMs(tt.pbTimeMs) : '—';
    } else if (world.config.mode === 'arena') {
      this.elFlagDs.style.display = '';
      this.elFlagBe.style.display = '';
      this.elScoreLblDs.textContent = 'DS';
      this.elScoreLblBe.textContent = 'BE';
      this.elScoreDs.textContent = String(world.teamScores[0]);
      this.elScoreBe.textContent = String(world.teamScores[1]);
      this.elFlagDs.textContent = 'MIDAIR +2';
      this.elFlagDs.className = 'flag-pill';
      this.elFlagBe.textContent = 'FUSOR ONLY';
      this.elFlagBe.className = 'flag-pill';
    } else {
      this.elFlagDs.style.display = '';
      this.elFlagBe.style.display = '';
      this.elScoreLblDs.textContent = 'DS';
      this.elScoreLblBe.textContent = 'BE';
      this.elScoreDs.textContent = String(world.teamScores[0]);
      this.elScoreBe.textContent = String(world.teamScores[1]);
      this.elFlagDs.textContent = `BP ${p.bluePlates}`;
      this.elFlagDs.className = 'flag-pill';
      this.elFlagBe.textContent = `MAX ${Math.round(p.topSpeedKmh)}`;
      this.elFlagBe.className = 'flag-pill';
    }

    // Time Trial Live Split Clock + Post-Finish Medal Card
    if (tt?.active && !this.dialog.open) {
      this.elTtPanel.className = 'tt-hud-panel show';
      this.elTtClock.textContent = formatTimeMs(tt.elapsedMs);
      if (tt.ghostDeltaMs !== null && tt.phase !== 'armed') {
        const sign = tt.ghostDeltaMs <= 0 ? '-' : '+';
        const sec = (Math.abs(tt.ghostDeltaMs) / 1000).toFixed(2);
        this.elTtDelta.textContent = `${sign}${sec}s`;
        this.elTtDelta.className = tt.ghostDeltaMs <= 0 ? 'tt-delta ahead' : 'tt-delta behind';
        this.elTtDelta.style.display = '';
      } else {
        this.elTtDelta.style.display = 'none';
      }
      const s1Cls =
        tt.phase === 'grabbed' || tt.phase === 'finished'
          ? 'tt-step-done'
          : tt.phase === 'running'
            ? 'tt-step-active'
            : '';
      const s2Cls =
        tt.phase === 'finished' ? 'tt-step-done' : tt.phase === 'grabbed' ? 'tt-step-active' : '';
      const grabStr = tt.grabSplitMs > 0 ? ` (${formatTimeMs(tt.grabSplitMs)})` : '';
      this.elTtSteps.innerHTML =
        tt.phase === 'armed'
          ? '<span class="tt-step-active">MOVE / SKI / JET TO START CLOCK</span><span>·</span><span>[R] RESET</span>'
          : `<span class="${s1Cls}">1. GRAB FLAG${grabStr}</span><span>→</span><span class="${s2Cls}">2. CAP HOME</span><span>·</span><span>[R] RETRY</span>`;

      if (tt.phase === 'finished' && tt.finishedRun) {
        const run = tt.finishedRun;
        const finishKey = `${run.timeMs}:${run.stateHash}:${tt.verifyStatus}:${tt.publishStatus ?? ''}:${tt.publishedUri ?? ''}:${tt.shareStatus ?? ''}:${this.atprotoHandle ?? ''}`;
        if (finishKey !== this.lastTtFinishKey) {
          this.lastTtFinishKey = finishKey;
          const vLabel =
            tt.verifyStatus === 'verified'
              ? 'SIM ✓ DETERMINISTIC 120 HZ REPLAY VERIFIED'
              : tt.verifyStatus === 'verifying'
                ? 'VERIFYING BP2 REPLAY IN WEB WORKER...'
                : tt.verifyStatus === 'invalid'
                  ? 'REPLAY VERIFICATION FAILED'
                  : 'PACKAGING PROOF...';
          const pubBtnLabel = tt.publishedUri
            ? 'PUBLISHED TO ATPROTO ✓'
            : this.atprotoHandle
              ? 'PUBLISH TO ATPROTO PDS'
              : 'SIGN IN (ATPROTO TAB) TO PUBLISH';
          this.elTtFinish.innerHTML = `
            <div class="tt-finish-head">
              <div>
                <div style="font-size:10px;color:var(--cyan);letter-spacing:0.12em">${escapeHtml(world.map.name.toUpperCase())}${tt.isNewPb ? ' · ★ NEW PERSONAL BEST!' : ''}</div>
                <div class="tt-finish-time">${formatTimeMs(run.timeMs)}</div>
              </div>
              <span class="tt-medal-pill tt-medal-${run.medal}">${run.medal.toUpperCase()}</span>
            </div>
            <div class="tt-finish-stats">
              <div class="tt-stat-box"><span class="tt-stat-lbl">GRAB SPLIT</span><span class="tt-stat-val">${formatTimeMs(run.grabSplitMs)}</span></div>
              <div class="tt-stat-box"><span class="tt-stat-lbl">TOP SPEED</span><span class="tt-stat-val">${run.topSpeedKmh} KM/H</span></div>
              <div class="tt-stat-box"><span class="tt-stat-lbl">GOLD PAR</span><span class="tt-stat-val">${formatTimeMs(tt.parTimesMs.gold)}</span></div>
            </div>
            <div class="tt-verify-line">${vLabel}</div>
            ${tt.publishStatus ? `<div style="font-size:11px;color:var(--cyan)">${escapeHtml(tt.publishStatus)}</div>` : ''}
            ${tt.shareStatus ? `<div style="font-size:11px;color:var(--emerald)">${escapeHtml(tt.shareStatus)}</div>` : ''}
            <div class="btn-row">
              <button type="button" class="btn primary" data-tt-retry>RETRY ROUTE [R]</button>
              <button type="button" class="btn" data-tt-publish${!this.atprotoHandle || tt.publishedUri ? ' disabled' : ''}>${pubBtnLabel}</button>
              ${tt.publishedUri ? '<button type="button" class="btn selected" data-tt-share>SHARE ON BLUESKY</button>' : ''}
            </div>
          `;
          this.elTtFinish.querySelector('[data-tt-retry]')?.addEventListener('click', () => {
            this.callbacks.onRetryTimeTrial();
          });
          this.elTtFinish.querySelector('[data-tt-publish]')?.addEventListener('click', () => {
            void this.callbacks.onPublishRoute();
          });
          this.elTtFinish.querySelector('[data-tt-share]')?.addEventListener('click', () => {
            void this.callbacks.onShareRouteBluesky();
          });
        }
        this.elTtFinish.className = 'tt-finish-card show';
      } else {
        this.elTtFinish.className = 'tt-finish-card';
        this.lastTtFinishKey = '';
      }
    } else {
      this.elTtPanel.className = 'tt-hud-panel';
      this.elTtFinish.className = 'tt-finish-card';
      this.lastTtFinishKey = '';
    }

    // Health & Energy meters + Vehicle HUD & Contextual Interact Prompt!
    const drivenVeh =
      p.vehicleId != null
        ? world.vehicles.find((vh) => vh.id === p.vehicleId && vh.alive)
        : undefined;

    if (drivenVeh) {
      const vSpec = VEHICLE_SPECS[drivenVeh.kind];
      const vHpPct = Math.max(0, Math.min(100, (drivenVeh.hp / drivenVeh.maxHp) * 100));
      const vEnPct = Math.max(0, Math.min(100, (drivenVeh.energy / drivenVeh.maxEnergy) * 100));
      this.elHpText.textContent = `${vSpec.name.toUpperCase()} ${Math.ceil(drivenVeh.hp)}/${drivenVeh.maxHp}`;
      this.elEnText.textContent = `BOOST ${Math.round(drivenVeh.energy)}/${drivenVeh.maxEnergy}`;
      this.elHpBar.style.width = `${vHpPct}%`;
      this.elHpBar.className = vHpPct < 30 ? 'bar-fill hp low' : 'bar-fill hp';
      this.elEnBar.style.width = `${vEnPct}%`;

      this.elInteractPrompt.className = 'interact-prompt show vehicle-active';
      this.elInteractPrompt.textContent = `PILOTING ${vSpec.name.toUpperCase()} · [SPACE] BOOST · [LMB] FIRE · [E] EJECT`;
    } else {
      const hpPct = Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100));
      const enPct = Math.max(0, Math.min(100, (p.energy / p.maxEnergy) * 100));
      const isRegenActive = p.alive && p.hp < p.maxHp - 0.5 && p.hpRegenTimer <= 0;
      const regenTxt =
        p.alive && p.hp < p.maxHp - 0.5 && p.hpRegenTimer > 0
          ? ` · REGEN ${Math.ceil(p.hpRegenTimer)}s`
          : isRegenActive
            ? ' · +REGEN'
            : '';
      this.elHpText.textContent = `${Math.ceil(p.hp)} / ${p.maxHp}${regenTxt}`;
      this.elEnText.textContent = `${Math.round(p.energy)} / ${p.maxEnergy}`;
      this.elHpBar.style.width = `${hpPct}%`;
      this.elHpBar.className = isRegenActive
        ? 'bar-fill hp regen'
        : hpPct < 30
          ? 'bar-fill hp low'
          : 'bar-fill hp';
      this.elEnBar.style.width = `${enPct}%`;

      let promptText = '';
      if (p.alive && !this.dialog.open) {
        let bestVehDist = 9.5;
        for (const v of world.vehicles) {
          if (!v.alive || v.driverId !== null) continue;
          const d = dist3(p.pos, v.pos);
          if (d < bestVehDist) {
            bestVehDist = d;
            promptText = `[E] MOUNT ${VEHICLE_SPECS[v.kind].name.toUpperCase()}`;
          }
        }
        if (!promptText) {
          for (const obj of world.baseObjects) {
            if (obj.team !== p.team || !obj.destructible || obj.hp >= obj.maxHp) continue;
            if (dist3(p.pos, obj.pos) <= 10.5) {
              const pct = Math.round((obj.hp / Math.max(1, obj.maxHp)) * 100);
              promptText = `HOLD [E] REPAIR ${obj.label} (${pct}%)`;
              break;
            }
          }
        }
      }
      if (promptText) {
        this.elInteractPrompt.className = 'interact-prompt show';
        this.elInteractPrompt.textContent = promptText;
      } else {
        this.elInteractPrompt.className = 'interact-prompt';
      }
    }

    // Speedometer + flight state pills
    this.elSpeedVal.textContent = String(speedKmh);
    this.elSpeedVal.className =
      speedKmh >= 240 ? 'speed-val blazing' : speedKmh >= 150 ? 'speed-val fast' : 'speed-val';
    this.elPillSki.textContent = drivenVeh
      ? VEHICLE_SPECS[drivenVeh.kind].name.toUpperCase()
      : autoSkiActive
        ? 'AUTO-SKI'
        : 'SKI';
    this.elPillSki.className = p.skiing || drivenVeh ? 'pill-tag on-ski' : 'pill-tag';
    this.elPillJet.className = p.jetting ? 'pill-tag on-jet' : 'pill-tag';
    this.elPillDownjet.className = p.downjetting ? 'pill-tag on-downjet' : 'pill-tag';
    this.elPillDownjet.style.display = p.pack === 'downjet' && !drivenVeh ? '' : 'none';
    this.elPillShield.className = p.shieldActive ? 'pill-tag on-shield' : 'pill-tag';
    this.elPillShield.style.display = p.pack === 'shield' && !drivenVeh ? '' : 'none';

    // Weapons & pack card
    if (drivenVeh) {
      const vSpec = VEHICLE_SPECS[drivenVeh.kind];
      this.elWep0.textContent = `[LMB] ${vSpec.weaponLabel}`;
      this.elWep0.className = 'weapon-item active';
      this.elWep1.textContent = '[E] EJECT TO SKIS';
      this.elWep1.className = 'weapon-item';
      this.elGrenade.textContent = world.teamPower[p.team]
        ? 'BASE POWER: ONLINE ✓'
        : '⚠ BASE GENERATOR DOWN';
      this.elPackLine.textContent = `VEHICLE: ${vSpec.name.toUpperCase()}`;
    } else {
      const w0 = WEAPONS[p.weapons[0]];
      const w1 = WEAPONS[p.weapons[1]];
      const swapHint = usingGamepad
        ? formatGamepadBinding(
            bindings.gamepad.swapWeapon[0] ?? { kind: 'button', index: 3 },
            promptFamily,
          )
        : '';
      const fmtMag = (slot: 0 | 1): string => {
        const sp = WEAPONS[p.weapons[slot]];
        if (sp.magSize === undefined) return '';
        if (p.activeSlot === slot && p.reloadTimer > 0) return ' · RELOAD';
        const cur = Math.min(sp.magSize, p.ammoInMag[slot]);
        return ` · ${cur}/${sp.magSize}`;
      };
      this.elWep0.textContent = usingGamepad
        ? `${p.activeSlot === 0 ? '▸ ' : ''}${w0.shortName}${fmtMag(0)}${p.activeSlot === 1 ? ` [${swapHint}]` : ''}`
        : `[1] ${w0.shortName}${fmtMag(0)}`;
      this.elWep0.className = p.activeSlot === 0 ? 'weapon-item active' : 'weapon-item';
      this.elWep1.textContent = usingGamepad
        ? `${p.activeSlot === 1 ? '▸ ' : ''}${w1.shortName}${fmtMag(1)}${p.activeSlot === 0 ? ` [${swapHint}]` : ''}`
        : `[2] ${w1.shortName}${fmtMag(1)}`;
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
      const genTag =
        world.baseObjects.length > 0 && !world.teamPower[p.team] ? ' · ⚠ GEN DOWN' : '';
      this.elPackLine.textContent = `PACK: ${PACK_LABELS[p.pack].name.toUpperCase()}${cdText}${genTag}`;
    }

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

    // Hide pointer-lock prompt completely when playing with a controller or viewing podium/scoreboard!
    this.elClickLock.style.display =
      !this.dialog.open && !pointerLocked && !usingGamepad && !this.podiumOpen ? 'block' : 'none';

    // Killer Follow-Cam banner when dead
    if (!p.alive && !this.dialog.open && !this.podiumOpen) {
      const killer =
        p.lastKilledBy != null && p.lastKilledBy !== p.id
          ? world.getPlayerById(p.lastKilledBy)
          : undefined;
      const wepLabel = p.lastKilledWeapon
        ? p.lastKilledWeapon.replace(/_/g, ' ').toUpperCase()
        : 'IMPACT';
      if (killer) {
        const kSpd = Math.round(len3(killer.vel.x, killer.vel.y, killer.vel.z) * MS_TO_KMH);
        this.elKillcamBanner.innerHTML = `
          <div class="kc-title">ELIMINATED BY <strong>${escapeHtml(killer.handle)}</strong></div>
          <div class="kc-meta">${escapeHtml(wepLabel)} · ${Math.ceil(Math.max(0, killer.hp))}/${killer.maxHp} HP · ${kSpd} KM/H · RESPAWN ${p.respawnTimer.toFixed(1)}S</div>
        `;
      } else {
        this.elKillcamBanner.innerHTML = `
          <div class="kc-title">ELIMINATED</div>
          <div class="kc-meta">${escapeHtml(wepLabel)} · RESPAWN ${p.respawnTimer.toFixed(1)}S</div>
        `;
      }
      this.elKillcamBanner.className = 'killcam-banner show';
    } else {
      this.elKillcamBanner.className = 'killcam-banner';
    }

    // Live Hold-Tab Scoreboard (throttled ~6 Hz when visible)
    if (scoreboardHeld && !this.dialog.open && !this.podiumOpen) {
      this.elScoreboard.className = 'scoreboard-overlay show';
      if (now - this.lastScoreboardRenderMs >= 160) {
        this.lastScoreboardRenderMs = now;
        this.elScoreboard.innerHTML = this.buildScoreboardHtml(world);
      }
    } else {
      this.elScoreboard.className = 'scoreboard-overlay';
    }

    // End-of-Match Podium & Awards Screen
    if (
      world.matchWinner !== null &&
      world.config.mode !== 'timetrial' &&
      world.config.mode !== 'sandbox'
    ) {
      if (!this.podiumOpen) {
        this.podiumOpen = true;
        this.podiumAutoRotated = false;
        this.podiumDeadlineMs = now + 10_000;
        this.lastPodiumTickSec = 10;
        this.renderPodium(world, 10);
        this.elPodium.className = 'podium-overlay show';
      } else {
        const remSec = Math.max(0, Math.ceil((this.podiumDeadlineMs - now) / 1000));
        if (remSec !== this.lastPodiumTickSec) {
          this.lastPodiumTickSec = remSec;
          const elCd = this.elPodium.querySelector('[data-podium-countdown]');
          if (elCd) elCd.textContent = `NEXT MAP IN ${remSec}S`;
        }
        if (now >= this.podiumDeadlineMs && !this.podiumAutoRotated) {
          this.podiumAutoRotated = true;
          this.callbacks.onNextMap();
        }
      }
    } else if (this.podiumOpen) {
      this.resetPodium();
    }
  }

  private buildScoreboardHtml(world: GameWorld): string {
    const humanId = world.getHuman().id;
    const renderRow = (pl: GameWorld['players'][number]) => {
      const cls = ARMOR_CLASSES[pl.armorClass].callsign;
      const isMe = pl.id === humanId;
      const flag = pl.carryingFlagTeam !== null ? ' ⚑' : '';
      return `
        <tr class="${isMe ? 'sb-me' : ''}">
          <td class="sb-handle">${escapeHtml(pl.handle)}${isMe ? ' <span class="sb-you">YOU</span>' : ''}${flag}</td>
          <td>${cls}</td>
          <td>${pl.kills}/${pl.deaths}</td>
          <td>${pl.flagCaps}</td>
          <td>${pl.bluePlates}</td>
          <td>${Math.round(pl.topSpeedKmh)}</td>
          <td><strong>${Math.floor(pl.score)}</strong></td>
          <td class="sb-type">${pl.isBot ? 'BOT' : 'LIVE'}</td>
        </tr>
      `;
    };
    const sortFn = (a: GameWorld['players'][number], b: GameWorld['players'][number]) =>
      b.score - a.score || b.kills - a.kills;
    const head =
      '<thead><tr><th>PILOT</th><th>CLASS</th><th>K/D</th><th>CAPS</th><th>BP</th><th>KM/H</th><th>SCORE</th><th>TYPE</th></tr></thead>';

    if (world.config.mode === 'rabbit') {
      const ranked = [...world.players].sort(sortFn);
      return `
        <div class="sb-panel">
          <div class="sb-header"><span>${escapeHtml(world.map.name.toUpperCase())} · RABBIT FFA</span><span>TARGET ${world.scoreLimit}</span></div>
          <table class="sb-table">${head}<tbody>${ranked.map(renderRow).join('')}</tbody></table>
        </div>
      `;
    }
    const ds = world.players.filter((x) => x.team === 0).sort(sortFn);
    const be = world.players.filter((x) => x.team === 1).sort(sortFn);
    return `
      <div class="sb-panel sb-two-col">
        <div class="sb-header"><span>${escapeHtml(world.map.name.toUpperCase())} · ${world.config.mode.toUpperCase()}</span><span>FIRST TO ${world.scoreLimit}</span></div>
        <div class="sb-teams">
          <div>
            <div class="sb-team-hdr ds">DIAMOND SWORD <strong>${world.teamScores[0]}</strong></div>
            <table class="sb-table">${head}<tbody>${ds.map(renderRow).join('')}</tbody></table>
          </div>
          <div>
            <div class="sb-team-hdr be">BLOOD EAGLE <strong>${world.teamScores[1]}</strong></div>
            <table class="sb-table">${head}<tbody>${be.map(renderRow).join('')}</tbody></table>
          </div>
        </div>
      </div>
    `;
  }

  private renderPodium(world: GameWorld, remSec: number): void {
    const h = world.getHuman();
    const won =
      world.config.mode === 'rabbit'
        ? world.rabbitWinnerHandle === h.handle
        : world.matchWinner === h.team;
    const sorted = (
      fn: (a: GameWorld['players'][number], b: GameWorld['players'][number]) => number,
    ) => [...world.players].sort(fn)[0];
    const mvp = sorted((a, b) => b.score - a.score);
    const topCap = sorted((a, b) => b.flagCaps - a.flagCaps || b.score - a.score);
    const topBp = sorted((a, b) => b.bluePlates - a.bluePlates || b.kills - a.kills);
    const topSpd = sorted((a, b) => b.topSpeedKmh - a.topSpeedKmh);
    const headline =
      world.config.mode === 'rabbit'
        ? `${escapeHtml((world.rabbitWinnerHandle ?? mvp.handle).toUpperCase())} WINS`
        : won
          ? 'VICTORY'
          : 'DEFEAT';

    this.elPodium.innerHTML = `
      <div class="podium-card">
        <div class="podium-kicker">${escapeHtml(world.map.name.toUpperCase())} · ${world.config.mode.toUpperCase()}</div>
        <h2 class="podium-title ${won ? 'win' : 'loss'}">${headline}</h2>
        <div class="podium-score">
          <span class="ds">DS ${world.teamScores[0]}</span>
          <span class="sep">—</span>
          <span class="be">BE ${world.teamScores[1]}</span>
        </div>
        <div class="podium-awards">
          <div class="award-box"><div class="award-lbl">★ MVP</div><div class="award-name">${escapeHtml(mvp.handle)}</div><div class="award-val">${Math.floor(mvp.score)} PTS</div></div>
          <div class="award-box"><div class="award-lbl">⚑ TOP CAPPER</div><div class="award-name">${escapeHtml(topCap.handle)}</div><div class="award-val">${topCap.flagCaps} CAPS</div></div>
          <div class="award-box"><div class="award-lbl">◎ BLUE PLATE ACE</div><div class="award-name">${escapeHtml(topBp.handle)}</div><div class="award-val">${topBp.bluePlates} BP</div></div>
          <div class="award-box"><div class="award-lbl">⚡ SPEED DEMON</div><div class="award-name">${escapeHtml(topSpd.handle)}</div><div class="award-val">${Math.round(topSpd.topSpeedKmh)} KM/H</div></div>
        </div>
        <div class="podium-countdown" data-podium-countdown>NEXT MAP IN ${remSec}S</div>
        <div class="btn-row" style="justify-content:center">
          <button type="button" class="btn primary" data-podium-rematch>REMATCH</button>
          <button type="button" class="btn" data-podium-next>NEXT MAP</button>
          <button type="button" class="btn selected" data-podium-share>SHARE RECAP TO BLUESKY</button>
        </div>
      </div>
    `;
    this.elPodium.querySelector('[data-podium-rematch]')?.addEventListener('click', () => {
      this.resetPodium();
      this.callbacks.onRematch();
    });
    this.elPodium.querySelector('[data-podium-next]')?.addEventListener('click', () => {
      this.resetPodium();
      this.callbacks.onNextMap();
    });
    this.elPodium.querySelector('[data-podium-share]')?.addEventListener('click', () => {
      void this.callbacks.onPostMatchToBluesky();
    });
  }

  private updateFloatingDamagePopups(
    projectWorld: WorldPointProjector | undefined,
    now: number,
  ): void {
    const durationMs = 1350;
    for (let i = this.dmgPopups.length - 1; i >= 0; i--) {
      const pop = this.dmgPopups[i];
      const age = now - pop.bornAt;
      if (age >= durationMs) {
        pop.el.remove();
        this.dmgPopups.splice(i, 1);
        continue;
      }
      const t = age / durationMs;
      if (!projectWorld) {
        pop.el.style.opacity = '0';
        continue;
      }
      const pt = projectWorld(pop.wx, pop.wy + t * 2.4, pop.wz);
      if (!pt.visible) {
        pop.el.style.opacity = '0';
        continue;
      }
      const scale = age < 110 ? 1.32 - (age / 110) * 0.32 : 1.0;
      const opacity = t < 0.65 ? 1 : 1 - (t - 0.65) / 0.35;
      pop.el.style.left = `calc(${(pt.sx * 100).toFixed(2)}% + ${pop.jitterX.toFixed(0)}px)`;
      pop.el.style.top = `calc(${(pt.sy * 100).toFixed(2)}% - ${(t * 42).toFixed(0)}px)`;
      pop.el.style.transform = `translate(-50%, -100%) scale(${scale.toFixed(2)})`;
      pop.el.style.opacity = opacity.toFixed(2);
    }
  }

  private updateTargetHealthCard(
    world: GameWorld,
    markers: readonly TacticalScreenMarker[],
    now: number,
  ): void {
    const human = world.getHuman();
    // 1. If we recently hit a target, keep updating its live HP & distance
    let active = this.lockedTargetId !== null && now < this.lockedTargetUntil;
    if (active && this.lockedTargetId !== null) {
      if (this.lockedTargetId > 0) {
        const pl = world.players.find((x) => x.id === this.lockedTargetId);
        if (pl) {
          this.lockedTargetHp = Math.ceil(Math.max(0, pl.hp));
          this.lockedTargetMaxHp = pl.maxHp;
          this.lockedTargetDead = !pl.alive || pl.hp <= 0;
          this.lockedTargetDist = Math.round(
            len3(pl.pos.x - human.pos.x, pl.pos.y - human.pos.y, pl.pos.z - human.pos.z),
          );
        }
      } else {
        const dr = world.drones.find((d) => d.id === -(this.lockedTargetId as number));
        if (dr) {
          this.lockedTargetHp = Math.ceil(Math.max(0, dr.hp));
          this.lockedTargetMaxHp = dr.maxHp;
          this.lockedTargetDead = dr.hp <= 0;
          this.lockedTargetDist = Math.round(
            len3(dr.pos.x - human.pos.x, dr.pos.y - human.pos.y, dr.pos.z - human.pos.z),
          );
        }
      }
    }

    // 2. Otherwise lock softly onto any alive enemy/drone right near your crosshair!
    if (!active) {
      let best: TacticalScreenMarker | null = null;
      let bestDist = 0.14;
      for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        if ((m.kind !== 'enemy' && m.kind !== 'drone') || m.offscreen || m.distM > 260) continue;
        const d = Math.hypot(m.sx - 0.5, m.sy - 0.5);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
      if (best && best.entityId !== undefined) {
        const pl =
          best.entityId > 0 ? world.players.find((x) => x.id === best.entityId) : undefined;
        this.lockedTargetId = best.entityId;
        this.lockedTargetName = best.label;
        this.lockedTargetClass = pl ? ARMOR_CLASSES[pl.armorClass].name.toUpperCase() : 'TARGET';
        this.lockedTargetHp = best.hp;
        this.lockedTargetMaxHp = best.maxHp;
        this.lockedTargetGhostPct = best.hpRatio * 100;
        this.lockedTargetDist = best.distM;
        this.lockedTargetDead = false;
        active = true;
      }
    }

    if (!active) {
      this.elTargetCard.className = 'target-hp-card';
      return;
    }

    const hpPct = Math.max(
      0,
      Math.min(100, (this.lockedTargetHp / Math.max(1, this.lockedTargetMaxHp)) * 100),
    );
    // Smoothly drain the white ghost bar down to actual HP so chunks of damage visually pop!
    if (this.lockedTargetGhostPct > hpPct) {
      this.lockedTargetGhostPct = Math.max(hpPct, this.lockedTargetGhostPct - 1.35);
    } else {
      this.lockedTargetGhostPct = hpPct;
    }

    this.elTargetCard.className = this.lockedTargetDead
      ? 'target-hp-card show dead'
      : 'target-hp-card show';
    this.elTargetName.textContent = `${this.lockedTargetName} · ${this.lockedTargetClass}`;
    this.elTargetDist.textContent = this.lockedTargetDead
      ? 'ELIMINATED'
      : `${this.lockedTargetDist}M`;
    this.elTargetHpNum.textContent = `${this.lockedTargetHp} / ${this.lockedTargetMaxHp} HP`;
    this.elTargetHpFill.style.width = `${hpPct.toFixed(1)}%`;
    this.elTargetHpFill.className =
      hpPct <= 30 ? 'target-hp-fill low' : hpPct <= 60 ? 'target-hp-fill mid' : 'target-hp-fill';
    this.elTargetHpGhost.style.width = `${this.lockedTargetGhostPct.toFixed(1)}%`;
  }

  private updateTacticalMarkers(markers: readonly TacticalScreenMarker[], now: number): void {
    const seen = new Set<string>();

    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      seen.add(m.id);
      let el = this.tacticalNodes.get(m.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `iff-marker iff-${m.kind}`;
        if (m.kind === 'enemy') el.setAttribute('data-iff-enemy', '1');
        this.elTacticalLayer.appendChild(el);
        this.tacticalNodes.set(m.id, el);
      }

      el.style.left = `${(m.sx * 100).toFixed(2)}%`;
      el.style.top = `${(m.sy * 100).toFixed(2)}%`;
      el.className = `iff-marker iff-${m.kind}${m.offscreen ? ' offscreen' : ''}${m.carryingFlag ? ' carrier' : ''}`;

      if (m.kind === 'ally') {
        const showName = !m.offscreen && m.distM < 65;
        el.innerHTML = `<div class="iff-ally-dot"></div>${showName ? `<div class="iff-dist">${m.distM}m</div>` : ''}`;
      } else if (m.kind === 'ghost') {
        el.innerHTML = `<div class="iff-ghost-tag">${escapeHtml(m.label)} · ${m.distM}m</div>`;
      } else if (m.kind === 'base') {
        el.innerHTML = `<div class="iff-base-tag">${escapeHtml(m.label)} · ${m.distM}m</div>`;
      } else if (m.kind === 'vehicle') {
        el.innerHTML = `<div class="iff-veh-tag">${escapeHtml(m.label)} · ${m.distM}m</div>`;
      } else if (m.kind === 'flag-ds' || m.kind === 'flag-be' || m.kind === 'flag-rabbit') {
        const arrow = m.offscreen
          ? `<div class="iff-edge-arrow" style="transform:rotate(${((m.edgeAngleRad * 180) / Math.PI + 90).toFixed(1)}deg)">▲</div>`
          : '';
        el.innerHTML = `${arrow}<div class="iff-flag-tag">${escapeHtml(m.label)} · ${m.distM}m</div>`;
      } else {
        // Enemy or Practice Drone — progressive LOD; skip redundant name banner if already in top Target-Lock card!
        const hpW = Math.round(m.hpRatio * 100);
        const hpCls = hpW <= 30 ? ' low' : hpW <= 60 ? ' mid' : '';
        const recentlyHit =
          m.entityId !== undefined && (this.recentlyDamagedEntities.get(m.entityId) ?? 0) > now;
        const shownInTopCard =
          m.entityId !== undefined &&
          this.lockedTargetId === m.entityId &&
          this.elTargetCard.classList.contains('show');
        if (m.offscreen) {
          const deg = ((m.edgeAngleRad * 180) / Math.PI + 90).toFixed(1);
          el.innerHTML = `
            <div class="iff-edge-arrow enemy" style="transform:rotate(${deg}deg)">▲</div>
            <div class="iff-dist enemy">${m.carryingFlag ? 'FLAG ' : ''}${m.distM}m</div>
          `;
        } else if (m.distM > 260 && !m.carryingFlag && !recentlyHit) {
          el.innerHTML = '<div class="iff-diamond far"></div>';
        } else if (shownInTopCard || (m.distM > 140 && !m.carryingFlag && !recentlyHit)) {
          el.innerHTML = `
            ${m.carryingFlag ? '<div class="iff-carrier-badge">FLAG CARRIER</div>' : ''}
            <div class="iff-dist enemy">${m.distM}m</div>
            <div class="iff-hp-track"><div class="iff-hp-fill${hpCls}" style="width:${hpW}%"></div></div>
            <div class="iff-diamond"></div>
          `;
        } else {
          el.innerHTML = `
            ${m.carryingFlag ? '<div class="iff-carrier-badge">FLAG CARRIER</div>' : ''}
            <div class="iff-name">${escapeHtml(m.label)} <span>${m.hp}HP · ${m.distM}m</span></div>
            <div class="iff-hp-track"><div class="iff-hp-fill${hpCls}" style="width:${hpW}%"></div></div>
            <div class="iff-diamond"></div>
          `;
        }
      }
    }

    for (const [id, el] of this.tacticalNodes) {
      if (!seen.has(id)) {
        el.remove();
        this.tacticalNodes.delete(id);
      }
    }
  }

  private drawTacticalRadar(
    world: GameWorld,
    nowMs: number,
    ghostRadarPos?: { x: number; z: number } | null,
  ): void {
    const ctx = this.radarCtx;
    if (!ctx) return;
    const size = this.elRadarCanvas.width;
    const cx = size * 0.5;
    const cy = size * 0.5;
    const rad = cx - 4;
    const h = world.getHuman();
    const sensorUp = world.baseObjects.some(
      (o) => o.team === h.team && o.kind === 'sensor' && o.powered,
    );
    const rangeM = sensorUp ? 420 : 280; // Powered Base Radar Sensor boosts tactical radar range to 420m!

    ctx.clearRect(0, 0, size, size);

    // Translucent circular glass backdrop
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 15, 28, 0.72)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(77, 240, 255, 0.36)';
    ctx.stroke();
    ctx.clip();

    // Subtle range rings & crosshair axes
    ctx.strokeStyle = 'rgba(77, 240, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.48, 0, Math.PI * 2);
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.stroke();

    // Player forward FOV wedge ("UP = where you are looking!")
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad, -Math.PI * 0.5 - 0.58, -Math.PI * 0.5 + 0.58);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 232, 255, 0.1)';
    ctx.fill();

    // Forward direction in XZ from yaw: fwd = (-sin(yaw), -cos(yaw)), right = (cos(yaw), -sin(yaw))
    const sinY = Math.sin(h.yaw);
    const cosY = Math.cos(h.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const toRadar = (wx: number, wz: number): { x: number; y: number } => {
      const dx = wx - h.pos.x;
      const dz = wz - h.pos.z;
      const localRight = dx * rightX + dz * rightZ;
      const localFwd = dx * fwdX + dz * fwdZ;
      const d = Math.hypot(localRight, localFwd);
      const clamped = Math.min(d, rangeM);
      const scale = d > 0.001 ? ((clamped / rangeM) * (rad - 6)) / d : 0;
      return {
        x: cx + localRight * scale,
        y: cy - localFwd * scale,
      };
    };

    // CTF / Time Trial / Golden Rabbit Flags + Holographic Ghost
    if (world.config.mode === 'ctf' || world.config.mode === 'timetrial') {
      for (let t = 0; t < 2; t++) {
        const f = world.flags[t as 0 | 1];
        const pt = toRadar(f.pos.x, f.pos.z);
        ctx.fillStyle = t === 0 ? '#38e8ff' : '#ff365d';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.fillRect(pt.x - 3.5, pt.y - 3.5, 7, 7);
        ctx.strokeRect(pt.x - 3.5, pt.y - 3.5, 7, 7);
      }
    } else if (world.config.mode === 'rabbit') {
      const rf = world.flags[1];
      const pt = toRadar(rf.pos.x, rf.pos.z);
      ctx.fillStyle = '#ffcf33';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.fillRect(pt.x - 4.5, pt.y - 4.5, 9, 9);
      ctx.strokeRect(pt.x - 4.5, pt.y - 4.5, 9, 9);
    }

    if (ghostRadarPos) {
      const gpt = toRadar(ghostRadarPos.x, ghostRadarPos.z);
      ctx.beginPath();
      ctx.arc(gpt.x, gpt.y, 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#4df8ff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // Parked / Active Vehicles on radar
    for (let i = 0; i < world.vehicles.length; i++) {
      const v = world.vehicles[i];
      if (!v.alive || v.driverId === h.id) continue;
      const vpt = toRadar(v.pos.x, v.pos.z);
      ctx.fillStyle = v.team === h.team ? '#52ffa0' : '#ff8c2b';
      ctx.beginPath();
      ctx.moveTo(vpt.x, vpt.y - 4);
      ctx.lineTo(vpt.x + 3.5, vpt.y + 3);
      ctx.lineTo(vpt.x - 3.5, vpt.y + 3);
      ctx.closePath();
      ctx.fill();
    }

    // Practice Drones
    for (let i = 0; i < world.drones.length; i++) {
      const dr = world.drones[i];
      if (dr.hp <= 0) continue;
      const pt = toRadar(dr.pos.x, dr.pos.z);
      ctx.fillStyle = '#ffb84d';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Players (Teammates = small cyan dot; Enemies = bright red diamond with crisp dark outline!)
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.01);
    for (let i = 0; i < world.players.length; i++) {
      const pl = world.players[i];
      if (!pl.alive || pl.id === h.id) continue;
      const pt = toRadar(pl.pos.x, pl.pos.z);
      const isEnemy = pl.team !== h.team;
      if (isEnemy) {
        if (pl.carryingFlagTeam !== null) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 6 + pulse * 3, 0, Math.PI * 2);
          ctx.strokeStyle = '#ffcf4d';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.fillStyle = '#ff264c';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y - 4.6);
        ctx.lineTo(pt.x + 4.4, pt.y);
        ctx.lineTo(pt.x, pt.y + 4.6);
        ctx.lineTo(pt.x - 4.4, pt.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(56, 232, 255, 0.82)';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Center player chevron
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx + 3.8, cy + 4);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx - 3.8, cy + 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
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
      <div class="dmg-vignette" id="bp-dmg-vignette"></div>
      <div class="zoom-overlay" id="bp-zoom-overlay" aria-hidden="true">
        <div class="zoom-bracket tl"></div>
        <div class="zoom-bracket tr"></div>
        <div class="zoom-bracket bl"></div>
        <div class="zoom-bracket br"></div>
        <div class="zoom-range-line l"></div>
        <div class="zoom-range-line r"></div>
        <div class="zoom-badge" id="bp-zoom-badge">2.0× OPTICS</div>
      </div>
      <div class="tactical-layer" id="bp-tactical-layer"></div>
      <div class="dmg-layer" id="bp-dmg-layer"></div>

      <div class="dmg-arc" id="bp-dmg-arc"></div>

      <div class="crosshair wep-fusor" id="bp-crosshair">
        <div class="crosshair-ring"></div>
        <div class="crosshair-ticks">
          <span class="ch-t ch-l"></span>
          <span class="ch-t ch-r"></span>
          <span class="ch-t ch-t1"></span>
          <span class="ch-t ch-b1"></span>
          <span class="ch-t ch-b2"></span>
          <span class="ch-t ch-b3"></span>
        </div>
        <div class="crosshair-dot"></div>
        <div class="crosshair-hitmarker">
          <span class="hm-tick hm-tl"></span>
          <span class="hm-tick hm-tr"></span>
          <span class="hm-tick hm-bl"></span>
          <span class="hm-tick hm-br"></span>
        </div>
        <div class="crosshair-hit-dmg" id="bp-hit-dmg"></div>
        <div class="crosshair-reload" id="bp-reload-wrap"><div class="crosshair-reload-fill" id="bp-reload-fill"></div></div>
      </div>

      <div class="hud-top">
        <div class="score-team ds"><span id="bp-score-lbl-ds">DS</span><span class="score-num" id="bp-score-ds">0</span><span class="flag-pill" id="bp-flag-ds">HOME</span></div>
        <div class="hud-mode-badge" id="bp-mode-badge">KATABATIC SPIRE · CTF</div>
        <div class="score-team be"><span class="flag-pill" id="bp-flag-be">HOME</span><span class="score-num" id="bp-score-be">0</span><span id="bp-score-lbl-be">BE</span></div>
      </div>

      <div class="tt-hud-panel" id="bp-tt-panel">
        <div class="tt-clock-row">
          <div class="tt-clock" id="bp-tt-clock">00:00.00</div>
          <div class="tt-delta" id="bp-tt-delta" style="display:none"></div>
        </div>
        <div class="tt-step-row" id="bp-tt-steps"></div>
      </div>

      <div class="tt-finish-card" id="bp-tt-finish"></div>

      <div class="target-hp-card" id="bp-target-card">
        <div class="target-hp-head">
          <strong id="bp-target-name">TARGET</strong>
          <span class="target-hp-dist" id="bp-target-dist">0M</span>
        </div>
        <div class="target-hp-track">
          <div class="target-hp-ghost" id="bp-target-ghost" style="width:100%"></div>
          <div class="target-hp-fill" id="bp-target-fill" style="width:100%"></div>
        </div>
        <div class="target-hp-num" id="bp-target-hp-num">900 / 900 HP</div>
      </div>

      <div class="hud-pills-bar" id="bp-hints"></div>

      <div class="radar-wrap" aria-hidden="true">
        <canvas id="bp-radar" width="124" height="124"></canvas>
      </div>
      <div class="net-status-pill" id="bp-net-pill"></div>

      <div class="accolade-banner" id="bp-accolade">
        <div id="bp-accolade-main"></div>
        <div class="accolade-sub" id="bp-accolade-sub"></div>
      </div>

      <div class="kill-confirm-banner" id="bp-kill-confirm">
        <div class="kc-main" id="bp-kc-main"></div>
        <div class="kc-sub" id="bp-kc-sub"></div>
      </div>

      <div class="killfeed" id="bp-killfeed"></div>
      <div class="vgs-menu" id="bp-vgs-menu" style="display:none"></div>
      <div class="vgs-feed" id="bp-vgs-feed"></div>
      <div class="click-to-lock" id="bp-click-lock" style="display:none">CLICK TO AIM WITH MOUSE · OR USE CONTROLLER STICKS · TAB SCORES · M MENU</div>
      <div class="killcam-banner" id="bp-killcam-banner"></div>
      <div class="scoreboard-overlay" id="bp-scoreboard"></div>
      <div class="podium-overlay" id="bp-podium"></div>
      <div class="interact-prompt" id="bp-interact-prompt"></div>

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

    this.elTacticalLayer = this.hudRoot.querySelector('#bp-tactical-layer') as HTMLElement;
    this.elDmgLayer = this.hudRoot.querySelector('#bp-dmg-layer') as HTMLElement;
    this.elRadarCanvas = this.hudRoot.querySelector('#bp-radar') as HTMLCanvasElement;
    this.radarCtx = this.elRadarCanvas.getContext('2d');
    this.elCrosshair = this.hudRoot.querySelector('#bp-crosshair') as HTMLElement;
    this.elHitDmg = this.hudRoot.querySelector('#bp-hit-dmg') as HTMLElement;
    this.elDmgArc = this.hudRoot.querySelector('#bp-dmg-arc') as HTMLElement;
    this.elDmgVignette = this.hudRoot.querySelector('#bp-dmg-vignette') as HTMLElement;
    this.elZoomOverlay = this.hudRoot.querySelector('#bp-zoom-overlay') as HTMLElement;
    this.elZoomBadge = this.hudRoot.querySelector('#bp-zoom-badge') as HTMLElement;
    this.elTargetCard = this.hudRoot.querySelector('#bp-target-card') as HTMLElement;
    this.elTargetName = this.hudRoot.querySelector('#bp-target-name') as HTMLElement;
    this.elTargetDist = this.hudRoot.querySelector('#bp-target-dist') as HTMLElement;
    this.elTargetHpNum = this.hudRoot.querySelector('#bp-target-hp-num') as HTMLElement;
    this.elTargetHpFill = this.hudRoot.querySelector('#bp-target-fill') as HTMLElement;
    this.elTargetHpGhost = this.hudRoot.querySelector('#bp-target-ghost') as HTMLElement;
    this.elKillConfirm = this.hudRoot.querySelector('#bp-kill-confirm') as HTMLElement;
    this.elKillConfirmMain = this.hudRoot.querySelector('#bp-kc-main') as HTMLElement;
    this.elKillConfirmSub = this.hudRoot.querySelector('#bp-kc-sub') as HTMLElement;
    this.elReloadWrap = this.hudRoot.querySelector('#bp-reload-wrap') as HTMLElement;
    this.elReloadFill = this.hudRoot.querySelector('#bp-reload-fill') as HTMLElement;
    this.elScoreDs = this.hudRoot.querySelector('#bp-score-ds') as HTMLElement;
    this.elScoreBe = this.hudRoot.querySelector('#bp-score-be') as HTMLElement;
    this.elScoreLblDs = this.hudRoot.querySelector('#bp-score-lbl-ds') as HTMLElement;
    this.elScoreLblBe = this.hudRoot.querySelector('#bp-score-lbl-be') as HTMLElement;
    this.elFlagDs = this.hudRoot.querySelector('#bp-flag-ds') as HTMLElement;
    this.elFlagBe = this.hudRoot.querySelector('#bp-flag-be') as HTMLElement;
    this.elModeBadge = this.hudRoot.querySelector('#bp-mode-badge') as HTMLElement;
    this.elTtPanel = this.hudRoot.querySelector('#bp-tt-panel') as HTMLElement;
    this.elTtClock = this.hudRoot.querySelector('#bp-tt-clock') as HTMLElement;
    this.elTtDelta = this.hudRoot.querySelector('#bp-tt-delta') as HTMLElement;
    this.elTtSteps = this.hudRoot.querySelector('#bp-tt-steps') as HTMLElement;
    this.elTtFinish = this.hudRoot.querySelector('#bp-tt-finish') as HTMLElement;
    this.elNetPill = this.hudRoot.querySelector('#bp-net-pill') as HTMLElement;
    this.elInteractPrompt = this.hudRoot.querySelector('#bp-interact-prompt') as HTMLElement;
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
    this.elScoreboard = this.hudRoot.querySelector('#bp-scoreboard') as HTMLElement;
    this.elKillcamBanner = this.hudRoot.querySelector('#bp-killcam-banner') as HTMLElement;
    this.elPodium = this.hudRoot.querySelector('#bp-podium') as HTMLElement;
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
      if (rv === 'restart') {
        this.callbacks.onApplyAndPlay(this.selection, true);
      } else {
        this.callbacks.onApplyAndPlay(this.selection, false);
      }
    });

    this.renderDialogBody('btn-deploy');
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
            'No controller awake yet — press any button on your DualSense, Xbox, or Switch Pro pad.';
        } else {
          const lx = (pad.axes[0] ?? 0).toFixed(2);
          const ly = (pad.axes[1] ?? 0).toFixed(2);
          const rx = (pad.axes[2] ?? 0).toFixed(2);
          const ry = (pad.axes[3] ?? 0).toFixed(2);
          const l2 = Math.round((pad.buttons[6]?.value ?? 0) * 100);
          const r2 = Math.round((pad.buttons[7]?.value ?? 0) * 100);
          el.textContent = `${pad.id.slice(0, 38)} · L(${lx},${ly}) · R-AIM(${rx},${ry}) · L2:${l2}% · R2:${r2}%`;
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
        const prevAct = this.capturingAction;
        this.stopRemapCapture();
        this.renderDialogBody(prevAct ? `rebind-${prevAct}` : undefined);
      }
    };
    window.addEventListener('keydown', this.captureKeyCancel, true);
    this.renderDialogBody(`rebind-${action}`);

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
            const doneAction = this.capturingAction;
            const next = cloneBindings(this.callbacks.getBindings());
            next.gamepad[doneAction] = [bound];
            this.callbacks.onUpdateBindings(next);
            this.stopRemapCapture();
            this.renderDialogBody(`rebind-${doneAction}`);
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

  private renderPlayTab(): string {
    const armor = ARMOR_CLASSES[this.selection.armorClass];
    const packInfo = PACK_LABELS[this.selection.pack];
    const b = this.callbacks.getBindings();
    const fam = resolvePromptFamily(b.buttonPromptStyle, this.getPrimaryGamepad()?.id);
    const fmt = (act: GameAction) =>
      b.gamepad[act][0] ? formatGamepadBinding(b.gamepad[act][0], fam) : '—';

    const modernKb = b.rmbAction === 'ski';

    const teamSz = this.selection.botsPerTeam;
    const modeLabels: Record<GameModeId, string> = {
      ctf: `${teamSz}v${teamSz} CTF`,
      tdm: `${teamSz}v${teamSz} TDM`,
      rabbit: 'RABBIT FFA',
      arena: 'HONOR ARENA',
      timetrial: 'TIME TRIAL',
      sandbox: 'SOLO DRONES',
    };

    const biomeDotHex = (m: MapDefinition): string =>
      `#${m.theme.contourHex.toString(16).padStart(6, '0')}`;

    return `
      <div class="modal-grid two-col">
        <section class="card">
          <h2>5-Map Biome Pack</h2>
          <div class="map-grid">
            ${ALL_MAPS.map(
              (m) => `
              <button type="button" class="btn map-btn${this.selection.mapId === m.id ? ' selected' : ''}" data-map="${m.id}" data-focus-id="map-${m.id}">
                <span class="map-btn-top"><span class="map-dot" style="background:${biomeDotHex(m)}"></span>${escapeHtml(m.name)}</span>
                <span class="map-btn-sub">${escapeHtml(m.theme.biome.toUpperCase())} · GOLD ${formatTimeMs(m.parTimesMs.gold)}</span>
              </button>`,
            ).join('')}
          </div>

          <h2>Game Mode</h2>
          <div class="btn-row" style="margin-bottom:10px">
            ${(['ctf', 'tdm', 'rabbit', 'arena', 'timetrial', 'sandbox'] as GameModeId[])
              .map(
                (m) =>
                  `<button type="button" class="btn${this.selection.mode === m ? ' selected' : ''}" data-mode="${m}" data-focus-id="mode-${m}">${modeLabels[m]}</button>`,
              )
              .join('')}
          </div>
          <label class="field">
            Bot Skill
            <select data-bot-diff data-focus-id="select-bot-diff">
              <option value="rookie"${this.selection.botDifficulty === 'rookie' ? ' selected' : ''}>Rookie</option>
              <option value="veteran"${this.selection.botDifficulty === 'veteran' ? ' selected' : ''}>Veteran</option>
              <option value="shazbot"${this.selection.botDifficulty === 'shazbot' ? ' selected' : ''}>Shazbot (Ace)</option>
            </select>
          </label>
          <div class="btn-row" style="margin-top:8px;gap:6px">
            <button type="button" class="btn${this.selection.thirdPerson ? ' selected' : ''}" style="padding:5px 8px;font-size:11px" data-toggle-cam data-focus-id="toggle-cam">
              ${this.selection.thirdPerson ? 'CAM: 3RD' : 'CAM: 1ST'}
            </button>
            <button type="button" class="btn${this.selection.muted ? ' selected' : ''}" style="padding:5px 8px;font-size:11px" data-toggle-mute data-focus-id="toggle-mute">
              ${this.selection.muted ? 'AUDIO: OFF' : 'AUDIO: ON'}
            </button>
            <button type="button" class="btn${this.selection.basePlayEnabled ? ' selected' : ''}" style="padding:5px 8px;font-size:11px" data-toggle-baseplay data-focus-id="toggle-baseplay">
              ${this.selection.basePlayEnabled ? 'BASE PLAY: FULL' : 'BASE PLAY: COMP'}
            </button>
            <button type="button" class="btn selected" style="padding:5px 8px;font-size:11px" data-toggle-kb-preset data-focus-id="toggle-kb-preset">
              ${modernKb ? 'KB: SPACE JET / SHIFT DIVE' : 'KB: CLASSIC TRIBES'}
            </button>
          </div>
        </section>

        <section class="card">
          <h2>Armor Class &amp; Pack</h2>
          <div class="btn-row">
            ${(['light', 'medium', 'heavy'] as ArmorClassId[])
              .map(
                (id) =>
                  `<button type="button" class="btn${this.selection.armorClass === id ? ' selected' : ''}" data-class="${id}" data-focus-id="class-${id}">${ARMOR_CLASSES[id].name.toUpperCase()}</button>`,
              )
              .join('')}
          </div>
          <p class="pack-desc">${armor.callsign} · ${armor.maxHp} HP · ${armor.maxEnergy} EN · ${Math.round(armor.skiMaxSoftSpeed * MS_TO_KMH)} km/h soft cap</p>

          <h2 style="margin-top:14px">Thruster / Utility Pack</h2>
          <div class="btn-row">
            ${armor.allowedPacks
              .map(
                (pid) =>
                  `<button type="button" class="btn${this.selection.pack === pid ? ' selected' : ''}" data-pack="${pid}" data-focus-id="pack-${pid}">${PACK_LABELS[pid].name}</button>`,
              )
              .join('')}
          </div>
          <p class="pack-desc">${escapeHtml(packInfo.desc)}</p>

          <h2 style="margin-top:14px">Weapons</h2>
          <div class="field-pair">
            <label class="field">
              Primary [1]
              <select data-wep-slot="0" data-focus-id="select-wep-0">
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
              <select data-wep-slot="1" data-focus-id="select-wep-1">
                ${armor.allowedWeapons
                  .map(
                    (wid) =>
                      `<option value="${wid}"${this.selection.weapons[1] === wid ? ' selected' : ''}>${WEAPONS[wid].name}</option>`,
                  )
                  .join('')}
              </select>
            </label>
          </div>

          <h2 style="margin-top:12px">How To Fly (Quick Guide)</h2>
          <div class="controls-grid">
            <div><strong>${escapeHtml(fmt('jet'))} / ${modernKb ? 'SPACE' : 'RMB'}</strong> Jetpack UP</div>
            <div><strong>${escapeHtml(fmt('downjet'))} / SHIFT</strong> Downjet DOWN</div>
            <div><strong>${escapeHtml(fmt('toggleSki'))} / Z</strong> Toggle Auto-Ski</div>
            <div><strong>${escapeHtml(fmt('ski'))} / ${modernKb ? 'RMB·CTRL' : 'SPACE'}</strong> Hold Ski</div>
            <div><strong>${escapeHtml(fmt('fire'))} / LMB</strong> Fire Weapon</div>
            <div><strong>${escapeHtml(fmt('grenade'))} / G</strong> Nitron / Frag</div>
            <div><strong>${escapeHtml(fmt('jump'))} / C</strong> Jump / Hop</div>
            <div><strong>${escapeHtml(fmt('swapWeapon'))} / 1-2</strong> Swap Weapon</div>
          </div>
        </section>
      </div>
    `;
  }

  private renderControllerDiagramSvg(b: ControlBindings, fam: ResolvedPromptFamily): string {
    const fmt = (act: GameAction) =>
      b.gamepad[act][0] ? formatGamepadBinding(b.gamepad[act][0], fam) : '—';
    const moveStick = b.southpawSticks ? 'R-STICK' : 'L-STICK';
    const aimStick = b.southpawSticks ? 'L-STICK' : 'R-STICK';

    // Map each physical zone dynamically from active bindings so presets update the diagram live!
    const actionForBtn = (btnIdx: number, fallback: string): string => {
      const shortNames: Record<GameAction, string> = {
        ski: 'HOLD SKI',
        toggleSki: 'AUTO-SKI',
        jet: 'JET UP',
        downjet: 'DOWNJET',
        jump: 'JUMP',
        fire: 'FIRE',
        grenade: 'NITRON',
        pack: 'PACK',
        swapWeapon: 'SWAP WEP',
        zoom: 'ZOOM 2×/4×',
        throwFlag: 'PASS FLAG',
        camera: '3RD CAM',
        scoreboard: 'SCORES',
        menu: 'MENU',
        respawn: 'RESPAWN',
        vgsShazbot: 'SHAZBOT',
        vgsWoohoo: 'WOOHOO',
      };
      for (const act of GAME_ACTIONS) {
        if (b.gamepad[act.id]?.some((g) => g.kind === 'button' && g.index === btnIdx)) {
          return shortNames[act.id];
        }
      }
      return fallback;
    };

    const gLabel = (idx: number) => formatGamepadBinding({ kind: 'button', index: idx }, fam);

    return `
      <div class="gp-diagram-card">
        <div class="gp-diagram-header">
          <strong>ACTIVE LAYOUT MAP</strong>
          <span>Left Side = Flight &amp; Ski · Right Side = Combat &amp; Aim</span>
        </div>
        <svg class="gp-diagram-svg" viewBox="0 0 760 212" role="img" aria-label="Controller button map">
          <!-- Controller silhouette -->
          <path d="M250,62 C250,44 272,34 300,34 L460,34 C488,34 510,44 510,62 L528,144 C534,174 510,192 486,184 L452,162 C442,155 430,152 418,152 L342,152 C330,152 318,155 308,162 L274,184 C250,192 226,174 232,144 Z" fill="rgba(16,34,58,0.92)" stroke="rgba(56,232,255,0.48)" stroke-width="2" />
          <!-- Triggers & Bumpers -->
          <rect x="262" y="16" width="54" height="14" rx="6" fill="rgba(56,232,255,0.22)" stroke="#38e8ff" stroke-width="1.5" />
          <rect x="444" y="16" width="54" height="14" rx="6" fill="rgba(255,184,77,0.22)" stroke="#ffb84d" stroke-width="1.5" />
          <rect x="266" y="34" width="46" height="9" rx="4" fill="rgba(56,232,255,0.35)" />
          <rect x="448" y="34" width="46" height="9" rx="4" fill="rgba(255,184,77,0.35)" />
          <!-- Touchpad / center -->
          <rect x="342" y="44" width="76" height="36" rx="6" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.2)" />
          <!-- D-Pad -->
          <rect x="275" y="76" width="14" height="40" rx="3" fill="rgba(255,255,255,0.16)" />
          <rect x="262" y="89" width="40" height="14" rx="3" fill="rgba(255,255,255,0.16)" />
          <!-- Sticks -->
          <circle cx="332" cy="126" r="19" fill="rgba(56,232,255,0.18)" stroke="#38e8ff" stroke-width="2" />
          <circle cx="428" cy="126" r="19" fill="rgba(255,184,77,0.18)" stroke="#ffb84d" stroke-width="2" />
          <!-- Face buttons -->
          <circle cx="478" cy="74" r="9" fill="rgba(255,255,255,0.15)" stroke="#92b2cc" />
          <circle cx="497" cy="92" r="9" fill="rgba(56,232,255,0.22)" stroke="#38e8ff" />
          <circle cx="478" cy="110" r="9" fill="rgba(68,242,142,0.22)" stroke="#44f28e" />
          <circle cx="459" cy="92" r="9" fill="rgba(255,255,255,0.15)" stroke="#92b2cc" />

          <!-- Left callouts -->
          <line x1="262" y1="22" x2="200" y2="22" stroke="#38e8ff" stroke-width="1.2" />
          <text x="192" y="26" text-anchor="end" class="svg-lbl-cyan">${escapeHtml(gLabel(6))} · ${escapeHtml(actionForBtn(6, 'JET UP'))}</text>

          <line x1="266" y1="39" x2="200" y2="52" stroke="#ffb84d" stroke-width="1.2" />
          <text x="192" y="56" text-anchor="end" class="svg-lbl-amber">${escapeHtml(gLabel(4))} · ${escapeHtml(actionForBtn(4, 'DOWNJET'))}</text>

          <line x1="262" y1="96" x2="200" y2="96" stroke="#92b2cc" stroke-width="1.2" />
          <text x="192" y="94" text-anchor="end" class="svg-lbl-dim">D-PAD ↑ Flag · ↓ 3P Cam</text>
          <text x="192" y="109" text-anchor="end" class="svg-lbl-dim">← Woohoo · → Shazbot!</text>

          <line x1="316" y1="136" x2="200" y2="152" stroke="#38e8ff" stroke-width="1.2" />
          <text x="192" y="149" text-anchor="end" class="svg-lbl-cyan">${escapeHtml(moveStick)} · MOVE / CARVE</text>
          <text x="192" y="165" text-anchor="end" class="svg-lbl-green">${escapeHtml(gLabel(10))} CLICK · ${escapeHtml(actionForBtn(10, 'AUTO-SKI'))}</text>

          <!-- Right callouts -->
          <line x1="498" y1="22" x2="560" y2="22" stroke="#ff3b5c" stroke-width="1.2" />
          <text x="568" y="26" text-anchor="start" class="svg-lbl-red">${escapeHtml(gLabel(7))} · ${escapeHtml(actionForBtn(7, 'FIRE'))}</text>

          <line x1="494" y1="39" x2="560" y2="52" stroke="#ffb84d" stroke-width="1.2" />
          <text x="568" y="56" text-anchor="start" class="svg-lbl-amber">${escapeHtml(gLabel(5))} · ${escapeHtml(actionForBtn(5, 'NITRON'))}</text>

          <line x1="506" y1="92" x2="560" y2="88" stroke="#38e8ff" stroke-width="1.2" />
          <text x="568" y="84" text-anchor="start" class="svg-lbl-cyan">${escapeHtml(gLabel(3))} ${escapeHtml(actionForBtn(3, 'SWAP'))} · ${escapeHtml(gLabel(1))} ${escapeHtml(actionForBtn(1, 'HOLD SKI'))}</text>
          <text x="568" y="101" text-anchor="start" class="svg-lbl-green">${escapeHtml(gLabel(0))} ${escapeHtml(actionForBtn(0, 'JUMP'))} · ${escapeHtml(gLabel(2))} ${escapeHtml(actionForBtn(2, 'PACK'))}</text>

          <line x1="444" y1="136" x2="560" y2="152" stroke="#ffb84d" stroke-width="1.2" />
          <text x="568" y="149" text-anchor="start" class="svg-lbl-amber">${escapeHtml(aimStick)} · FREE 3D AIM</text>
          <text x="568" y="165" text-anchor="start" class="svg-lbl-dim">${escapeHtml(fmt('menu'))} · MENU</text>
        </svg>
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
        ? 'PAIR PS5 DUALSENSE (TRIGGERS + HAPTICS + LEDS)'
        : 'WebHID requires Chrome/Edge/Brave HTTPS (Standard rumble active)';

    return `
      <div class="gp-live-bar" data-gp-live>Checking for connected controller...</div>
      ${
        this.capturingAction
          ? `<div class="gp-capture-banner">LISTENING FOR "${escapeHtml(GAME_ACTIONS.find((a) => a.id === this.capturingAction)?.label ?? this.capturingAction)}" — Press any button, trigger, or stick direction (ESC to cancel)...</div>`
          : ''
      }

      ${this.renderControllerDiagramSvg(b, fam)}

      <div class="modal-grid two-col">
        <section class="card">
          <h2>Twin-Stick Aim &amp; Presets</h2>
          <div class="btn-row" style="margin-bottom:10px">
            ${GAMEPAD_PRESETS.map(
              (pr) =>
                `<button type="button" class="btn" data-gp-preset="${pr.id}" data-focus-id="gp-preset-${pr.id}">${escapeHtml(pr.label)}</button>`,
            ).join('')}
            <button type="button" class="btn" data-gp-reset data-focus-id="gp-reset">RESET DEFAULTS</button>
          </div>
          <label class="slider-row">
            <span data-slider-val="lookSensitivity">Right-Stick Aim Sens (${b.lookSensitivity.toFixed(2)}×)</span>
            <input type="range" min="0.5" max="2.5" step="0.05" value="${b.lookSensitivity}" data-gp-slider="lookSensitivity" data-focus-id="slider-lookSensitivity" />
          </label>
          <label class="slider-row">
            <span data-slider-val="gamepadDeadzone">Stick Deadzone (${Math.round(b.gamepadDeadzone * 100)}%)</span>
            <input type="range" min="0.04" max="0.32" step="0.01" value="${b.gamepadDeadzone}" data-gp-slider="gamepadDeadzone" data-focus-id="slider-gamepadDeadzone" />
          </label>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn${b.controllerAimAssist ? ' selected' : ''}" data-gp-toggle="controllerAimAssist" data-focus-id="toggle-aimAssist">
              AIM ASSIST: ${b.controllerAimAssist ? 'ON' : 'OFF'}
            </button>
            <button type="button" class="btn${b.autoSkiOnSpawn ? ' selected' : ''}" data-gp-toggle="autoSkiOnSpawn" data-focus-id="toggle-autoSkiSpawn">
              AUTO-SKI AT SPAWN: ${b.autoSkiOnSpawn ? 'ON' : 'OFF'}
            </button>
            <button type="button" class="btn${b.invertY ? ' selected' : ''}" data-gp-toggle="invertY" data-focus-id="toggle-invertY">
              INVERT Y: ${b.invertY ? 'ON' : 'OFF'}
            </button>
            <button type="button" class="btn${b.southpawSticks ? ' selected' : ''}" data-gp-toggle="southpawSticks" data-focus-id="toggle-southpaw">
              SOUTHPAW: ${b.southpawSticks ? 'ON' : 'OFF'}
            </button>
          </div>
          <label class="field" style="margin-top:10px">
            Button Glyph Style
            <select data-gp-glyphs data-focus-id="select-glyphs">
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
          <h2>PS5 DualSense &amp; Haptics</h2>
          <div class="btn-row" style="margin-bottom:10px">
            <button type="button" class="btn${ds.connected ? ' selected' : ' primary'}" data-ds-connect data-focus-id="btn-ds-connect"${ds.webHidSupported ? '' : ' disabled'}>
              ${escapeHtml(dsBadge)}
            </button>
          </div>
          ${ds.lastError ? `<p class="pack-desc" style="color:var(--crimson)">${escapeHtml(ds.lastError)}</p>` : ''}
          <div class="btn-row" style="margin-bottom:8px">
            <button type="button" class="btn${b.hapticsEnabled ? ' selected' : ''}" data-gp-toggle="hapticsEnabled" data-focus-id="toggle-haptics">
              HAPTICS: ${b.hapticsEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <label class="slider-row">
            <span data-slider-val="hapticsIntensity">Body Rumble (${Math.round(b.hapticsIntensity * 100)}%)</span>
            <input type="range" min="0" max="1" step="0.05" value="${b.hapticsIntensity}" data-gp-slider="hapticsIntensity" data-focus-id="slider-haptics" />
          </label>
          <label class="slider-row">
            <span data-slider-val="triggerResistanceIntensity">Adaptive Triggers (${Math.round(b.triggerResistanceIntensity * 100)}%)</span>
            <input type="range" min="0" max="1" step="0.05" value="${b.triggerResistanceIntensity}" data-gp-slider="triggerResistanceIntensity" data-focus-id="slider-triggers" />
          </label>
          <p class="pack-desc" style="margin-bottom:8px">Test tactile cues on your controller:</p>
          <div class="btn-row">
            <button type="button" class="btn" data-demo-cue="spinfusor" data-focus-id="demo-spinfusor">Spinfusor</button>
            <button type="button" class="btn" data-demo-cue="downjet" data-focus-id="demo-downjet">Downjet</button>
            <button type="button" class="btn" data-demo-cue="ski-carve" data-focus-id="demo-ski">Ski Carve</button>
            <button type="button" class="btn" data-demo-cue="blueplate" data-focus-id="demo-bp">Blue Plate!</button>
            <button type="button" class="btn" data-demo-cue="low-energy" data-focus-id="demo-lowen">Low Energy</button>
          </div>
        </section>
      </div>

      <section class="card" style="margin-top:12px">
        <h2>Gamepad Action Remapping</h2>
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
                  <button type="button" class="btn" data-rebind-gp="${act.id}" data-focus-id="rebind-${act.id}">REBIND</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  private renderMapForgeTab(): string {
    const tools: Array<{ id: ForgeBrushTool; label: string }> = [
      { id: 'raise', label: 'RAISE PEAK' },
      { id: 'bowl', label: 'CARVE BOWL' },
      { id: 'smooth', label: 'SMOOTH' },
      { id: 'flatten', label: 'FLATTEN' },
      { id: 'spire', label: '+ SPIRE' },
      { id: 'arch', label: '+ ARCH' },
    ];
    const presets: Array<{ id: ForgePresetId; label: string }> = [
      { id: 'twin-bowls', label: 'Twin Bowls' },
      { id: 'grand-halfpipe', label: 'Halfpipe' },
      { id: 'canyon-chute', label: 'Canyon Chute' },
      { id: 'flat', label: 'Flat Canvas' },
    ];
    const biomes: BiomeKind[] = ['alpine', 'canyon', 'ocean', 'highlands', 'volcanic'];

    return `
      <div class="forge-layout">
        <div class="card forge-canvas-wrap">
          <canvas id="bp-forge-canvas" width="280" height="280" class="forge-canvas"></canvas>
          <div class="forge-legend">
            <span style="color:#26ecff">■ DS BASE</span>
            <span style="color:#ff365d">■ BE BASE</span>
            <span style="color:#ffb84d">■ ARCH / SPIRE</span>
          </div>
          <div class="btn-row" style="width:100%;justify-content:center">
            <button type="button" class="btn primary" data-forge-test data-focus-id="btn-forge-test">TEST SKI MAP IN 3D</button>
          </div>
        </div>

        <section class="card">
          <h2>In-Browser Map Forge (Smooth Catmull-Rom)</h2>
          <div class="field-pair">
            <label class="field">
              Arena Title
              <input type="text" id="bp-forge-title" value="${escapeHtml(this.forgeData.title)}" maxlength="48" data-focus-id="input-forge-title" />
            </label>
            <label class="field">
              <span data-slider-val="forgeBrushRadius">Brush Size (${this.forgeBrushRadius.toFixed(1)} cells)</span>
              <input type="range" min="1.5" max="6.5" step="0.5" value="${this.forgeBrushRadius}" data-forge-radius data-focus-id="slider-forge-rad" />
            </label>
          </div>

          <div class="btn-row" style="margin-bottom:8px">
            ${tools
              .map(
                (t) =>
                  `<button type="button" class="btn${this.forgeTool === t.id ? ' selected' : ''}" style="padding:5px 9px;font-size:11px" data-forge-tool="${t.id}" data-focus-id="forge-tool-${t.id}">${t.label}</button>`,
              )
              .join('')}
            <button type="button" class="btn${this.forgeMirrorCtf ? ' selected' : ''}" style="padding:5px 9px;font-size:11px" data-forge-mirror data-focus-id="forge-mirror">
              180° CTF MIRROR: ${this.forgeMirrorCtf ? 'ON' : 'OFF'}
            </button>
          </div>

          <div class="btn-row" style="margin-bottom:8px">
            ${biomes
              .map(
                (bm) =>
                  `<button type="button" class="btn${this.forgeData.biome === bm ? ' selected' : ''}" style="padding:4px 8px;font-size:10.5px" data-forge-biome="${bm}" data-focus-id="forge-biome-${bm}">${bm.toUpperCase()}</button>`,
              )
              .join('')}
          </div>

          <div class="btn-row" style="margin-bottom:8px">
            ${presets
              .map(
                (pr) =>
                  `<button type="button" class="btn" style="padding:4px 8px;font-size:10.5px" data-forge-preset="${pr.id}" data-focus-id="forge-preset-${pr.id}">${pr.label}</button>`,
              )
              .join('')}
            <button type="button" class="btn" style="padding:4px 8px;font-size:10.5px" data-forge-clear-structs data-focus-id="forge-clear-structs">Clear Props</button>
          </div>

          <div class="btn-row" style="margin-bottom:6px">
            <button type="button" class="btn" data-forge-export data-focus-id="btn-forge-export">EXPORT BPM1:</button>
            <button type="button" class="btn selected" data-forge-publish data-focus-id="btn-forge-publish">PUBLISH TO ATPROTO PDS</button>
            <button type="button" class="btn" data-forge-scan data-focus-id="btn-forge-scan">COMMUNITY MAPS</button>
          </div>

          <div class="btn-row" style="margin-bottom:6px">
            <input type="text" id="bp-forge-code-in" data-focus-id="input-forge-code" value="${escapeHtml(this.forgeExportCode)}" placeholder="Exported BPM1:... code or paste to import" style="flex:1;min-width:140px;background:rgba(3,10,20,0.85);color:var(--cyan);border:1px solid rgba(56,232,255,0.28);border-radius:6px;padding:5px 8px;font-family:var(--font-mono);font-size:10.5px" />
            <button type="button" class="btn" style="padding:5px 9px;font-size:10.5px" data-forge-import data-focus-id="btn-forge-import">IMPORT BPM1</button>
          </div>

          <p class="pack-desc" style="margin:0;color:var(--emerald)">${escapeHtml(this.forgeStatus)}</p>
          ${
            this.communityMaps.length > 0
              ? `<div class="lb-table">
                  ${this.communityMaps
                    .slice(0, 4)
                    .map(
                      (cm, idx) => `
                    <div class="lb-row">
                      <span><strong>${escapeHtml(cm.title)}</strong> by @${escapeHtml(cm.handle.slice(0, 16))} (${cm.biome.toUpperCase()})</span>
                      <button type="button" class="btn primary" style="padding:3px 8px;font-size:10px" data-forge-load-comm="${idx}" data-focus-id="forge-load-comm-${idx}">LOAD</button>
                    </div>`,
                    )
                    .join('')}
                 </div>`
              : ''
          }
        </section>
      </div>
    `;
  }

  private renderMultiplayerTab(): string {
    const st = this.netStatus;
    const active = st.role !== 'idle';
    const regions = ['global', 'na-east', 'na-west', 'eu-west', 'eu-central', 'ap-east', 'oce'];
    const visOpts: LobbyVisibility[] = ['public', 'followers', 'mutuals', 'unlisted'];

    return `
      ${
        active
          ? `<div class="mp-banner${st.hostAnomalyFlagged ? ' warn' : ''}">
               <div>
                 <div style="font-family:var(--font-mono);font-size:10.5px;color:${st.hostAnomalyFlagged ? 'var(--crimson)' : 'var(--emerald)'};font-weight:800;letter-spacing:0.1em">
                   ${st.isDedicated ? `DEDICATED 16v16 SERVER · ${st.connectedPeerCount + 1} PLAYERS` : st.role === 'host' ? `HOSTING CASUAL P2P ROOM · ${escapeHtml(st.roomId || 'DIRECT')}` : `CONNECTED GUEST · ${escapeHtml(st.roomId || 'LIVE P2P')}`}${st.isDedicated ? '' : ` · ${st.connectedPeerCount + 1} HUMAN(S)`}${st.averageRttMs > 0 ? ` · ${st.averageRttMs}ms RTT` : ''}
                 </div>
                 <div style="font-family:var(--font-mono);font-size:11.5px;margin-top:3px;color:var(--text-main)">${escapeHtml(st.signalingState)}</div>
                 ${st.iceWarning ? `<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--amber);margin-top:3px">${escapeHtml(st.iceWarning)}</div>` : ''}
                 ${st.hostAnomalyFlagged ? `<div style="font-family:var(--font-mono);font-size:10.5px;color:var(--crimson);margin-top:3px">⚠ Host Physics Watchdog: ${escapeHtml(st.hostAnomalyReason ?? 'Anomalous movement detected')}</div>` : ''}
                 <div class="mp-peer-pills">
                   ${st.peers
                     .map(
                       (p) =>
                         `<span class="mp-peer-chip">${p.isHost ? '★ ' : ''}${escapeHtml(p.handle)}${p.rttMs > 0 ? ` (${p.rttMs}ms)` : ''}</span>`,
                     )
                     .join('')}
                 </div>
               </div>
               <div class="btn-row">
                 ${st.inviteUrl ? '<button type="button" class="btn" data-mp-copy-invite data-focus-id="btn-mp-copy">COPY #MATCH LINK</button>' : ''}
                 ${st.inviteUrl && this.atprotoHandle ? '<button type="button" class="btn selected" data-mp-post-bsky data-focus-id="btn-mp-bsky">POST TO BLUESKY</button>' : ''}
                 <button type="button" class="btn" data-mp-leave data-focus-id="btn-mp-leave">LEAVE ROOM</button>
               </div>
             </div>`
          : ''
      }
      ${this.mpInviteFeedback ? `<p class="pack-desc" style="margin:0 0 10px;color:var(--emerald)">${escapeHtml(this.mpInviteFeedback)}</p>` : ''}

      <div class="modal-grid two-col">
        <section class="card">
          <h2>ATProto Server Browser &amp; Quick Play</h2>
          <div class="field-pair">
            <label class="field">
              Region
              <select data-mp-region data-focus-id="select-mp-region">
                ${regions
                  .map(
                    (r) =>
                      `<option value="${r}"${this.mpRegion === r ? ' selected' : ''}>${r.toUpperCase()}</option>`,
                  )
                  .join('')}
              </select>
            </label>
            <label class="field">
              Host Visibility
              <select data-mp-visibility data-focus-id="select-mp-vis">
                ${visOpts
                  .map(
                    (v) =>
                      `<option value="${v}"${this.mpVisibility === v ? ' selected' : ''}>${v.toUpperCase()}</option>`,
                  )
                  .join('')}
              </select>
            </label>
          </div>
          <div class="btn-row" style="margin-bottom:10px">
            <button type="button" class="btn primary" data-mp-quickplay data-focus-id="btn-mp-quickplay">QUICK PLAY (AUTO-MERGE)</button>
            <button type="button" class="btn" data-mp-host data-focus-id="btn-mp-host">HOST ATPROTO ROOM</button>
          </div>

          <div class="btn-row" style="margin-bottom:8px">
            <button type="button" class="btn${!this.mpOnlyFollowed ? ' selected' : ''}" data-mp-filter="all" data-focus-id="btn-mp-all">ALL PUBLIC</button>
            <button type="button" class="btn${this.mpOnlyFollowed ? ' selected' : ''}" data-mp-filter="following" data-focus-id="btn-mp-following">FOLLOWING LIVE</button>
            <button type="button" class="btn" data-skymatch-scan data-focus-id="btn-skymatch-scan">SCAN ROOMS</button>
          </div>
          <p class="pack-desc" style="margin-top:0">${escapeHtml(this.skyMatchStatus)}</p>
          ${
            this.discoveredLobbies.length > 0
              ? `<div class="lb-table">
                  ${this.discoveredLobbies
                    .slice(0, 6)
                    .map(
                      (l, idx) => `
                    <div class="lb-row">
                      <span>${l.record.transport === 'dedicated-ws' ? '<span class="lb-sim-ok" style="margin-right:5px">16v16 DED</span>' : ''}<strong>@${escapeHtml(l.record.hostHandle.slice(0, 18))}</strong> · ${escapeHtml(l.record.mode.toUpperCase())} · ${escapeHtml(l.record.mapId)} (${l.record.playerCount}/${l.record.maxPlayers})</span>
                      <button type="button" class="btn primary" style="padding:3px 9px;font-size:10px" data-mp-join-idx="${idx}" data-focus-id="mp-join-${idx}">JOIN</button>
                    </div>`,
                    )
                    .join('')}
                 </div>`
              : ''
          }
        </section>

        <section class="card">
          <h2>Dedicated 16v16 Server &amp; Direct P2P</h2>
          <p class="pack-desc" style="margin:0 0 6px">Connect straight to any community 120 Hz Node Dedicated Server (<code>ws://</code> / <code>wss://</code>, zero NAT):</p>
          <div class="btn-row" style="margin-bottom:10px">
            <input type="text" id="bp-mp-ws-in" value="${escapeHtml(this.mpDedicatedUrlInput)}" placeholder="ws://127.0.0.1:8787/ws" style="flex:1;min-width:150px;background:rgba(3,10,20,0.85);color:var(--cyan);border:1px solid rgba(56,232,255,0.3);border-radius:6px;padding:6px 8px;font-family:var(--font-mono);font-size:11px" data-focus-id="input-mp-ws" />
            <button type="button" class="btn primary" style="padding:6px 10px;font-size:11px" data-mp-join-ws data-focus-id="btn-mp-join-ws">CONNECT 16v16</button>
          </div>

          <div style="border-top:1px solid rgba(255,255,255,0.1);padding-top:8px">
            <p class="pack-desc" style="margin:0 0 6px">Or swap a zero-login <code>SKM1:</code> / <code>SKMA1:</code> direct WebRTC code:</p>
            <div class="btn-row" style="margin-bottom:6px">
              <button type="button" class="btn" style="padding:5px 9px;font-size:11px" data-mp-gen-offer data-focus-id="btn-mp-gen-offer">HOST: GENERATE SKM1: OFFER</button>
            </div>
          ${
            st.manualOfferCode
              ? `<textarea class="mp-code-box" readonly id="bp-mp-offer-out" data-focus-id="out-mp-offer">${escapeHtml(st.manualOfferCode)}</textarea>
                 <div class="btn-row" style="margin-bottom:8px">
                   <input type="text" id="bp-mp-answer-in" data-focus-id="input-mp-answer" placeholder="Paste Guest SKMA1:... answer code" style="flex:1;min-width:140px;background:rgba(3,10,20,0.85);color:var(--text-main);border:1px solid rgba(255,255,255,0.2);border-radius:6px;padding:6px 8px;font-family:var(--font-mono);font-size:11px" />
                   <button type="button" class="btn primary" data-mp-accept-answer data-focus-id="btn-mp-accept">ACCEPT ANSWER</button>
                 </div>`
              : ''
          }

          <div style="border-top:1px solid rgba(255,255,255,0.1);margin:10px 0 8px;padding-top:10px">
            <div class="btn-row" style="margin-bottom:6px">
              <input type="text" id="bp-mp-offer-in" data-focus-id="input-mp-offer" placeholder="Guest: Paste Host SKM1:... offer code" style="flex:1;min-width:140px;background:rgba(3,10,20,0.85);color:var(--text-main);border:1px solid rgba(255,255,255,0.2);border-radius:6px;padding:6px 8px;font-family:var(--font-mono);font-size:11px" />
              <button type="button" class="btn selected" data-mp-join-offer data-focus-id="btn-mp-join-code">JOIN CODE</button>
            </div>
            ${
              st.manualAnswerCode
                ? `<textarea class="mp-code-box" readonly id="bp-mp-answer-out" data-focus-id="out-mp-answer">${escapeHtml(st.manualAnswerCode)}</textarea>`
                : ''
            }
          </div>
          </div>
        </section>
      </div>
    `;
  }

  private renderAtprotoTab(): string {
    const activeMap = getMapById(this.selection.mapId);
    const dailyMap = this.dailyRoute ? getMapById(this.dailyRoute.mapId) : null;
    const td = this.tribeDraft;
    const activeGlyph = this.activeTribe ? getTribeEmblemGlyph(this.activeTribe.emblem) : '';

    return `
      ${
        this.dailyRoute && dailyMap
          ? `<div class="daily-card">
               <div>
                 <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--amber);font-weight:800;letter-spacing:0.1em">TODAY'S DRAND DAILY ROUTE · ${escapeHtml(this.dailyRoute.dateKey)} (${this.dailyRoute.source === 'drand' ? `BEACON #${this.dailyRoute.round}` : 'OFFLINE SEED'})</div>
                 <div style="font-family:var(--font-mono);font-size:14px;font-weight:800;margin-top:3px">${escapeHtml(dailyMap.name)} · ${ARMOR_CLASSES[this.dailyRoute.armorClass].name.toUpperCase()} + ${PACK_LABELS[this.dailyRoute.pack].name.toUpperCase()}</div>
               </div>
               <button type="button" class="btn primary" data-race-daily data-focus-id="btn-race-daily">RACE DAILY ROUTE</button>
             </div>`
          : ''
      }

      <div class="modal-grid two-col">
        <section class="card">
          <h2>ATProto Route Leaderboard (${escapeHtml(activeMap.name)})</h2>
          <div class="btn-row" style="margin-bottom:8px">
            <button type="button" class="btn" data-lb-refresh data-focus-id="btn-lb-refresh">Scan &amp; Verify ATProto Runs</button>
          </div>
          <p class="pack-desc" style="margin-top:0">${escapeHtml(this.leaderboardStatus)}</p>
          ${
            this.leaderboardEntries.length > 0
              ? `<div class="lb-table">
                  ${this.leaderboardEntries
                    .slice(0, 6)
                    .map(
                      (e, idx) => `
                    <div class="lb-row">
                      <span><strong>#${idx + 1}</strong> ${escapeHtml(e.handle.slice(0, 20))} · <strong>${formatTimeMs(e.record.timeMs)}</strong> (${e.record.medal.toUpperCase()})</span>
                      <span class="btn-row" style="gap:5px;align-items:center">
                        ${e.verified === 'verified' ? '<span class="lb-sim-ok">SIM ✓</span>' : '<span class="lb-sim-bad">UNVERIFIED</span>'}
                        <button type="button" class="btn" style="padding:3px 7px;font-size:10px" data-race-ghost-idx="${idx}" data-focus-id="lb-ghost-${idx}">RACE GHOST</button>
                      </span>
                    </div>`,
                    )
                    .join('')}
                 </div>`
              : ''
          }
        </section>

        <section class="card">
          <h2>Bluesky Identity (ATProto OAuth 2.1)</h2>
          ${
            this.atprotoHandle
              ? `<p class="pack-desc" style="margin-top:0;color:var(--emerald)">Signed in as <strong>@${escapeHtml(this.atprotoHandle)}</strong></p>
                 <div class="btn-row" style="margin-top:10px">
                   <button type="button" class="btn" data-at-signout data-focus-id="btn-at-signout">Sign Out</button>
                 </div>`
              : `<label class="field">
                   Bluesky Handle
                   <input type="text" id="bp-at-handle" placeholder="you.bsky.social" autocomplete="username" data-focus-id="input-at-handle" />
                 </label>
                 <div class="btn-row">
                   <button type="button" class="btn primary" data-at-signin data-focus-id="btn-at-signin">Sign in with Bluesky</button>
                 </div>`
          }
          <p class="pack-desc">Publish SIM-verified Time Trials (<code>blueplate.route</code>), custom maps (<code>blueplate.map</code>), and sovereign Clans (<code>blueplate.tribe</code>) on your own PDS.</p>
        </section>
      </div>

      <section class="card" style="margin-top:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <h2 style="margin:0">ATProto Tribes &amp; Clans (com.mike10010100.blueplate.tribe)</h2>
          ${
            this.activeTribe
              ? `<span class="lb-sim-ok" style="font-size:11px;padding:3px 8px">ACTIVE: ${activeGlyph} [${escapeHtml(this.activeTribe.tag)}] ${escapeHtml(this.activeTribe.name)}</span>`
              : '<span class="pack-desc" style="margin:0">No [TAG] equipped</span>'
          }
        </div>
        <div class="field-pair" style="grid-template-columns:110px 1fr 1.3fr">
          <label class="field">
            Tag [2-5]
            <input type="text" id="bp-tribe-tag" value="${escapeHtml(td.tag)}" maxlength="5" data-focus-id="input-tribe-tag" />
          </label>
          <label class="field">
            Tribe Name
            <input type="text" id="bp-tribe-name" value="${escapeHtml(td.name)}" maxlength="48" data-focus-id="input-tribe-name" />
          </label>
          <label class="field">
            Tribe Motto
            <input type="text" id="bp-tribe-motto" value="${escapeHtml(td.motto)}" maxlength="120" data-focus-id="input-tribe-motto" />
          </label>
        </div>
        <div class="btn-row" style="margin-bottom:8px;align-items:center">
          ${TRIBE_EMBLEMS.map(
            (em) =>
              `<button type="button" class="btn${td.emblem === em.id ? ' selected' : ''}" style="padding:4px 8px;font-size:11px" data-tribe-emblem="${em.id}" data-focus-id="tribe-emblem-${em.id}">${em.glyph} ${em.label}</button>`,
          ).join('')}
        </div>
        <div class="btn-row" style="margin-bottom:6px">
          <button type="button" class="btn primary" style="padding:5px 10px;font-size:11px" data-tribe-equip data-focus-id="btn-tribe-equip">EQUIP [${escapeHtml(td.tag)}]</button>
          ${this.activeTribe ? '<button type="button" class="btn" style="padding:5px 9px;font-size:11px" data-tribe-clear data-focus-id="btn-tribe-clear">CLEAR TAG</button>' : ''}
          <button type="button" class="btn selected" style="padding:5px 10px;font-size:11px" data-tribe-publish data-focus-id="btn-tribe-publish">PUBLISH TO PDS</button>
          <button type="button" class="btn" style="padding:5px 10px;font-size:11px" data-tribe-scrim data-focus-id="btn-tribe-scrim">POST SCRIM TO BLUESKY</button>
          <button type="button" class="btn" style="padding:5px 10px;font-size:11px" data-tribe-scan data-focus-id="btn-tribe-scan">BROWSE TRIBES</button>
        </div>
        <p class="pack-desc" style="margin:0;color:var(--emerald)">${escapeHtml(this.tribeStatus)}</p>
        ${
          this.communityTribes.length > 0
            ? `<div class="lb-table">
                ${this.communityTribes
                  .slice(0, 4)
                  .map(
                    (ct, idx) => `
                  <div class="lb-row">
                    <span><strong>${getTribeEmblemGlyph(ct.record.emblem)} [${escapeHtml(ct.record.tag)}] ${escapeHtml(ct.record.name)}</strong> · founder @${escapeHtml(ct.founderHandle.slice(0, 18))}</span>
                    <button type="button" class="btn primary" style="padding:3px 8px;font-size:10px" data-tribe-rep-idx="${idx}" data-focus-id="tribe-rep-${idx}">REP [${escapeHtml(ct.record.tag)}]</button>
                  </div>`,
                  )
                  .join('')}
               </div>`
            : ''
        }
      </section>
    `;
  }

  private renderDialogBody(explicitFocusId?: string): void {
    // Capture focus & scroll position BEFORE replacing DOM so controller D-Pad nav NEVER drops focus!
    const activeEl = document.activeElement as HTMLElement | null;
    const prevFocusId =
      explicitFocusId ??
      (activeEl && this.dialog.contains(activeEl)
        ? activeEl.closest<HTMLElement>('[data-focus-id]')?.getAttribute('data-focus-id')
        : null);
    const prevScrollTop = this.dialog.querySelector<HTMLElement>('.modal-shell')?.scrollTop ?? 0;

    const teamSz = this.selection.botsPerTeam;
    const modeLabels: Record<GameModeId, string> = {
      ctf: `${teamSz}v${teamSz} CTF`,
      tdm: `${teamSz}v${teamSz} TDM`,
      rabbit: 'RABBIT FFA',
      arena: 'HONOR ARENA',
      timetrial: 'TIME TRIAL',
      sandbox: 'SOLO DRONES',
    };
    const modeLabel = modeLabels[this.selection.mode];
    const activeMap = getMapById(this.selection.mapId);

    this.dialog.innerHTML = `
      <div class="modal-shell">
        <div class="modal-header">
          <div>
            <h1 class="brand-title" id="bp-menu-title">BLUEPLATE</h1>
            <p class="brand-sub">${escapeHtml(activeMap.name)} · ${escapeHtml(activeMap.subtitle)}</p>
          </div>
          <form method="dialog">
            <button class="btn primary" value="deploy" data-focus-id="btn-deploy">PLAY · ${modeLabel}</button>
          </form>
        </div>

        <div class="modal-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${this.activeTab === 'play' ? 'true' : 'false'}" class="btn${this.activeTab === 'play' ? ' selected' : ''}" data-menu-tab="play" data-focus-id="tab-play">PLAY &amp; LOADOUT</button>
          <button type="button" role="tab" aria-selected="${this.activeTab === 'multiplayer' ? 'true' : 'false'}" class="btn${this.activeTab === 'multiplayer' ? ' selected' : ''}" data-menu-tab="multiplayer" data-focus-id="tab-multiplayer">MULTIPLAYER${this.netStatus.role !== 'idle' ? ' ●' : ''}</button>
          <button type="button" role="tab" aria-selected="${this.activeTab === 'forge' ? 'true' : 'false'}" class="btn${this.activeTab === 'forge' ? ' selected' : ''}" data-menu-tab="forge" data-focus-id="tab-forge">MAP FORGE</button>
          <button type="button" role="tab" aria-selected="${this.activeTab === 'controller' ? 'true' : 'false'}" class="btn${this.activeTab === 'controller' ? ' selected' : ''}" data-menu-tab="controller" data-focus-id="tab-controller">CONTROLLER</button>
          <button type="button" role="tab" aria-selected="${this.activeTab === 'atproto' ? 'true' : 'false'}" class="btn${this.activeTab === 'atproto' ? ' selected' : ''}" data-menu-tab="atproto" data-focus-id="tab-atproto">ATPROTO</button>
        </div>

        ${
          this.activeTab === 'play'
            ? this.renderPlayTab()
            : this.activeTab === 'multiplayer'
              ? this.renderMultiplayerTab()
              : this.activeTab === 'forge'
                ? this.renderMapForgeTab()
                : this.activeTab === 'controller'
                  ? this.renderControllerTab()
                  : this.renderAtprotoTab()
        }

        <div class="modal-footer">
          <span class="brand-sub">KB: WASD + Space Jet UP + Shift Downjet + RMB/Z Ski · Pad: L2 Jet + L1 Downjet + L3 Auto-Ski + R2 Fire</span>
          <form method="dialog" class="btn-row">
            <button class="btn" value="restart" data-focus-id="btn-restart">RESTART MATCH</button>
            <button class="btn primary" value="deploy" data-focus-id="btn-play-footer">DROP IN</button>
          </form>
        </div>
      </div>
    `;

    this.bindDialogEvents();

    // Restore scroll + keyboard/controller focus cleanly!
    const shell = this.dialog.querySelector<HTMLElement>('.modal-shell');
    if (shell) shell.scrollTop = prevScrollTop;

    if (this.dialog.open) {
      const target =
        (prevFocusId
          ? this.dialog.querySelector<HTMLElement>(`[data-focus-id="${prevFocusId}"]`)
          : null) ??
        this.dialog.querySelector<HTMLElement>(`[data-focus-id="tab-${this.activeTab}"]`) ??
        this.dialog.querySelector<HTMLElement>('[data-focus-id="btn-deploy"]');
      target?.focus({ preventScroll: true });
    }
  }

  private bindDialogEvents(): void {
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-menu-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stopRemapCapture();
        const t = btn.dataset.menuTab;
        this.activeTab =
          t === 'multiplayer' || t === 'forge' || t === 'controller' || t === 'atproto'
            ? t
            : 'play';
        this.renderDialogBody(`tab-${this.activeTab}`);
      });
    });

    // Bind live Map Forge 2D Topographic Sculpting Canvas & Controls
    const forgeCanvas = this.dialog.querySelector<HTMLCanvasElement>('#bp-forge-canvas');
    if (forgeCanvas) {
      bindMapForgeCanvas(
        forgeCanvas,
        () => this.forgeData,
        () => ({
          tool: this.forgeTool,
          radiusCells: this.forgeBrushRadius,
          mirrorCtf: this.forgeMirrorCtf,
        }),
        () => {
          this.forgeStatus = `Sculpted "${this.forgeData.title}" (${this.forgeData.structures.length} prop(s)) — ready to TEST SKI!`;
        },
      );
    }

    this.dialog
      .querySelector<HTMLInputElement>('#bp-forge-title')
      ?.addEventListener('input', (e) => {
        this.forgeData.title = (e.target as HTMLInputElement).value.slice(0, 48);
      });
    const forgeRadEl = this.dialog.querySelector<HTMLInputElement>('[data-forge-radius]');
    if (forgeRadEl) {
      const onForgeRad = () => {
        this.forgeBrushRadius = Number(forgeRadEl.value);
        const lbl = this.dialog.querySelector<HTMLElement>('[data-slider-val="forgeBrushRadius"]');
        if (lbl) lbl.textContent = `Brush Size (${this.forgeBrushRadius.toFixed(1)} cells)`;
      };
      forgeRadEl.addEventListener('input', onForgeRad);
      forgeRadEl.addEventListener('change', onForgeRad);
    }
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-forge-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.forgeTool = btn.dataset.forgeTool as ForgeBrushTool;
        this.renderDialogBody(btn.dataset.focusId);
      });
    });
    this.dialog.querySelector('[data-forge-mirror]')?.addEventListener('click', () => {
      this.forgeMirrorCtf = !this.forgeMirrorCtf;
      this.renderDialogBody('forge-mirror');
    });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-forge-biome]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.forgeData.biome = btn.dataset.forgeBiome as BiomeKind;
        this.renderDialogBody(btn.dataset.focusId);
      });
    });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-forge-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.forgePreset as ForgePresetId;
        this.forgeData = createForgeTemplate(preset, this.forgeData.biome);
        this.forgeStatus = `Loaded preset "${this.forgeData.title}"`;
        this.renderDialogBody(btn.dataset.focusId);
      });
    });
    this.dialog.querySelector('[data-forge-clear-structs]')?.addEventListener('click', () => {
      this.forgeData.structures = [];
      this.forgeStatus = 'Cleared custom spires & arches.';
      this.renderDialogBody('forge-clear-structs');
    });
    this.dialog.querySelector('[data-forge-test]')?.addEventListener('click', () => {
      this.callbacks.onTestForgeMap(this.forgeData);
    });
    this.dialog.querySelector('[data-forge-export]')?.addEventListener('click', async () => {
      try {
        const code = await this.callbacks.onExportForgeMap(this.forgeData);
        this.forgeExportCode = code;
        this.forgeStatus = `Exported BPM1: code (${code.length} chars) & saved locally!`;
      } catch (err) {
        this.forgeStatus = err instanceof Error ? err.message : 'Export failed';
      }
      this.renderDialogBody('btn-forge-export');
    });
    this.dialog.querySelector('[data-forge-import]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-forge-code-in');
      const code = inp?.value.trim() ?? '';
      if (!code) return;
      try {
        this.forgeData = await this.callbacks.onImportForgeMap(code);
        this.forgeExportCode = code;
        this.forgeStatus = `Imported "${this.forgeData.title}" (${this.forgeData.biome.toUpperCase()})!`;
      } catch (err) {
        this.forgeStatus = err instanceof Error ? err.message : 'Invalid BPM1 code';
      }
      this.renderDialogBody('btn-forge-import');
    });
    this.dialog.querySelector('[data-forge-publish]')?.addEventListener('click', async () => {
      this.forgeStatus = 'Publishing custom map to your ATProto PDS...';
      this.renderDialogBody('btn-forge-publish');
      try {
        const uri = await this.callbacks.onPublishForgeMap(this.forgeData);
        this.forgeStatus = `Published to PDS! (${uri.split('/').pop() ?? ''})`;
      } catch (err) {
        this.forgeStatus = err instanceof Error ? err.message : 'PDS publish failed';
      }
      this.renderDialogBody('btn-forge-publish');
    });
    this.dialog.querySelector('[data-forge-scan]')?.addEventListener('click', async () => {
      this.forgeStatus = 'Scanning Bluesky Relay for community Map Forge arenas...';
      this.renderDialogBody('btn-forge-scan');
      try {
        this.communityMaps = await this.callbacks.onScanCommunityMaps();
        this.forgeStatus =
          this.communityMaps.length > 0
            ? `Found ${this.communityMaps.length} community ATProto map(s)!`
            : 'No community maps published yet — publish the very first arena!';
      } catch (err) {
        this.forgeStatus = err instanceof Error ? err.message : 'Community scan failed';
      }
      this.renderDialogBody('btn-forge-scan');
    });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-forge-load-comm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.forgeLoadComm);
        const cm = this.communityMaps[idx];
        if (!cm) return;
        try {
          this.forgeData = await this.callbacks.onImportForgeMap(cm.bpmCode);
          this.forgeExportCode = cm.bpmCode;
          this.forgeStatus = `Loaded "${cm.title}" by @${cm.handle} — click TEST SKI MAP!`;
          this.renderDialogBody('btn-forge-test');
        } catch (err) {
          this.forgeStatus = err instanceof Error ? err.message : 'Failed to decode community map';
          this.renderDialogBody('btn-forge-scan');
        }
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.class as ArmorClassId;
        const spec = ARMOR_CLASSES[id];
        this.selection.armorClass = id;
        this.selection.pack = spec.defaultPack;
        this.selection.weapons = [...spec.defaultWeapons];
        this.renderDialogBody(`class-${id}`);
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-pack]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.pack as PackId;
        this.selection.pack = pid;
        this.renderDialogBody(`pack-${pid}`);
      });
    });

    this.dialog.querySelectorAll<HTMLSelectElement>('[data-wep-slot]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const slot = Number(sel.dataset.wepSlot) as 0 | 1;
        this.selection.weapons[slot] = sel.value as WeaponId;
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-map]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.map as MapId;
        this.selection.mapId = id;
        this.renderDialogBody(`map-${id}`);
      });
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.mode as GameModeId;
        this.selection.mode = m;
        this.renderDialogBody(`mode-${m}`);
      });
    });

    this.dialog.querySelector('[data-race-daily]')?.addEventListener('click', () => {
      this.callbacks.onRaceDailyRoute();
    });

    this.dialog.querySelector('[data-lb-refresh]')?.addEventListener('click', async () => {
      this.leaderboardStatus = 'Scanning Bluesky Relay & verifying BP2 proofs in Web Worker...';
      this.renderDialogBody('btn-lb-refresh');
      try {
        const list = await this.callbacks.onRefreshLeaderboard(this.selection.mapId);
        this.leaderboardEntries = list;
        this.leaderboardStatus =
          list.length > 0
            ? `Loaded ${list.length} run(s) (${list.filter((e) => e.verified === 'verified').length} SIM ✓ verified)`
            : 'No runs recorded for this map yet — set the first Time Trial PB!';
      } catch (err) {
        this.leaderboardStatus = err instanceof Error ? err.message : 'Leaderboard scan failed';
      }
      this.renderDialogBody('btn-lb-refresh');
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-race-ghost-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.raceGhostIdx);
        const entry = this.leaderboardEntries[idx];
        if (!entry) return;
        await this.callbacks.onRaceLeaderboardGhost(entry);
      });
    });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-bot-diff]')
      ?.addEventListener('change', (e) => {
        this.selection.botDifficulty = (e.target as HTMLSelectElement).value as BotDifficulty;
      });

    this.dialog.querySelector('[data-toggle-cam]')?.addEventListener('click', () => {
      this.selection.thirdPerson = !this.selection.thirdPerson;
      this.renderDialogBody('toggle-cam');
    });

    this.dialog.querySelector('[data-toggle-mute]')?.addEventListener('click', () => {
      this.selection.muted = !this.selection.muted;
      this.renderDialogBody('toggle-mute');
    });

    this.dialog.querySelector('[data-toggle-kb-preset]')?.addEventListener('click', () => {
      const cur = this.callbacks.getBindings();
      const next = applyKeyboardPreset(
        cur,
        cur.rmbAction === 'ski' ? 'classic-tribes' : 'modern-wasd',
      );
      this.callbacks.onUpdateBindings(next);
      this.renderDialogBody('toggle-kb-preset');
    });

    this.dialog.querySelector('[data-toggle-baseplay]')?.addEventListener('click', () => {
      this.selection.basePlayEnabled = !this.selection.basePlayEnabled;
      this.renderDialogBody('toggle-baseplay');
    });

    this.dialog.querySelector('[data-at-signin]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-at-handle');
      const handle = inp?.value.trim() ?? '';
      if (!handle) {
        this.skyMatchStatus = 'Enter your Bluesky handle first (e.g. alice.bsky.social)';
        this.renderDialogBody('input-at-handle');
        return;
      }
      this.skyMatchStatus = `Redirecting to ATProto OAuth for @${handle}...`;
      this.renderDialogBody('btn-at-signin');
      try {
        await this.callbacks.onAtprotoSignIn(handle);
      } catch (err) {
        this.skyMatchStatus = err instanceof Error ? err.message : 'ATProto sign-in failed';
        this.renderDialogBody('btn-at-signin');
      }
    });

    this.dialog.querySelector('[data-at-signout]')?.addEventListener('click', async () => {
      await this.callbacks.onAtprotoSignOut();
      this.atprotoHandle = null;
      this.skyMatchStatus = 'Signed out of ATProto session.';
      this.renderDialogBody('tab-atproto');
    });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-mp-region]')
      ?.addEventListener('change', (e) => {
        this.mpRegion = (e.target as HTMLSelectElement).value;
      });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-mp-visibility]')
      ?.addEventListener('change', (e) => {
        this.mpVisibility = (e.target as HTMLSelectElement).value as LobbyVisibility;
      });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-mp-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mpOnlyFollowed = btn.dataset.mpFilter === 'following';
        this.renderDialogBody(btn.dataset.focusId);
      });
    });

    this.dialog.querySelector('[data-mp-quickplay]')?.addEventListener('click', async () => {
      this.mpInviteFeedback = 'Searching open rooms (3s DID auto-merge if hosting)...';
      this.renderDialogBody('btn-mp-quickplay');
      try {
        this.mpInviteFeedback = await this.callbacks.onQuickPlay({ region: this.mpRegion });
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Quick Play failed';
      }
      this.renderDialogBody('btn-mp-quickplay');
    });

    this.dialog.querySelector('[data-mp-host]')?.addEventListener('click', async () => {
      this.mpInviteFeedback = 'Publishing live SkyMatch room to ATProto PDS...';
      this.renderDialogBody('btn-mp-host');
      try {
        await this.callbacks.onHostAtprotoRoom({
          visibility: this.mpVisibility,
          region: this.mpRegion,
        });
        this.mpInviteFeedback = 'Live room published on ATProto Jetstream! Drop in or post invite.';
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Hosting failed';
      }
      this.renderDialogBody('btn-mp-host');
    });

    this.dialog.querySelector('[data-mp-copy-invite]')?.addEventListener('click', async () => {
      if (!this.netStatus.inviteUrl) return;
      try {
        await navigator.clipboard.writeText(this.netStatus.inviteUrl);
        this.mpInviteFeedback = 'Copied #match=at://... invite URL to clipboard!';
      } catch {
        this.mpInviteFeedback = this.netStatus.inviteUrl;
      }
      this.renderDialogBody('btn-mp-copy');
    });

    this.dialog.querySelector('[data-mp-post-bsky]')?.addEventListener('click', async () => {
      this.mpInviteFeedback = 'Posting live match invite to Bluesky...';
      this.renderDialogBody('btn-mp-bsky');
      try {
        await this.callbacks.onPostMatchToBluesky();
        this.mpInviteFeedback = 'Posted live match invite link on Bluesky!';
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Bluesky post failed';
      }
      this.renderDialogBody('btn-mp-bsky');
    });

    this.dialog.querySelector('[data-mp-leave]')?.addEventListener('click', async () => {
      await this.callbacks.onLeaveMultiplayer();
      this.mpInviteFeedback = 'Left multiplayer session (returned to offline skirmish).';
      this.renderDialogBody('tab-multiplayer');
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-mp-join-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.mpJoinIdx);
        const target = this.discoveredLobbies[idx];
        if (!target) return;
        this.mpInviteFeedback =
          target.record.transport === 'dedicated-ws'
            ? `Connecting to Dedicated 16v16 Server (${target.record.serverUrl ?? target.record.hostHandle})...`
            : `Joining @${target.record.hostHandle} via WebRTC Jetstream...`;
        this.renderDialogBody(`mp-join-${idx}`);
        try {
          await this.callbacks.onJoinLobbyEntry(target);
          this.mpInviteFeedback = `Connected to ${target.record.title || target.record.hostHandle}!`;
        } catch (err) {
          this.mpInviteFeedback = err instanceof Error ? err.message : 'Join failed';
        }
        this.renderDialogBody('tab-multiplayer');
      });
    });

    this.dialog.querySelector<HTMLInputElement>('#bp-mp-ws-in')?.addEventListener('input', (e) => {
      this.mpDedicatedUrlInput = (e.target as HTMLInputElement).value;
    });

    this.dialog.querySelector('[data-mp-join-ws]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-mp-ws-in');
      const wsUrl = (inp?.value ?? this.mpDedicatedUrlInput).trim();
      this.mpDedicatedUrlInput = wsUrl;
      if (!wsUrl) return;
      this.mpInviteFeedback = `Connecting to Dedicated 16v16 Server (${wsUrl})...`;
      this.renderDialogBody('btn-mp-join-ws');
      try {
        await this.callbacks.onJoinDedicatedServer(wsUrl);
        this.mpInviteFeedback = `Connected to Dedicated 16v16 Server! Click DROP IN to ski.`;
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Dedicated connect failed';
      }
      this.renderDialogBody('btn-mp-join-ws');
    });

    // Phase 6: Sovereign ATProto Tribes / Clans handlers
    const readTribeInputs = (): TribeDraft => {
      const tag =
        this.dialog.querySelector<HTMLInputElement>('#bp-tribe-tag')?.value ?? this.tribeDraft.tag;
      const name =
        this.dialog.querySelector<HTMLInputElement>('#bp-tribe-name')?.value ??
        this.tribeDraft.name;
      const motto =
        this.dialog.querySelector<HTMLInputElement>('#bp-tribe-motto')?.value ??
        this.tribeDraft.motto;
      this.tribeDraft = normalizeTribeDraft({ ...this.tribeDraft, tag, name, motto });
      return this.tribeDraft;
    };

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-tribe-emblem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        readTribeInputs();
        this.tribeDraft.emblem = btn.dataset.tribeEmblem as TribeEmblemId;
        this.renderDialogBody(`tribe-emblem-${this.tribeDraft.emblem}`);
      });
    });

    this.dialog.querySelector('[data-tribe-equip]')?.addEventListener('click', () => {
      const clean = readTribeInputs();
      this.activeTribe = clean;
      this.callbacks.onEquipTribe(clean);
      this.tribeStatus = `Equipped [${clean.tag}] ${clean.name} — live on your callsign!`;
      this.renderDialogBody('btn-tribe-equip');
    });

    this.dialog.querySelector('[data-tribe-clear]')?.addEventListener('click', () => {
      this.activeTribe = null;
      this.callbacks.onEquipTribe(null);
      this.tribeStatus = 'Cleared active Tribe tag.';
      this.renderDialogBody('btn-tribe-equip');
    });

    this.dialog.querySelector('[data-tribe-publish]')?.addEventListener('click', async () => {
      const clean = readTribeInputs();
      this.tribeStatus = `Publishing [${clean.tag}] ${clean.name} to your ATProto PDS...`;
      this.renderDialogBody('btn-tribe-publish');
      try {
        const uri = await this.callbacks.onPublishTribe(clean);
        this.publishedTribeUri = uri;
        this.activeTribe = clean;
        this.tribeStatus = `Published sovereign Tribe to PDS! (${uri.slice(0, 36)}...)`;
      } catch (err) {
        this.tribeStatus = err instanceof Error ? err.message : 'Tribe PDS publish failed';
      }
      this.renderDialogBody('btn-tribe-publish');
    });

    this.dialog.querySelector('[data-tribe-scrim]')?.addEventListener('click', async () => {
      const clean = readTribeInputs();
      this.tribeStatus = 'Posting Tribe scrimmage challenge on Bluesky...';
      this.renderDialogBody('btn-tribe-scrim');
      try {
        await this.callbacks.onPostTribeScrim(clean, this.publishedTribeUri);
        this.tribeStatus = `Posted [${clean.tag}] scrimmage challenge to Bluesky!`;
      } catch (err) {
        this.tribeStatus = err instanceof Error ? err.message : 'Bluesky scrim post failed';
      }
      this.renderDialogBody('btn-tribe-scrim');
    });

    this.dialog.querySelector('[data-tribe-scan]')?.addEventListener('click', async () => {
      this.tribeStatus = 'Scanning Bluesky Relay for community BLUEPLATE Tribes...';
      this.renderDialogBody('btn-tribe-scan');
      try {
        const list = await this.callbacks.onScanCommunityTribes();
        this.communityTribes = list;
        this.tribeStatus =
          list.length > 0
            ? `Found ${list.length} community Tribe(s) on ATProto!`
            : 'No community Tribes found on Relay yet — publish the first one!';
      } catch (err) {
        this.tribeStatus = err instanceof Error ? err.message : 'Tribe scan failed';
      }
      this.renderDialogBody('btn-tribe-scan');
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-tribe-rep-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.tribeRepIdx);
        const ct = this.communityTribes[idx];
        if (!ct) return;
        this.tribeDraft = normalizeTribeDraft(ct.record);
        this.activeTribe = this.tribeDraft;
        this.publishedTribeUri = ct.uri;
        this.callbacks.onEquipTribe(this.tribeDraft);
        this.tribeStatus = `Now repping [${ct.record.tag}] ${ct.record.name}!`;
        this.renderDialogBody('btn-tribe-equip');
      });
    });

    this.dialog.querySelector('[data-mp-gen-offer]')?.addEventListener('click', async () => {
      this.mpInviteFeedback = 'Gathering WebRTC ICE candidates for SKM1: offer...';
      this.renderDialogBody('btn-mp-gen-offer');
      try {
        await this.callbacks.onCreateManualOffer();
        this.mpInviteFeedback = 'SKM1: offer ready — send to guest and paste their SKMA1: answer!';
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Offer generation failed';
      }
      this.renderDialogBody('btn-mp-gen-offer');
    });

    this.dialog.querySelector('[data-mp-accept-answer]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-mp-answer-in');
      const code = inp?.value.trim() ?? '';
      if (!code) return;
      try {
        await this.callbacks.onAcceptManualAnswer(code);
        this.mpInviteFeedback = 'Accepted guest SKMA1: answer — opening direct WebRTC link!';
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Answer rejected';
      }
      this.renderDialogBody('btn-mp-gen-offer');
    });

    this.dialog.querySelector('[data-mp-join-offer]')?.addEventListener('click', async () => {
      const inp = this.dialog.querySelector<HTMLInputElement>('#bp-mp-offer-in');
      const code = inp?.value.trim() ?? '';
      if (!code) return;
      this.mpInviteFeedback = 'Processing SKM1: offer & generating SKMA1: answer...';
      this.renderDialogBody('btn-mp-join-code');
      try {
        await this.callbacks.onJoinManualOffer(code);
        this.mpInviteFeedback = 'SKMA1: answer ready — send it back to the host to connect!';
      } catch (err) {
        this.mpInviteFeedback = err instanceof Error ? err.message : 'Offer decode failed';
      }
      this.renderDialogBody('btn-mp-join-code');
    });

    this.dialog.querySelector('[data-skymatch-scan]')?.addEventListener('click', async () => {
      this.skyMatchStatus = 'Scanning Bluesky Relay for live BLUEPLATE SkyMatch lobbies...';
      this.renderDialogBody('btn-skymatch-scan');
      try {
        const list = await this.callbacks.onRefreshSkyMatch({
          onlyFollowed: this.mpOnlyFollowed,
          region: this.mpRegion,
        });
        this.discoveredLobbies = list;
        this.skyMatchStatus =
          list.length > 0
            ? `Found ${list.length} live ATProto room(s)!`
            : 'No public ATProto rooms live right now — click QUICK PLAY or HOST ROOM!';
      } catch (err) {
        this.skyMatchStatus = err instanceof Error ? err.message : 'Relay scan failed';
      }
      this.renderDialogBody('btn-skymatch-scan');
    });

    // Controller & DualSense Lab bindings
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-gp-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.dataset.gpPreset as GamepadPresetId;
        const next = applyGamepadPreset(this.callbacks.getBindings(), presetId);
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody(`gp-preset-${presetId}`);
      });
    });

    this.dialog.querySelector('[data-gp-reset]')?.addEventListener('click', () => {
      this.callbacks.onUpdateBindings(createDefaultBindings());
      this.renderDialogBody('gp-reset');
    });

    this.dialog.querySelectorAll<HTMLInputElement>('[data-gp-slider]').forEach((sl) => {
      const applySlider = () => {
        const key = sl.dataset.gpSlider as
          | 'lookSensitivity'
          | 'gamepadDeadzone'
          | 'hapticsIntensity'
          | 'triggerResistanceIntensity';
        const val = Number(sl.value);
        const next = cloneBindings(this.callbacks.getBindings());
        next[key] = val;
        this.callbacks.onUpdateBindings(next);
        // Update slider label IN-PLACE (zero full-dialog DOM teardown or focus loss!)
        const lbl = this.dialog.querySelector<HTMLElement>(`[data-slider-val="${key}"]`);
        if (lbl) {
          if (key === 'lookSensitivity') {
            lbl.textContent = `Right-Stick Aim Sens (${val.toFixed(2)}×)`;
          } else if (key === 'gamepadDeadzone') {
            lbl.textContent = `Stick Deadzone (${Math.round(val * 100)}%)`;
          } else if (key === 'hapticsIntensity') {
            lbl.textContent = `Body Rumble (${Math.round(val * 100)}%)`;
          } else {
            lbl.textContent = `Adaptive Triggers (${Math.round(val * 100)}%)`;
          }
        }
      };
      sl.addEventListener('input', applySlider);
      sl.addEventListener('change', applySlider);
    });

    this.dialog.querySelectorAll<HTMLButtonElement>('[data-gp-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.gpToggle as
          | 'invertY'
          | 'southpawSticks'
          | 'hapticsEnabled'
          | 'controllerAimAssist'
          | 'autoSkiOnSpawn';
        const next = cloneBindings(this.callbacks.getBindings());
        next[key] = !next[key];
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody(btn.dataset.focusId);
      });
    });

    this.dialog
      .querySelector<HTMLSelectElement>('[data-gp-glyphs]')
      ?.addEventListener('change', (e) => {
        const next = cloneBindings(this.callbacks.getBindings());
        next.buttonPromptStyle = (e.target as HTMLSelectElement).value as ButtonPromptStyle;
        this.callbacks.onUpdateBindings(next);
        this.renderDialogBody('select-glyphs');
      });

    this.dialog.querySelector('[data-ds-connect]')?.addEventListener('click', async () => {
      await this.callbacks.onConnectDualSense();
      this.renderDialogBody('btn-ds-connect');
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
