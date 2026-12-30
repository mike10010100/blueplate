import '@mike10010100/skygame-input/nav.css';
import './styles/main.css';
import { parseAtUri } from '@mike10010100/skymatch';
import { SoundEngine } from './audio/soundEngine';
import { ARMOR_CLASSES } from './content/loadouts';
import { ALL_MAPS, getMapById, setActiveCustomMap } from './content/maps';
import { GamepadUiNavigator } from './input/gamepadNav';
import { HapticsEngine } from './input/haptics';
import { InputManager } from './input/inputManager';
import { BlueplateNetSession, type NetStatusView } from './net/netSession';
import { BlueplateRenderer } from './render/renderer';
import { buildMapDefinitionFromForge, type ForgeMapData } from './sim/customMap';
import { clamp, dist3, forwardFromYawPitch, len3, MS_TO_KMH, SIM_DT } from './sim/detMath';
import { verifyProofInWorker } from './sim/replayVerifyWorker';
import {
  formatTimeMs,
  type GhostSample,
  TimeTrialController,
  type TimeTrialRunSummary,
} from './sim/timeTrial';
import type { GameModeId, MapDefinition, MapId, VehicleKind } from './sim/types';
import { GameWorld } from './sim/world';
import { BlueplateAtprotoClient } from './storage/atprotoClient';
import {
  decodeForgeMapBPM1,
  fetchCommunityCustomMaps,
  loadLocalForgeMap,
  publishCustomMapToPds,
  saveLocalForgeMap,
} from './storage/atprotoMaps';
import {
  extractGhostUriFromLocationHash,
  fetchGhostByAtUri,
  fetchRouteLeaderboard,
  type LocalPbRecord,
  loadLocalPbs,
  packageFinishedRun,
  postRouteChallengeToBluesky,
  publishRouteToPds,
  type RouteLeaderboardEntry,
  saveLocalPb,
} from './storage/atprotoRoutes';
import {
  fetchCommunityTribes,
  formatTribeCallsign,
  loadActiveTribeLocal,
  postTribeScrimChallengeToBluesky,
  publishTribeToPds,
  saveActiveTribeLocal,
  type TribeDraft,
} from './storage/atprotoTribes';
import { type DailyRouteChallenge, fetchDrandDailyRoute } from './storage/drandDaily';
import { decodeGhostBP1, sampleGhostAtTime } from './storage/ghostCodec';
import { HudController, type MenuSelection, type TimeTrialHudSnapshot } from './ui/hud';
import { VgsController } from './ui/vgs';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud-root') as HTMLElement;
const overlayRoot = document.getElementById('overlay-root') as HTMLElement;

const atproto = new BlueplateAtprotoClient();
const sound = new SoundEngine();
const haptics = new HapticsEngine();
const vgs = new VgsController();

let currentSelection: MenuSelection = {
  mapId: 'katabatic-spire',
  mode: 'ctf',
  botsPerTeam: 5,
  botDifficulty: 'veteran',
  armorClass: 'light',
  pack: 'downjet',
  weapons: ['light_spinfusor', 'chaingun'],
  thirdPerson: false,
  muted: false,
  basePlayEnabled: true,
};

let activeTribe: TribeDraft | null = loadActiveTribeLocal();
function getLocalCallsign(): string {
  return formatTribeCallsign(atproto.getIdentity()?.handle ?? 'YOU', activeTribe);
}

let currentMap: MapDefinition = getMapById(currentSelection.mapId);
let world = createWorldFromSelection(currentSelection, currentMap, getLocalCallsign(), 20261227);
const renderer = new BlueplateRenderer(canvas, currentMap);
let nextVgsId = 1;

// Phase 3: Time Trial, Holographic Ghost, drand Daily Route & ATProto Publishing state
let timeTrial: TimeTrialController | null = null;
let activeGhostFrames: GhostSample[] = [];
let activeGhostLabel: string | null = null;
let activeGhostTimeMs: number | null = null;
let activeGhostGrabMs: number | null = null;
let dailyRoute: DailyRouteChallenge | null = null;
let activeDailySeed: string | undefined;
let activeDailyLabel: string | null = null;
let finishedRun: LocalPbRecord | null = null;
let finishedIsNewPb = false;
let verifyStatus: TimeTrialHudSnapshot['verifyStatus'] = 'idle';
let publishStatus: string | null = null;
let publishedUri: string | null = null;
let shareStatus: string | null = null;

function createWorldFromSelection(
  sel: MenuSelection,
  map: MapDefinition,
  handle: string,
  seed: number,
): GameWorld {
  return new GameWorld(
    {
      mode: sel.mode,
      botsPerTeam: sel.botsPerTeam,
      botDifficulty: sel.botDifficulty,
      seed,
      humanHandle: handle,
      humanClass: sel.armorClass,
      humanPack: sel.pack,
      humanWeapons: sel.weapons,
      basePlayEnabled: sel.basePlayEnabled,
    },
    map,
  );
}

