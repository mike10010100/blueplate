import './styles/main.css';
import { SoundEngine } from './audio/soundEngine';
import { ARMOR_CLASSES } from './content/loadouts';
import { getMapById } from './content/maps';
import { GamepadUiNavigator } from './input/gamepadNav';
import { HapticsEngine } from './input/haptics';
import { InputManager } from './input/inputManager';
import { BlueplateRenderer } from './render/renderer';
import { clamp, dist3, forwardFromYawPitch, len3, MS_TO_KMH, SIM_DT } from './sim/detMath';
import { verifyProofInWorker } from './sim/replayVerifyWorker';
import {
  formatTimeMs,
  type GhostSample,
  TimeTrialController,
  type TimeTrialRunSummary,
} from './sim/timeTrial';
import type { GameModeId, MapDefinition, MapId } from './sim/types';
import { GameWorld } from './sim/world';
import { BlueplateAtprotoClient } from './storage/atprotoClient';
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
};

let currentMap: MapDefinition = getMapById(currentSelection.mapId);
let world = createWorldFromSelection(currentSelection, currentMap, 'YOU', 20261227);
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
    },
    map,
  );
}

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
}): void {
  const map = getMapById(currentSelection.mapId);
  if (map.id !== currentMap.id) {
    currentMap = map;
    renderer.loadMap(map);
  }
  const handle = atproto.getIdentity()?.handle ?? 'YOU';
  const seed = opts?.seed ?? 20261227;
  world = createWorldFromSelection(currentSelection, currentMap, handle, seed);
  const h = world.getHuman();
  input.resetAutoSki();
  input.setLookAngles(h.yaw, h.pitch);

  finishedRun = null;
  finishedIsNewPb = false;
  verifyStatus = 'idle';
  publishStatus = null;
  publishedUri = null;
  shareStatus = null;
  activeDailySeed = opts?.dailySeed;
  activeDailyLabel = opts?.dailyLabel ?? null;

  if (currentSelection.mode === 'timetrial') {
    timeTrial = new TimeTrialController(currentMap, seed, activeDailySeed);
    if (!opts?.preserveGhost) {
      void loadLocalPbGhostForMap(currentMap.id);
    }
  } else {
    timeTrial = null;
    renderer.syncGhost(null);
  }
}

