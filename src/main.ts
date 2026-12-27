import './styles/main.css';
import { SoundEngine } from './audio/soundEngine';
import { GamepadUiNavigator } from './input/gamepadNav';
import { HapticsEngine } from './input/haptics';
import { InputManager } from './input/inputManager';
import { BlueplateRenderer } from './render/renderer';
import { dist3, len3, MS_TO_KMH, SIM_DT } from './sim/detMath';
import { KATABATIC_SPIRE } from './sim/terrain';
import type { GameModeId } from './sim/types';
import { GameWorld } from './sim/world';
import { BlueplateAtprotoClient } from './storage/atprotoClient';
import { HudController, type MenuSelection } from './ui/hud';
import { VgsController } from './ui/vgs';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud-root') as HTMLElement;
const overlayRoot = document.getElementById('overlay-root') as HTMLElement;

const atproto = new BlueplateAtprotoClient();
const sound = new SoundEngine();
const haptics = new HapticsEngine();
const vgs = new VgsController();

let currentSelection: MenuSelection = {
  mode: 'ctf',
  botsPerTeam: 5,
  botDifficulty: 'veteran',
  armorClass: 'light',
  pack: 'downjet',
  weapons: ['light_spinfusor', 'chaingun'],
  thirdPerson: false,
  muted: false,
};

let world = createWorldFromSelection(currentSelection, 'YOU');
const renderer = new BlueplateRenderer(canvas, KATABATIC_SPIRE);
let nextVgsId = 1;

function createWorldFromSelection(sel: MenuSelection, handle: string): GameWorld {
  return new GameWorld(
    {
      mode: sel.mode,
      botsPerTeam: sel.botsPerTeam,
      botDifficulty: sel.botDifficulty,
      seed: 20261227,
      humanHandle: handle,
      humanClass: sel.armorClass,
      humanPack: sel.pack,
      humanWeapons: sel.weapons,
    },
    KATABATIC_SPIRE,
  );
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
    const modeChanged =
      sel.mode !== currentSelection.mode || sel.botDifficulty !== currentSelection.botDifficulty;
    currentSelection = { ...sel, weapons: [...sel.weapons] };
    renderer.thirdPerson = sel.thirdPerson;
    sound.setMuted(sel.muted);
    sound.unlock();

    if (restartMatch || modeChanged) {
      const handle = atproto.getIdentity()?.handle ?? 'YOU';
      world = createWorldFromSelection(currentSelection, handle);
      const h = world.getHuman();
      input.setLookAngles(h.yaw, h.pitch);
    } else {
      world.setHumanLoadout(sel.armorClass, sel.pack, sel.weapons);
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

// Initialize ATProto OAuth session in background
void atproto.init().then((identity) => {
  if (identity) {
    hud.setAtprotoHandle(identity.handle);
    world.getHuman().handle = `@${identity.handle}`;
  }
});

declare global {
  interface Window {
    __BLUEPLATE__?: {
      getState: () => {
        tick: number;
        mode: GameModeId;
        speedKmh: number;
        topSpeedKmh: number;
        hp: number;
        energy: number;
        playerCount: number;
        bluePlates: number;
        teamScores: [number, number];
        menuOpen: boolean;
        yaw: number;
        pitch: number;
        usingGamepad: boolean;
      };
      startMode: (mode: GameModeId) => void;
      triggerVgsShazbot: () => void;
    };
  }
}

window.__BLUEPLATE__ = {
  getState: () => {
    const h = world.getHuman();
    return {
      tick: world.tick,
      mode: world.config.mode,
      speedKmh: Math.round(len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH),
      topSpeedKmh: Math.round(h.topSpeedKmh),
      hp: Math.round(h.hp),
      energy: Math.round(h.energy),
      playerCount: world.players.length,
      bluePlates: h.bluePlates,
      teamScores: [...world.teamScores] as [number, number],
      menuOpen: hud.isMenuOpen(),
      yaw: h.yaw,
      pitch: h.pitch,
      usingGamepad: input.isUsingGamepad(),
    };
  },
  startMode: (mode: GameModeId) => {
    currentSelection.mode = mode;
    world = createWorldFromSelection(currentSelection, atproto.getIdentity()?.handle ?? 'YOU');
    hud.closeMenu();
    input.setMenuOpen(false);
  },
  triggerVgsShazbot: () => triggerQuickVgs('VGS'),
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
  input.pollGamepadCameraAndActions(frameDt, nowMs);

  const humanInput = input.sampleInput();
  accumulator += frameDt;

  let steps = 0;
  while (accumulator >= SIM_DT && steps < 8) {
    const events = world.step(humanInput, SIM_DT);
    const h = world.getHuman();

    renderer.ingestEvents(events, h.id);
    hud.ingestEvents(events, world);
    haptics.ingestEvents(events, h, nowMs);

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
        sound.playHitmarker(Boolean(ev.isDirect));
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

    accumulator -= SIM_DT;
    steps++;
  }

  const h = world.getHuman();
  const b = input.getBindings();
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
  hud.update(world, vgs, input.isPointerLocked(), input.isUsingGamepad(), input.getPromptFamily());

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
