import { InputRateLimiter, RedundantInputFilter } from '@mike10010100/skymatch';
import { describe, expect, it } from 'vitest';
import { getMapById } from '../src/content/maps';
import {
  decodeC2HInputBundle,
  decodeH2CSnapshot,
  encodeC2HInputBundle,
  encodeH2CSnapshot,
  makeNetInputFrame,
  type NetInputFrame,
  netInputFrameToPlayerInput,
} from '../src/net/fpsProtocol';
import { ClientPredictionController, RemoteEntityInterpolator } from '../src/net/prediction';
import { SIM_DT } from '../src/sim/detMath';
import { stepPlayerMovement } from '../src/sim/movement';
import { neutralInput } from '../src/sim/types';
import { GameWorld } from '../src/sim/world';

describe('Phase 4: Binary FPS Protocol, Prediction, Reconciliation, Interpolation & Bot Hot-Swap', () => {
  it('round-trips compact binary C2H_INPUT bundles & H2C_SNAPSHOT within tiny bandwidth budgets', () => {
    const inp0 = neutralInput(0.75, -0.22);
    inp0.moveForward = 1;
    inp0.ski = true;
    inp0.downjet = true;
    inp0.fire = true;

    const frames = [
      makeNetInputFrame(100, inp0),
      makeNetInputFrame(101, { ...inp0, fire: false, jet: true }),
      makeNetInputFrame(102, { ...inp0, throwFlag: true }),
    ];
    const encodedIn = encodeC2HInputBundle(frames);
    expect(encodedIn.byteLength).toBe(2 + 3 * 12); // 38 bytes for 3 redundant ticks!

    const decodedIn = decodeC2HInputBundle(encodedIn);
    expect(decodedIn).not.toBeNull();
    if (!decodedIn) return;
    expect(decodedIn.frames.length).toBe(3);
    expect(decodedIn.frames[0].tick).toBe(100);
    expect(decodedIn.frames[2].throwFlag).toBe(true);
    const restored = netInputFrameToPlayerInput(decodedIn.frames[0]);
    expect(restored.ski).toBe(true);
    expect(restored.downjet).toBe(true);
    expect(restored.fire).toBe(true);
    expect(Math.abs(restored.yaw - 0.75)).toBeLessThan(0.002);

    // 10-player CTF room + active projectiles binary snapshot
    const map = getMapById('sunburst-canyon');
    const world = new GameWorld({ mode: 'ctf', botsPerTeam: 5, seed: 42 }, map);
    const fireInp = neutralInput(0, 0);
    fireInp.fire = true;
    world.step(fireInp, SIM_DT);

    const snapBuf = encodeH2CSnapshot({
      world,
      snapSeq: 512,
      serverTimeMs: 12_345,
      lastAckedInputSeq: 102,
    });
    // 10 players + 2 flags + projectiles MUST stay ultra-compact (< 450 bytes!)
    expect(snapBuf.byteLength).toBeLessThan(450);

    const decodedSnap = decodeH2CSnapshot(snapBuf);
    expect(decodedSnap).not.toBeNull();
    expect(decodedSnap?.snapSeq).toBe(512);
    expect(decodedSnap?.lastAckedInputSeq).toBe(102);
    expect(decodedSnap?.players.length).toBe(10);
    expect(decodedSnap?.projectiles.length).toBeGreaterThanOrEqual(1);

    const h = world.getHuman();
    const sh = decodedSnap?.players.find((p) => p.id === h.id);
    expect(sh).toBeDefined();
    expect(Math.abs((sh?.x ?? 0) - h.pos.x)).toBeLessThan(0.1);
    expect(Math.abs((sh?.y ?? 0) - h.pos.y)).toBeLessThan(0.1);
    expect(Math.abs((sh?.z ?? 0) - h.pos.z)).toBeLessThan(0.1);
  });

  it('masks dropped packets via RedundantInputFilter & blocks speedhacks via InputRateLimiter', () => {
    const filter = new RedundantInputFilter<NetInputFrame>();
    const inp = neutralInput(0, 0);
    const pkt1 = [makeNetInputFrame(1, inp), makeNetInputFrame(2, inp)];
    // Packet 2 (ticks 3,4) dropped on the wire! Packet 3 carries [2,3,4,5]:
    const pkt3 = [
      makeNetInputFrame(2, inp),
      makeNetInputFrame(3, inp),
      makeNetInputFrame(4, inp),
      makeNetInputFrame(5, inp),
    ];

    const out1 = filter.acceptBundle(pkt1);
    const out3 = filter.acceptBundle(pkt3);
    expect(out1.map((f) => f.tick)).toEqual([1, 2]);
    expect(out3.map((f) => f.tick)).toEqual([3, 4, 5]); // Zero dropped ticks!

    // Speedhack guard: 120 Hz bucket allows burst up to 16, blocks 300 ticks in 10ms!
    const limiter = new InputRateLimiter({ maxTicksPerSec: 132, maxBurst: 16 });
    let accepted = 0;
    for (let i = 0; i < 60; i++) {
      if (limiter.allow(1, 1000 + i * 0.1, 1)) accepted++;
    }
    expect(accepted).toBeLessThanOrEqual(18);
    expect(limiter.getViolations(1)).toBeGreaterThan(35);
  });

  it('reconciles client prediction cleanly on authoritative divergence & decays visual offset', () => {
    const map = getMapById('katabatic-spire');
    const world = new GameWorld(
      { mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' },
      map,
    );
    const pred = new ClientPredictionController();
    const h = world.getHuman();

    const moveInp = neutralInput(0, -0.05);
    moveInp.moveForward = 1;
    moveInp.ski = true;

    // Predict 10 ticks locally
    for (let seq = 1; seq <= 10; seq++) {
      stepPlayerMovement(h, moveInp, map, SIM_DT, seq * SIM_DT);
      pred.recordPredictedStep(seq, moveInp, h);
    }
    expect(pred.getPendingCount()).toBe(10);

    // Simulate Host snapshot acknowledging seq=6 with a 2.5m splash-impulse shift on Z!
    const authAt6 = {
      id: h.id,
      team: h.team,
      alive: true,
      skiing: true,
      jetting: false,
      downjetting: false,
      shieldActive: false,
      carryingFlagTeam: null,
      isBot: false,
      armorClass: h.armorClass,
      pack: h.pack,
      activeSlot: 0 as const,
      x: h.pos.x,
      y: h.pos.y,
      z: h.pos.z - 2.5,
      vx: h.vel.x,
      vy: h.vel.y,
      vz: h.vel.z - 5,
      yaw: h.yaw,
      pitch: h.pitch,
      hp: h.hp,
      energy: h.energy,
    };

    const reconciled = pred.reconcile(authAt6, 6, h, map, 10 * SIM_DT);
    expect(reconciled).toBe(true);
    expect(pred.getPendingCount()).toBe(4); // Remaining unacked ticks: 7, 8, 9, 10!
    expect(Math.abs(pred.smoothOffset.z)).toBeGreaterThan(0.5);

    const beforeDecay = Math.abs(pred.smoothOffset.z);
    pred.decayVisualOffset(0.05);
    expect(Math.abs(pred.smoothOffset.z)).toBeLessThan(beforeDecay * 0.45);
  });

  it('interpolates remote peers smoothly across AdaptiveJitterBuffer without snapping', () => {
    const map = getMapById('katabatic-spire');
    const hostWorld = new GameWorld({ mode: 'tdm', botsPerTeam: 2, seed: 77 }, map);
    const guestWorld = new GameWorld({ mode: 'tdm', botsPerTeam: 2, seed: 77 }, map);
    guestWorld.localHumanId = 2;

    const hostP = hostWorld.players[0];
    hostP.pos = { x: 0, y: map.heightAt(0, 0) + 5, z: 0 };
    const snap1 = decodeH2CSnapshot(
      encodeH2CSnapshot({
        world: hostWorld,
        snapSeq: 1,
        serverTimeMs: 1000,
        lastAckedInputSeq: 1,
      }),
    );

    hostP.pos = { x: 10, y: map.heightAt(10, 0) + 5, z: 0 };
    const snap2 = decodeH2CSnapshot(
      encodeH2CSnapshot({
        world: hostWorld,
        snapSeq: 2,
        serverTimeMs: 1040,
        lastAckedInputSeq: 2,
      }),
    );

    expect(snap1).not.toBeNull();
    expect(snap2).not.toBeNull();
    if (!snap1 || !snap2) return;

    const interp = new RemoteEntityInterpolator();
    interp.pushSnapshot(snap1, 1000);
    interp.pushSnapshot(snap2, 1040);

    // At localNowMs = 1060 with ~40ms interp delay -> renderTimeMs ~ 1020 -> midpoint x ~ 5!
    interp.applyToWorld(guestWorld, 2, 1060);
    const renderedHost = guestWorld.getPlayerById(1);
    expect(renderedHost).toBeDefined();
    if (!renderedHost) return;
    expect(renderedHost.pos.x).toBeGreaterThan(1.5);
    expect(renderedHost.pos.x).toBeLessThan(8.5);
  });

  it('hot-swaps a bot out on remote human JIP and backfills a bot on disconnect', () => {
    const map = getMapById('katabatic-spire');
    const world = new GameWorld({ mode: 'ctf', botsPerTeam: 5, seed: 99 }, map);
    expect(world.players.length).toBe(10);
    expect(world.players.filter((p) => p.isBot).length).toBe(9);

    const guest = world.joinRemoteHuman({ handle: '@alice.bsky.social', armorClass: 'medium' });
    expect(world.players.length).toBe(10); // Replaced a bot in-place, never bloated team size!
    expect(world.players.filter((p) => p.isBot).length).toBe(8);
    expect(guest.isHuman).toBe(true);
    expect(guest.handle).toBe('@alice.bsky.social');
    expect(guest.team).toBe(1); // Balanced onto Team 1 opposite Host (Team 0)!

    // Drive the remote human independently via remoteHumanInputs map
    const startZ = guest.pos.z;
    const remoteInputs = new Map([
      [guest.id, { ...neutralInput(guest.yaw, 0), moveForward: 1, ski: true }],
    ]);
    for (let i = 0; i < 60; i++) {
      world.step(neutralInput(0, 0), SIM_DT, remoteInputs);
    }
    expect(Math.abs(guest.pos.z - startZ)).toBeGreaterThan(2);

    // Disconnect -> seamlessly restores backfill skiing bot!
    world.leaveRemoteHuman(guest.id);
    expect(world.players.filter((p) => p.isBot).length).toBe(9);
    expect(world.getPlayerById(guest.id)?.isBot).toBe(true);
  });
});