function handleTimeTrialFinished(summary: TimeTrialRunSummary): void {
  verifyStatus = 'verifying';
  publishStatus = null;
  publishedUri = null;
  shareStatus = null;
  sound.playFlagEvent('cap');

  // Release mouse pointer lock cleanly so the player can click Publish / Share / Retry immediately
  if (document.pointerLockElement) {
    document.exitPointerLock();
  }

  void packageFinishedRun(summary, world).then(async (packaged) => {
    finishedRun = packaged;
    finishedIsNewPb = saveLocalPb(packaged);
    if (finishedIsNewPb) {
      // Immediately update ghost to the new PB for instant next-attempt racing!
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

/**
 * Compute gentle controller aim-slowdown factor (0.64..1.0) when the player's crosshair
 * passes within 6.5° of an enemy player or practice drone within 140m.
 */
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
    if (!t.alive || t.isHuman) continue;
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
      sel.mode !== currentSelection.mode || sel.botDifficulty !== currentSelection.botDifficulty;
    currentSelection = { ...sel, weapons: [...sel.weapons] };
    renderer.thirdPerson = sel.thirdPerson;
    sound.setMuted(sel.muted);
    sound.unlock();

    if (restartMatch || modeChanged || mapChanged) {
      startFreshMatch();
    } else {
      world.setHumanLoadout(sel.armorClass, sel.pack, sel.weapons);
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
    await atproto.signOut();
    world.getHuman().handle = 'YOU';
  },
  onRefreshSkyMatch: async () => {
    return atproto.lobbyBrowser.refresh({
      gameId: 'blueplate',
      region: 'all',
      onlyOpenSlots: true,
    });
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

// PS5 DualSense hardware Touchpad Click via WebHID always toggles menu seamlessly!
haptics.dualSense.onTouchpadClick(() => {
  if (!hud.isCapturingRemap()) toggleMenu();
});
haptics.dualSense.onStatusChange(() => {
  hud.refreshDualSenseUi();
});

// Initialize ATProto OAuth session + drand Daily Route + #ghost=at://... deep-link loader in background
void atproto.init().then((identity) => {
  if (identity) {
    hud.setAtprotoHandle(identity.handle);
    world.getHuman().handle = `@${identity.handle}`;
  }
});

void fetchDrandDailyRoute().then((daily) => {
  dailyRoute = daily;
  hud.setDailyRoute(daily);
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
      };
      selectMap: (mapId: MapId) => void;
      startMode: (mode: GameModeId) => void;
      triggerVgsShazbot: () => void;
      stageCombatTargetInFront?: () => void;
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
  stageCombatTargetInFront: () => {
    const h = world.getHuman();
    const enemy = world.players.find(
      (pl) => (world.config.mode === 'rabbit' ? !pl.isHuman : pl.team !== h.team) && pl.alive,
    );
    if (!enemy) return;
    // Level pitch gently upward into clear sky if aimed into steep downhill terrain
    const aimPitch = Math.max(0.04, h.pitch);
    h.pitch = aimPitch;
    input.setLookAngles(h.yaw, aimPitch);
    const dir = forwardFromYawPitch(h.yaw, aimPitch);
    const dist = 13;
    const tx = h.pos.x + dir.x * dist;
    const tz = h.pos.z + dir.z * dist;
    const aimY = h.pos.y + 1.65 + dir.y * dist;
    const ty = Math.max(world.map.heightAt(tx, tz) + 2.2, aimY - 1.0);
    enemy.pos = { x: tx, y: ty, z: tz };
    // Match 50% Spinfusor inheritance velocity so a moving 300+ km/h shot scores a real midair Blue Plate!
    enemy.vel = { x: h.vel.x * 0.5, y: h.vel.y * 0.5 + 1.2, z: h.vel.z * 0.5 };
    enemy.grounded = false;
    enemy.hp = enemy.maxHp;
    h.fireCooldown = 0;
  },
};

hud.openMenu();
input.setMenuOpen(true);

let lastTimeMs = performance.now();
let accumulator = 0;

function frame(nowMs: number): void {
  const frameDt = Math.min(0.05, Math.max(0, (nowMs - lastTimeMs) / 1000));
  lastTimeMs = nowMs;

  // Poll controller UI navigator (when menu open) AND independent twin-stick camera (when playing)
  gamepadNav.poll(nowMs);
  const b = input.getBindings();
  const aimSlowdown =
    !hud.isMenuOpen() && input.isUsingGamepad() && b.controllerAimAssist
      ? computeControllerAimSlowdown(world, input.yaw, input.pitch)
      : 1.0;
  input.pollGamepadCameraAndActions(frameDt, nowMs, aimSlowdown);

  const rawHumanInput = input.sampleInput();
  accumulator += frameDt;

  let steps = 0;
  while (accumulator >= SIM_DT && steps < 8) {
    if (timeTrial) {
      const prepared = timeTrial.prepareInputForStep(rawHumanInput);
      if (timeTrial.phase === 'armed') {
        // Freeze physics cleanly at exact tick 0 until first movement/ski/jet/fire input so BP2 replay is 100% bit-exact!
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

      renderer.ingestEvents(events, h.id);
      hud.ingestEvents(events, world);
      haptics.ingestEvents(events, h, nowMs);
      dispatchSoundEvents(events, h);

      if (summary) {
        handleTimeTrialFinished(summary);
      }
    } else {
      const events = world.step(rawHumanInput, SIM_DT);
      const h = world.getHuman();

      renderer.ingestEvents(events, h.id);
      hud.ingestEvents(events, world);
      haptics.ingestEvents(events, h, nowMs);
      dispatchSoundEvents(events, h);
    }

    accumulator -= SIM_DT;
    steps++;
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
  sound.updateContinuous({
    speedKmh: len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH,
    grounded: h.grounded,
    skiing: h.skiing,
    jetting: h.jetting,
    downjetting: h.downjetting,
    alive: h.alive,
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

  renderer.render(world, frameDt);
  const tacticalMarkers = hud.isMenuOpen()
    ? []
    : renderer.computeTacticalMarkers(world, ghostSample, activeGhostLabel);

  // Build Time Trial HUD snapshot if active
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
  );

  requestAnimationFrame(frame);
}

function dispatchSoundEvents(
  events: ReturnType<GameWorld['step']>,
  h: ReturnType<GameWorld['getHuman']>,
): void {
  for (const ev of events) {
    if (ev.type === 'weapon_fire' && ev.weaponId && ev.pos) {
      const d = dist3(h.pos, ev.pos);
      const vol = ev.actorId === h.id ? 1.0 : Math.max(0, 1 - d / 160) * 0.65;
      sound.playWeaponFire(ev.weaponId, vol);
    } else if (ev.type === 'explosion' && ev.pos) {
      const d = dist3(h.pos, ev.pos);
      const vol = Math.max(0, 1 - d / 220);
      sound.playExplosion(vol, ev.radius ?? 10);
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
    }
  }
}

requestAnimationFrame(frame);