// Phase 4: Live 60 Hz Multiplayer Session (SkyMatch WebRTC + Client Prediction + Reconciliation)
const net = new BlueplateNetSession(atproto, {
  getWorld: () => world,
  onGuestApplyMatchConfig: (cfg) => {
    const map = getMapById(cfg.mapId);
    if (map.id !== currentMap.id) {
      currentMap = map;
      renderer.loadMap(map);
    }
    const targetBotsPerTeam =
      cfg.botsPerTeam ??
      (cfg.players.length > 10 ? Math.min(16, Math.ceil(cfg.players.length / 2)) : 5);
    currentSelection = {
      ...currentSelection,
      mapId: cfg.mapId,
      mode: cfg.mode,
      botsPerTeam: targetBotsPerTeam,
      basePlayEnabled: cfg.basePlayEnabled ?? currentSelection.basePlayEnabled,
    };
    world = new GameWorld(
      {
        mode: cfg.mode,
        botsPerTeam: targetBotsPerTeam,
        botDifficulty: currentSelection.botDifficulty,
        seed: cfg.seed,
        humanHandle: getLocalCallsign(),
        humanClass: currentSelection.armorClass,
        humanPack: currentSelection.pack,
        humanWeapons: currentSelection.weapons,
        basePlayEnabled: currentSelection.basePlayEnabled,
        headlessDedicated: Boolean(cfg.dedicated),
      },
      currentMap,
    );
    world.localHumanId = cfg.yourPlayerId;
    // Align player slots & handles to exact Host / Dedicated 16v16 roster
    for (const meta of cfg.players) {
      const existing = world.getPlayerById(meta.id);
      if (existing) {
        existing.handle = meta.handle;
        existing.team = meta.team;
        existing.isBot = meta.isBot;
        existing.isHuman = !meta.isBot;
        world.setPlayerLoadout(meta.id, meta.armorClass, meta.pack, meta.weapons);
      }
    }
    const localPl = world.getHuman();
    if (localPl) {
      input.resetAutoSki();
      input.setLookAngles(localPl.yaw, localPl.pitch);
    }
    timeTrial = null;
    renderer.syncGhost(null);
    hud.syncSelection(currentSelection);
  },
  onRemoteSimEvents: (events) => {
    const h = world.getHuman();
    renderer.ingestEvents(events, h.id);
    hud.ingestEvents(events, world);
    haptics.ingestEvents(events, h, performance.now());
    dispatchSoundEvents(events, h);
  },
  onRemoteVgs: (msg) => {
    hud.pushVgsEntry({
      id: nextVgsId++,
      timeSec: world.timeSec,
      senderHandle: msg.senderHandle,
      team: msg.team,
      code: msg.code,
      text: msg.text,
      scope: msg.scope,
    });
    sound.playVgsCallout(msg.text, msg.code === 'VGS' ? 0.92 : 1.08);
  },
  onSessionStateChanged: (status) => {
    hud?.setNetStatus(status);
  },
});

async function loadLocalPbGhostForMap(mapId: MapId): Promise<void> {
  const pb = loadLocalPbs()[mapId];
  if (!pb) {
    activeGhostFrames = [];
    activeGhostLabel = null;
    activeGhostTimeMs = null;
    activeGhostGrabMs = null;
    return;
  }
  try {
    activeGhostFrames = await decodeGhostBP1(pb.ghost);
    activeGhostLabel = 'YOUR PB';
    activeGhostTimeMs = pb.timeMs;
    activeGhostGrabMs = pb.grabSplitMs;
  } catch {
    activeGhostFrames = [];
    activeGhostLabel = null;
    activeGhostTimeMs = null;
    activeGhostGrabMs = null;
  }
}

function startFreshMatch(opts?: {
  seed?: number;
  dailySeed?: string;
  dailyLabel?: string;
  preserveGhost?: boolean;
  forceReloadMap?: boolean;
}): void {
  const map = getMapById(currentSelection.mapId);
  if (opts?.forceReloadMap || map.id !== currentMap.id || map.id === 'custom') {
    currentMap = map;
    renderer.loadMap(map, Boolean(opts?.forceReloadMap || map.id === 'custom'));
  }
  const handle = getLocalCallsign();
  const seed = opts?.seed ?? 20261227;
  world = createWorldFromSelection(currentSelection, currentMap, handle, seed);
  const h = world.getHuman();
  input.resetAutoSki();
  input.resetZoom();
  input.setLookAngles(h.yaw, h.pitch);
  prevHumanGrounded = h.grounded;
  prevHumanVy = h.vel.y;
  prevHumanRegenActive = false;
  hud?.resetPodium();

  finishedRun = null;
  finishedIsNewPb = false;
  verifyStatus = 'idle';
  publishStatus = null;
  publishedUri = null;
  shareStatus = null;
  activeDailySeed = opts?.dailySeed;
  activeDailyLabel = opts?.dailyLabel ?? null;

  if (currentSelection.mode === 'timetrial' && net.getRole() === 'idle') {
    timeTrial = new TimeTrialController(currentMap, seed, activeDailySeed);
    if (!opts?.preserveGhost) {
      void loadLocalPbGhostForMap(currentMap.id);
    }
  } else {
    timeTrial = null;
    renderer.syncGhost(null);
  }

  if (net.getRole() === 'host') {
    net.hostBroadcastMatchConfig(world);
  }
}

function handleTimeTrialFinished(summary: TimeTrialRunSummary): void {
  verifyStatus = 'verifying';
  publishStatus = null;
  publishedUri = null;
  shareStatus = null;
  sound.playFlagEvent('cap');

  if (document.pointerLockElement) {
    document.exitPointerLock();
  }

  void packageFinishedRun(summary, world).then(async (packaged) => {
    finishedRun = packaged;
    finishedIsNewPb = saveLocalPb(packaged);
    if (finishedIsNewPb) {
      activeGhostFrames = [...summary.ghostFrames];
      activeGhostLabel = 'YOUR PB';
      activeGhostTimeMs = packaged.timeMs;
      activeGhostGrabMs = packaged.grabSplitMs;
    }

    const res = await verifyProofInWorker(packaged.inputProof);
    verifyStatus = res.valid ? 'verified' : 'invalid';
    if (res.valid) {
      sound.playBluePlateChime();
    }
  });
}

function triggerQuickVgs(code: 'VGS' | 'VGW'): void {
  const text = code === 'VGS' ? 'Shazbot!' : 'Woohoo!';
  const pitch = code === 'VGS' ? 0.92 : 1.15;
  const h = world.getHuman();
  hud.pushVgsEntry({
    id: nextVgsId++,
    timeSec: world.timeSec,
    senderHandle: h.handle,
    team: h.team,
    code,
    text,
    scope: 'global',
  });
  net.sendVgsBroadcast(code, text, 'global');
  sound.unlock();
  sound.playVgsCallout(text, pitch);
}

function toggleMenu(): void {
  if (hud.isMenuOpen()) {
    hud.closeMenu();
    input.setMenuOpen(false);
  } else {
    vgs.cancel();
    input.setMenuOpen(true);
    hud.openMenu();
    gamepadNav.syncSnapshot();
  }
}

function computeControllerAimSlowdown(w: GameWorld, yaw: number, pitch: number): number {
  const h = w.getHuman();
  if (!h.alive) return 1.0;
  const fwd = forwardFromYawPitch(yaw, pitch);
  const eyeX = h.pos.x;
  const eyeY = h.pos.y + 1.65;
  const eyeZ = h.pos.z;

  const minCos = Math.cos((6.5 * Math.PI) / 180);
  let bestDot = minCos;

  for (let i = 0; i < w.players.length; i++) {
    const t = w.players[i];
    if (!t.alive || t.id === h.id) continue;
    if (w.config.mode !== 'rabbit' && t.team === h.team) continue;
    const dx = t.pos.x - eyeX;
    const dy = t.pos.y + 1.1 - eyeY;
    const dz = t.pos.z - eyeZ;
    const d = len3(dx, dy, dz);
    if (d < 3 || d > 140) continue;
    const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d;
    if (dot > bestDot) bestDot = dot;
  }

  for (let i = 0; i < w.drones.length; i++) {
    const dr = w.drones[i];
    if (dr.hp <= 0) continue;
    const dx = dr.pos.x - eyeX;
    const dy = dr.pos.y - eyeY;
    const dz = dr.pos.z - eyeZ;
    const d = len3(dx, dy, dz);
    if (d < 3 || d > 140) continue;
    const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d;
    if (dot > bestDot) bestDot = dot;
  }

  if (bestDot <= minCos) return 1.0;
  const t = clamp((bestDot - minCos) / (1 - minCos), 0, 1);
  return 1.0 - t * 0.36;
}

const input = new InputManager(canvas, {
  onVgsKey: (key) => {
    const wasOpen = vgs.isOpen();
    const leaf = vgs.handleKey(key);
    if (leaf) {
      const h = world.getHuman();
      hud.pushVgsEntry({
        id: nextVgsId++,
        timeSec: world.timeSec,
        senderHandle: h.handle,
        team: h.team,
        code: leaf.code,
        text: leaf.text,
        scope: leaf.scope,
      });
      net.sendVgsBroadcast(leaf.code, leaf.text, leaf.scope);
      sound.playVgsCallout(leaf.text, leaf.pitch);
      return true;
    }
    return wasOpen || vgs.isOpen();
  },
  onQuickVgs: (code) => triggerQuickVgs(code),
  onToggleMenu: () => toggleMenu(),
  onToggleCamera: () => {
    renderer.thirdPerson = !renderer.thirdPerson;
    currentSelection.thirdPerson = renderer.thirdPerson;
  },
  onQuickRespawn: () => {
    if (net.getRole() === 'guest') return;
    if (currentSelection.mode === 'timetrial') {
      startFreshMatch({
        seed: timeTrial?.seed,
        dailySeed: activeDailySeed,
        dailyLabel: activeDailyLabel ?? undefined,
        preserveGhost: true,
      });
      return;
    }
    const h = world.getHuman();
    world.respawnPlayer(h);
    input.setLookAngles(h.yaw, h.pitch);
  },
  onPointerLockChange: () => {
    // HUD updates lock prompt automatically each frame
  },
});

const hud = new HudController(hudRoot, overlayRoot, currentSelection, {
  onApplyAndPlay: (sel, restartMatch) => {
    const mapChanged = sel.mapId !== currentSelection.mapId;
    const modeChanged =
      sel.mode !== currentSelection.mode ||
      sel.botDifficulty !== currentSelection.botDifficulty ||
      sel.basePlayEnabled !== currentSelection.basePlayEnabled;
    currentSelection = { ...sel, weapons: [...sel.weapons] };
    renderer.thirdPerson = sel.thirdPerson;
    sound.setMuted(sel.muted);
    sound.unlock();

    if (net.getRole() === 'guest') {
      // Guest updates loadout authoritatively via Host control channel
      world.setHumanLoadout(sel.armorClass, sel.pack, sel.weapons);
      net.sendLoadoutRequest(sel.armorClass, sel.pack, sel.weapons);
    } else if (restartMatch || modeChanged || mapChanged) {
      startFreshMatch();
    } else {
      world.setHumanLoadout(sel.armorClass, sel.pack, sel.weapons);
      net.sendLoadoutRequest(sel.armorClass, sel.pack, sel.weapons);
      if (input.isUsingGamepad() && input.getBindings().autoSkiOnSpawn) {
        input.resetAutoSki();
      }
    }
    input.setMenuOpen(false);
    input.requestPointerLock();
  },
  onAtprotoSignIn: async (handle) => {
    await atproto.signIn(handle);
  },
  onAtprotoSignOut: async () => {
    await net.leave();
    await atproto.signOut();
    world.getHuman().handle = 'YOU';
  },
  onRefreshSkyMatch: async (opts) => {
    return atproto.lobbyBrowser.refresh({
      gameId: 'blueplate',
      region: opts.region === 'global' ? 'all' : opts.region,
      onlyFollowed: opts.onlyFollowed,
      onlyOpenSlots: true,
    });
  },
  onHostAtprotoRoom: async (opts) => {
    if (currentSelection.mode === 'timetrial') {
      currentSelection.mode = 'ctf';
      hud.syncSelection(currentSelection);
      startFreshMatch();
    }
    await net.hostAtprotoRoom({
      mode: currentSelection.mode,
      mapId: currentSelection.mapId,
      visibility: opts.visibility,
      region: opts.region,
    });
  },
  onQuickPlay: async (opts) => {
    if (currentSelection.mode === 'timetrial') {
      currentSelection.mode = 'ctf';
      hud.syncSelection(currentSelection);
      startFreshMatch();
    }
    const res = await net.runQuickPlay({
      mode: currentSelection.mode,
      mapId: currentSelection.mapId,
      region: opts.region,
    });
    if (res.action === 'joined_existing') {
      return `Joined open lobby hosted by @${res.lobby?.record.hostHandle ?? 'peer'}!`;
    }
    if (res.action === 'merged_into_peer') {
      return `Auto-merged via DID tie-breaker into @${res.lobby?.record.hostHandle ?? 'peer'}!`;
    }
    return 'Hosting new Quick-Play room on ATProto Jetstream — waiting for challengers!';
  },
  onJoinAtprotoRoom: async (lobbyUri) => {
    await net.joinAtprotoRoom(lobbyUri);
  },
  onJoinLobbyEntry: async (lobby) => {
    if (lobby.record.transport === 'dedicated-ws' && lobby.record.serverUrl) {
      await net.joinDedicatedServer(lobby.record.serverUrl, {
        handle: atproto.getIdentity()?.handle ?? 'Pilot',
        tribeTag: activeTribe?.tag,
        armorClass: currentSelection.armorClass,
        pack: currentSelection.pack,
        weapons: currentSelection.weapons,
      });
      return;
    }
    await net.joinAtprotoRoom(lobby.uri);
  },
  onJoinDedicatedServer: async (wsUrl) => {
    await net.joinDedicatedServer(wsUrl, {
      handle: atproto.getIdentity()?.handle ?? 'Pilot',
      tribeTag: activeTribe?.tag,
      armorClass: currentSelection.armorClass,
      pack: currentSelection.pack,
      weapons: currentSelection.weapons,
    });
  },
  onEquipTribe: (draft) => {
    activeTribe = draft;
    saveActiveTribeLocal(draft);
    world.getHuman().handle = getLocalCallsign();
  },
  onPublishTribe: async (draft) => {
    const res = await publishTribeToPds(atproto, draft);
    activeTribe = draft;
    world.getHuman().handle = getLocalCallsign();
    return res.uri;
  },
  onPostTribeScrim: async (draft, tribeUri) => {
    await postTribeScrimChallengeToBluesky(atproto, {
      tribe: draft,
      tribeUri,
      inviteUrl: net.getStatus().inviteUrl,
      mapName: currentMap.name,
    });
  },
  onScanCommunityTribes: async () => {
    return fetchCommunityTribes();
  },
  onCreateManualOffer: async () => {
    if (currentSelection.mode === 'timetrial') {
      currentSelection.mode = 'ctf';
      hud.syncSelection(currentSelection);
      startFreshMatch();
    }
    return net.createManualOffer(currentSelection.mode, currentSelection.mapId);
  },
  onAcceptManualAnswer: async (code) => {
    await net.acceptManualAnswer(code);
  },
  onJoinManualOffer: async (code) => {
    return net.joinManualOffer(code);
  },
  onPostMatchToBluesky: async () => {
    await net.postInviteToBluesky();
  },
  onLeaveMultiplayer: async () => {
    await net.leave();
    startFreshMatch();
  },
  onRematch: () => {
    hud.resetPodium();
    startFreshMatch();
    input.requestPointerLock();
  },
  onNextMap: () => {
    hud.resetPodium();
    const curIdx = ALL_MAPS.findIndex((m) => m.id === currentSelection.mapId);
    const nextMap = ALL_MAPS[(curIdx + 1) % ALL_MAPS.length];
    currentSelection.mapId = nextMap.id;
    hud.syncSelection(currentSelection);
    startFreshMatch();
    input.requestPointerLock();
  },
  onRetryTimeTrial: () => {
    startFreshMatch({
      seed: timeTrial?.seed,
      dailySeed: activeDailySeed,
      dailyLabel: activeDailyLabel ?? undefined,
      preserveGhost: true,
    });
    input.requestPointerLock();
  },
  onPublishRoute: async () => {
    if (!finishedRun) return;
    publishStatus = 'Publishing verifiable route to your ATProto PDS...';
    try {
      const created = await publishRouteToPds(atproto, finishedRun);
      publishedUri = created.uri;
      publishStatus = `Published to PDS! (${created.rkey})`;
    } catch (err) {
      publishStatus = err instanceof Error ? err.message : 'PDS publish failed';
    }
  },
  onShareRouteBluesky: async () => {
    if (!finishedRun || !publishedUri) return;
    shareStatus = 'Posting challenge link to Bluesky...';
    try {
      await postRouteChallengeToBluesky(atproto, finishedRun, publishedUri);
      shareStatus = 'Posted ghost challenge on Bluesky!';
    } catch (err) {
      shareStatus = err instanceof Error ? err.message : 'Bluesky share failed';
    }
  },
  onRaceDailyRoute: () => {
    if (!dailyRoute) return;
    if (net.isMultiplayerActive()) {
      void net.leave();
    }
    const spec = ARMOR_CLASSES[dailyRoute.armorClass];
    currentSelection = {
      ...currentSelection,
      mapId: dailyRoute.mapId,
      mode: 'timetrial',
      armorClass: dailyRoute.armorClass,
      pack: dailyRoute.pack,
      weapons: [...spec.defaultWeapons],
    };
    hud.syncSelection(currentSelection);
    hud.closeMenu();
    input.setMenuOpen(false);
    startFreshMatch({
      seed: dailyRoute.seed,
      dailySeed: dailyRoute.dailySeed,
      dailyLabel: dailyRoute.dateKey,
    });
    input.requestPointerLock();
  },
  onRefreshLeaderboard: async (mapId) => {
    return fetchRouteLeaderboard(mapId);
  },
  onRaceLeaderboardGhost: async (entry: RouteLeaderboardEntry) => {
    try {
      if (net.isMultiplayerActive()) {
        await net.leave();
      }
      const frames = await decodeGhostBP1(entry.record.ghost);
      activeGhostFrames = frames;
      activeGhostLabel = entry.handle;
      activeGhostTimeMs = entry.record.timeMs;
      activeGhostGrabMs = entry.record.grabSplitMs;
      currentSelection = {
        ...currentSelection,
        mapId: entry.record.mapId,
        mode: 'timetrial',
        armorClass: entry.record.armorClass,
        pack: entry.record.pack,
        weapons: [...entry.record.weapons],
      };
      hud.syncSelection(currentSelection);
      hud.closeMenu();
      input.setMenuOpen(false);
      startFreshMatch({
        seed: entry.record.seed,
        dailySeed: entry.record.dailySeed,
        preserveGhost: true,
      });
      input.requestPointerLock();
    } catch {
      // Ignore corrupt ghost
    }
  },
  onTestForgeMap: (data: ForgeMapData) => {
    const built = buildMapDefinitionFromForge(data);
    setActiveCustomMap(built);
    void saveLocalForgeMap(data);
    currentSelection = {
      ...currentSelection,
      mapId: 'custom',
      mode: currentSelection.mode === 'timetrial' ? 'ctf' : currentSelection.mode,
    };
    hud.syncSelection(currentSelection);
    hud.closeMenu();
    input.setMenuOpen(false);
    startFreshMatch({ forceReloadMap: true });
    input.requestPointerLock();
  },
  onExportForgeMap: async (data: ForgeMapData) => {
    return saveLocalForgeMap(data);
  },
  onImportForgeMap: async (bpmCode: string) => {
    return decodeForgeMapBPM1(bpmCode);
  },
  onPublishForgeMap: async (data: ForgeMapData) => {
    const res = await publishCustomMapToPds(atproto, data);
    return res.uri;
  },
  onScanCommunityMaps: async () => {
    return fetchCommunityCustomMaps();
  },
  getBindings: () => input.getBindings(),
  onUpdateBindings: (next) => input.setBindings(next),
  onCaptureStateChange: (capturing) => {
    input.setSuspendedForRemap(capturing);
    gamepadNav.setSuspended(capturing);
  },
  getDualSenseStatus: () => haptics.getDualSenseStatus(),
  onConnectDualSense: async () => {
    const b = input.getBindings();
    return haptics.dualSense.requestConnect(b.triggerResistanceIntensity, b.hapticsIntensity);
  },
  onPlayHapticDemo: (cue) => {
    const b = input.getBindings();
    haptics.playDemo(
      cue,
      b.triggerResistanceIntensity,
      b.hapticsIntensity,
      input.getPrimaryGamepad(),
    );
  },
});

const gamepadNav = new GamepadUiNavigator({
  getActiveScope: () => hud.getActiveDialogElement(),
  getBindings: () => input.getBindings(),
  onBack: () => {
    if (hud.isMenuOpen()) {
      hud.closeMenu();
      input.setMenuOpen(false);
    }
  },
  onMenuToggle: () => toggleMenu(),
  onFeedback: () => {
    const b = input.getBindings();
    haptics.playMenuTick(input.getPrimaryGamepad(), b.hapticsEnabled, b.hapticsIntensity);
  },
});

haptics.dualSense.onTouchpadClick(() => {
  if (!hud.isCapturingRemap()) toggleMenu();
});
haptics.dualSense.onStatusChange(() => {
  hud.refreshDualSenseUi();
});

// Extract optional `#match=at://...` deep link (from Bluesky match invite posts!)
function extractMatchUriFromHash(hash: string): string | null {
  const m = /#?match=([^&]+)/i.exec(hash.trim());
  if (!m) return null;
  try {
    const decoded = decodeURIComponent(m[1]);
    return parseAtUri(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

const pendingMatchUri = extractMatchUriFromHash(window.location.hash);

if (activeTribe) {
  hud.setActiveTribe(activeTribe);
}

// Initialize ATProto OAuth session + drand Daily Route + #ghost / #match deep-links
void atproto.init().then((identity) => {
  if (identity) {
    hud.setAtprotoHandle(identity.handle);
    world.getHuman().handle = formatTribeCallsign(`@${identity.handle}`, activeTribe);
    if (pendingMatchUri) {
      void net.joinAtprotoRoom(pendingMatchUri).catch(() => {});
    }
  }
});

void fetchDrandDailyRoute().then((daily) => {
  dailyRoute = daily;
  hud.setDailyRoute(daily);
});

void loadLocalForgeMap().then((saved) => {
  if (saved) hud.setForgeMapData(saved);
});

const deepLinkGhostUri = extractGhostUriFromLocationHash(window.location.hash);
if (deepLinkGhostUri) {
  void fetchGhostByAtUri(deepLinkGhostUri).then((loaded) => {
    if (!loaded) return;
    activeGhostFrames = loaded.frames;
    activeGhostLabel = `${loaded.entry.handle} (${formatTimeMs(loaded.entry.record.timeMs)})`;
    activeGhostTimeMs = loaded.entry.record.timeMs;
    activeGhostGrabMs = loaded.entry.record.grabSplitMs;
    currentSelection = {
      ...currentSelection,
      mapId: loaded.entry.record.mapId,
      mode: 'timetrial',
      armorClass: loaded.entry.record.armorClass,
      pack: loaded.entry.record.pack,
      weapons: [...loaded.entry.record.weapons],
    };
    hud.syncSelection(currentSelection);
    startFreshMatch({
      seed: loaded.entry.record.seed,
      dailySeed: loaded.entry.record.dailySeed,
      preserveGhost: true,
    });
  });
}

declare global {
  interface Window {
    __BLUEPLATE__?: {
      getState: () => {
        tick: number;
        mapId: MapId;
        mode: GameModeId;
        speedKmh: number;
        topSpeedKmh: number;
        hp: number;
        energy: number;
        playerCount: number;
        humanId: number;
        humanHandle: string;
        pos: { x: number; y: number; z: number };
        projectileCount: number;
        bluePlates: number;
        teamScores: [number, number];
        menuOpen: boolean;
        yaw: number;
        pitch: number;
        usingGamepad: boolean;
        skiing: boolean;
        autoSki: boolean;
        thirdPerson: boolean;
        rabbitHolderId: number | null;
        timeTrialPhase: string | null;
        timeTrialMs: number;
        vehicleKind: VehicleKind | null;
        baseObjectCount: number;
        vehicleCount: number;
        teamPower: [boolean, boolean];
        net: NetStatusView;
      };
      selectMap: (mapId: MapId) => void;
      startMode: (mode: GameModeId) => void;
      triggerVgsShazbot: () => void;
      stageCombatTargetInFront?: () => void;
      mountVehicleByKind: (kind: VehicleKind) => boolean;
      teleportToBasePad: () => void;
      triggerMatchEndForTest?: () => void;
      p2p: {
        createManualOffer: () => Promise<string>;
        acceptManualAnswer: (code: string) => Promise<void>;
        joinManualOffer: (code: string) => Promise<string>;
        joinDedicated: (wsUrl: string) => Promise<void>;
        leave: () => Promise<void>;
        getStatus: () => NetStatusView;
        getPlayerPos: (playerId: number) => { x: number; y: number; z: number } | null;
      };
    };
  }
}

window.__BLUEPLATE__ = {
  getState: () => {
    const h = world.getHuman();
    return {
      tick: world.tick,
      mapId: currentMap.id,
      mode: world.config.mode,
      speedKmh: Math.round(len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH),
      topSpeedKmh: Math.round(h.topSpeedKmh),
      hp: Math.round(h.hp),
      energy: Math.round(h.energy),
      playerCount: world.players.length,
      humanId: h.id,
      humanHandle: h.handle,
      pos: { x: h.pos.x, y: h.pos.y, z: h.pos.z },
      projectileCount: world.projectiles.length,
      bluePlates: h.bluePlates,
      teamScores: [...world.teamScores] as [number, number],
      menuOpen: hud.isMenuOpen(),
      yaw: h.yaw,
      pitch: h.pitch,
      usingGamepad: input.isUsingGamepad(),
      skiing: h.skiing,
      autoSki: input.isAutoSkiActive(),
      thirdPerson: renderer.thirdPerson,
      rabbitHolderId: world.rabbitHolderId,
      timeTrialPhase: timeTrial?.phase ?? null,
      timeTrialMs: timeTrial?.elapsedMs ?? 0,
      vehicleKind:
        h.vehicleId != null
          ? (world.vehicles.find((v) => v.id === h.vehicleId)?.kind ?? null)
          : null,
      baseObjectCount: world.baseObjects.length,
      vehicleCount: world.vehicles.length,
      teamPower: [...world.teamPower] as [boolean, boolean],
      net: net.getStatus(),
    };
  },
  selectMap: (mapId: MapId) => {
    currentSelection.mapId = mapId;
    hud.syncSelection(currentSelection);
    startFreshMatch();
  },
  startMode: (mode: GameModeId) => {
    currentSelection.mode = mode;
    hud.syncSelection(currentSelection);
    startFreshMatch();
    hud.closeMenu();
    input.setMenuOpen(false);
  },
  triggerVgsShazbot: () => triggerQuickVgs('VGS'),
  mountVehicleByKind: (kind: VehicleKind) => {
    const h = world.getHuman();
    const v = world.vehicles.find((vh) => vh.alive && vh.team === h.team && vh.kind === kind);
    if (!v) return false;
    if (h.vehicleId != null) {
      const old = world.vehicles.find((vh) => vh.id === h.vehicleId);
      if (old && old.driverId === h.id) old.driverId = null;
    }
    v.driverId = h.id;
    h.vehicleId = v.id;
    h.pos = { ...v.pos };
    h.yaw = v.yaw;
    input.setLookAngles(v.yaw, -0.02);
    return true;
  },
  teleportToBasePad: () => {
    const h = world.getHuman();
    const vpad = world.baseObjects.find((o) => o.team === h.team && o.kind === 'vpad');
    if (!vpad) return;
    const camX = vpad.pos.x + 18;
    const camZ = vpad.pos.z - 22;
    const camY = Math.max(world.map.heightAt(camX, camZ) + 4.5, vpad.pos.y + 6.5);
    h.pos = { x: camX, y: camY, z: camZ };
    h.vel = { x: 0, y: 0, z: 0 };
    const lookYaw = Math.atan2(-(vpad.pos.x - h.pos.x), -(vpad.pos.z - h.pos.z));
    h.yaw = lookYaw;
    h.pitch = -0.18;
    input.setLookAngles(lookYaw, -0.18);
  },
  stageCombatTargetInFront: () => {
    const h = world.getHuman();
    const enemy = world.players.find(
      (pl) => (world.config.mode === 'rabbit' ? pl.id !== h.id : pl.team !== h.team) && pl.alive,
    );
    if (!enemy) return;
    const aimPitch = Math.max(0.04, h.pitch);
    h.pitch = aimPitch;
    input.setLookAngles(h.yaw, aimPitch);
    const dir = forwardFromYawPitch(h.yaw, aimPitch);
    const dist = 14;
    const tx = h.pos.x + dir.x * dist;
    const tz = h.pos.z + dir.z * dist;
    const aimY = h.pos.y + 1.65 + dir.y * dist;
    const ty = Math.max(world.map.heightAt(tx, tz) + 2.2, aimY - 1.05);
    enemy.pos = { x: tx, y: ty, z: tz };
    enemy.vel = { x: h.vel.x * 0.5, y: h.vel.y * 0.5 + 1.2, z: h.vel.z * 0.5 };
    enemy.grounded = false;
    enemy.hp = enemy.maxHp;
    h.fireCooldown = 0;
  },
  triggerMatchEndForTest: () => {
    world.teamScores[0] = world.scoreLimit;
    world.matchWinner = 0;
    const h = world.getHuman();
    h.flagCaps = Math.max(h.flagCaps, 3);
    h.bluePlates = Math.max(h.bluePlates, 2);
    h.score = Math.max(h.score, 2450);
    h.topSpeedKmh = Math.max(h.topSpeedKmh, 312);
  },
  p2p: {
    createManualOffer: () => net.createManualOffer(currentSelection.mode, currentSelection.mapId),
    acceptManualAnswer: (code: string) => net.acceptManualAnswer(code),
    joinManualOffer: (code: string) => net.joinManualOffer(code),
    joinDedicated: (wsUrl: string) =>
      net.joinDedicatedServer(wsUrl, {
        handle: atproto.getIdentity()?.handle ?? 'Pilot',
        tribeTag: activeTribe?.tag,
        armorClass: currentSelection.armorClass,
        pack: currentSelection.pack,
        weapons: currentSelection.weapons,
      }),
    leave: () => net.leave(),
    getStatus: () => net.getStatus(),
    getPlayerPos: (playerId: number) => {
      const pl = world.getPlayerById(playerId);
      return pl ? { x: pl.pos.x, y: pl.pos.y, z: pl.pos.z } : null;
    },
  },
};

hud.openMenu();
input.setMenuOpen(true);

let lastTimeMs = performance.now();
let accumulator = 0;
let prevHumanGrounded = true;
let prevHumanVy = 0;
let prevHumanRegenActive = false;

function frame(nowMs: number): void {
  const frameDt = Math.min(0.05, Math.max(0, (nowMs - lastTimeMs) / 1000));
  lastTimeMs = nowMs;

  gamepadNav.poll(nowMs);
  const b = input.getBindings();
  const aimSlowdown =
    !hud.isMenuOpen() && input.isUsingGamepad() && b.controllerAimAssist
      ? computeControllerAimSlowdown(world, input.yaw, input.pitch)
      : 1.0;
  input.pollGamepadCameraAndActions(frameDt, nowMs, aimSlowdown);

  const rawHumanInput = input.sampleInput();
  accumulator += frameDt;

  const netRole = net.getRole();
  let steps = 0;
  while (accumulator >= SIM_DT && steps < 8) {
    if (netRole === 'guest') {
      // Guest: 0 ms Client-Side Prediction (flushes freshest 4-frame C2H bundle after step loop)
      net.guestStepPrediction(world, rawHumanInput);
    } else if (timeTrial && netRole === 'idle') {
      const prepared = timeTrial.prepareInputForStep(rawHumanInput);
      if (timeTrial.phase === 'armed') {
        const hArmed = world.getHuman();
        hArmed.yaw = rawHumanInput.yaw;
        hArmed.pitch = clamp(rawHumanInput.pitch, -1.48, 1.48);
        accumulator -= SIM_DT;
        steps++;
        continue;
      }
      if (timeTrial.phase === 'finished') {
        accumulator -= SIM_DT;
        steps++;
        continue;
      }

      const events = world.step(prepared, SIM_DT);
      const h = world.getHuman();
      const summary = timeTrial.recordPostStep(h, events);

      if (!prevHumanGrounded && h.grounded && prevHumanVy < -7.5) {
        sound.playTouchdown(-prevHumanVy);
      }
      prevHumanGrounded = h.grounded;
      prevHumanVy = h.vel.y;

      renderer.ingestEvents(events, h.id, h.pos);
      hud.ingestEvents(events, world, nowMs);
      haptics.ingestEvents(events, h, nowMs);
      dispatchSoundEvents(events, h);

      if (summary) {
        handleTimeTrialFinished(summary);
      }
    } else {
      // Offline skirmish OR Authoritative P2P Host stepping remote human inputs!
      const remoteInputs =
        netRole === 'host' ? net.hostCollectRemoteInputs(world, nowMs) : undefined;
      const events = world.step(rawHumanInput, SIM_DT, remoteInputs);
      const h = world.getHuman();

      if (!prevHumanGrounded && h.grounded && prevHumanVy < -7.5) {
        sound.playTouchdown(-prevHumanVy);
      }
      prevHumanGrounded = h.grounded;
      prevHumanVy = h.vel.y;

      if (netRole === 'host') {
        net.hostAfterStep(world, events, nowMs);
      }

      renderer.ingestEvents(events, h.id, h.pos);
      hud.ingestEvents(events, world, nowMs);
      haptics.ingestEvents(events, h, nowMs);
      dispatchSoundEvents(events, h);
    }

    accumulator -= SIM_DT;
    steps++;
  }

  if (netRole === 'guest') {
    net.guestFlushInputBundle(nowMs);
    net.guestRenderFrame(world, frameDt, nowMs);
  }

  // Sync holographic 3D ghost rig during Time Trial
  let ghostSample: GhostSample | null = null;
  if (timeTrial && activeGhostFrames.length > 0 && timeTrial.phase !== 'armed') {
    ghostSample = sampleGhostAtTime(activeGhostFrames, timeTrial.elapsedMs / 1000);
    renderer.syncGhost(ghostSample);
  } else {
    renderer.syncGhost(null);
  }

  const h = world.getHuman();
  const isRegenNow = h.alive && h.hp < h.maxHp - 0.5 && h.hpRegenTimer <= 0;
  if (isRegenNow && !prevHumanRegenActive) {
    sound.playRegenStart();
  }
  prevHumanRegenActive = isRegenNow;

  if (hud.isPodiumOpen() && document.pointerLockElement) {
    document.exitPointerLock();
  }
  if (
    hud.isMenuOpen() ||
    hud.isPodiumOpen() ||
    !h.alive ||
    renderer.thirdPerson ||
    h.vehicleId != null
  ) {
    input.resetZoom();
  }
  const activeZoom = input.getZoomLevel();

  const lookFwd = forwardFromYawPitch(h.yaw, h.pitch);
  sound.updateListener({ x: h.pos.x, y: h.pos.y + 1.65, z: h.pos.z }, lookFwd, {
    x: 0,
    y: 1,
    z: 0,
  });
  sound.updatePassingProjectiles(world.projectiles, h);

  const flagActive =
    world.config.mode === 'ctf'
      ? !world.flags[0].atHome || !world.flags[1].atHome
      : world.config.mode === 'rabbit' && world.rabbitHolderId === h.id;

  sound.updateContinuous({
    speedKmh: len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH,
    grounded: h.grounded,
    skiing: h.skiing,
    jetting: h.jetting,
    downjetting: h.downjetting,
    alive: h.alive,
    flagActive,
  });

  haptics.dispatch({
    player: h,
    pad: input.getPrimaryGamepad(),
    enabled: b.hapticsEnabled,
    intensity: b.hapticsIntensity,
    triggerIntensity: b.triggerResistanceIntensity,
    menuOpen: hud.isMenuOpen(),
    nowMs,
  });

  renderer.render(
    world,
    frameDt,
    netRole === 'guest' ? net.prediction.smoothOffset : undefined,
    activeZoom,
  );
  const tacticalMarkers = hud.isMenuOpen()
    ? []
    : renderer.computeTacticalMarkers(world, ghostSample, activeGhostLabel);

  let ttSnapshot: TimeTrialHudSnapshot | undefined;
  if (timeTrial) {
    const localPb = loadLocalPbs()[currentMap.id];
    let ghostDeltaMs: number | null = null;
    if (timeTrial.phase === 'finished' && activeGhostTimeMs !== null) {
      ghostDeltaMs = timeTrial.finishTimeMs - activeGhostTimeMs;
    } else if (timeTrial.phase === 'grabbed' && activeGhostGrabMs !== null) {
      ghostDeltaMs = timeTrial.grabSplitMs - activeGhostGrabMs;
    }
    ttSnapshot = {
      active: true,
      phase: timeTrial.phase,
      elapsedMs: timeTrial.elapsedMs,
      grabSplitMs: timeTrial.grabSplitMs,
      parTimesMs: currentMap.parTimesMs,
      pbTimeMs: localPb?.timeMs ?? null,
      ghostLabel: activeGhostLabel,
      ghostDeltaMs,
      dailyLabel: activeDailyLabel,
      finishedRun,
      isNewPb: finishedIsNewPb,
      verifyStatus,
      publishStatus,
      publishedUri,
      shareStatus,
    };
  }

  hud.update(
    world,
    vgs,
    input.isPointerLocked(),
    input.isUsingGamepad(),
    input.getPromptFamily(),
    input.isAutoSkiActive(),
    tacticalMarkers,
    (x, y, z) => renderer.projectWorldPoint(x, y, z),
    ttSnapshot,
    ghostSample ? { x: ghostSample.x, z: ghostSample.z } : null,
    nowMs,
    activeZoom,
    input.isScoreboardHeld(),
  );

  requestAnimationFrame(frame);
}

function dispatchSoundEvents(
  events: readonly ReturnType<GameWorld['step']>[number][],
  h: ReturnType<GameWorld['getHuman']>,
): void {
  for (const ev of events) {
    if (ev.type === 'weapon_fire' && ev.weaponId && ev.pos) {
      const d = dist3(h.pos, ev.pos);
      const vol = ev.actorId === h.id ? 1.0 : Math.max(0, 1 - d / 160) * 0.65;
      sound.playWeaponFire(ev.weaponId, vol, ev.actorId === h.id ? undefined : ev.pos);
    } else if (ev.type === 'explosion' && ev.pos) {
      const d = dist3(h.pos, ev.pos);
      const vol = Math.max(0, 1 - d / 220);
      sound.playExplosion(vol, ev.radius ?? 10, ev.pos);
    } else if (ev.type === 'hit' && ev.actorId === h.id && ev.targetId !== h.id) {
      sound.playHitmarker(Boolean(ev.isDirect), ev.value ?? 200);
    } else if (ev.type === 'hit' && ev.targetId === h.id && ev.actorId !== h.id) {
      sound.playDamageTaken(ev.value ?? 150);
    } else if (ev.type === 'kill' && ev.actorId === h.id && ev.targetId !== h.id) {
      sound.playKillConfirm();
    } else if (ev.type === 'accolade' && ev.actorId === h.id) {
      sound.playBluePlateChime();
    } else if (ev.type === 'thrust_dash' && ev.actorId === h.id) {
      sound.playThrustDash();
    } else if (ev.type === 'flag_grab') {
      sound.playFlagEvent('grab');
    } else if (ev.type === 'flag_cap') {
      sound.playFlagEvent('cap');
    } else if (ev.type === 'flag_return') {
      sound.playFlagEvent('return');
    } else if (ev.type === 'resupply' && ev.actorId === h.id) {
      sound.playBluePlateChime();
    } else if (ev.type === 'pickup' && ev.actorId === h.id) {
      sound.playPickup();
    } else if (ev.type === 'vgs' && ev.label && ev.vgsCode && ev.senderHandle) {
      hud.pushVgsEntry({
        id: nextVgsId++,
        timeSec: world.timeSec,
        senderHandle: ev.senderHandle,
        team: ev.team ?? 0,
        code: ev.vgsCode,
        text: ev.label,
        scope: 'global',
      });
      sound.playRadioChirp();
    } else if (ev.type === 'base_destroyed' || ev.type === 'vehicle_destroyed') {
      sound.playExplosion(0.95, 16);
    } else if (ev.type === 'base_repaired') {
      sound.playFlagEvent('return');
    }
  }
}

requestAnimationFrame(frame);
