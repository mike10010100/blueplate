import { describe, expect, it } from 'vitest';
import { ALL_MAPS, getMapById } from '../src/content/maps';
import { len3, MS_TO_KMH, SIM_DT } from '../src/sim/detMath';
import {
  computeWorldStateHash,
  decodeInputProof,
  encodeInputProof,
  SIM_VERSION,
  verifyTimeTrialProof,
} from '../src/sim/inputProof';
import { TimeTrialController } from '../src/sim/timeTrial';
import { neutralInput } from '../src/sim/types';
import { GameWorld } from '../src/sim/world';
import { decodeGhostBP1, encodeGhostBP1, sampleGhostAtTime } from '../src/storage/ghostCodec';

describe('Phase 3: 5-Map Biome Pack, Rabbit, Honor Arena & Verifiable Time Trials', () => {
  it('validates all 5 maps across 5 distinct biomes with finite smooth terrain & valid par times', () => {
    expect(ALL_MAPS.length).toBe(5);
    const biomes = new Set(ALL_MAPS.map((m) => m.theme.biome));
    expect(biomes.size).toBe(5);

    for (const map of ALL_MAPS) {
      expect(map.parTimesMs.gold).toBeLessThan(map.parTimesMs.silver);
      expect(map.parTimesMs.silver).toBeLessThan(map.parTimesMs.bronze);

      // Sample terrain heights & unit normals across the map
      for (let x = -300; x <= 300; x += 150) {
        for (let z = -300; z <= 300; z += 150) {
          const h = map.heightAt(x, z);
          const n = map.normalAt(x, z);
          expect(Number.isFinite(h)).toBe(true);
          expect(Math.abs(len3(n.x, n.y, n.z) - 1)).toBeLessThan(0.02);
        }
      }

      // Every map launches cleanly and builds ski speed without NaN
      const w = new GameWorld(
        { mode: 'timetrial', humanClass: 'light', humanPack: 'downjet' },
        map,
      );
      const h = w.getHuman();
      const inp = neutralInput(0, -0.05);
      inp.ski = true;
      inp.moveForward = 1;
      let peakKmh = 0;
      for (let i = 0; i < 360; i++) {
        w.step(inp, SIM_DT);
        peakKmh = Math.max(peakKmh, len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH);
      }
      expect(Number.isFinite(h.pos.x)).toBe(true);
      expect(Number.isFinite(h.pos.y)).toBe(true);
      expect(peakKmh).toBeGreaterThan(80);
    }
  });

  it('Rabbit FFA spawns 8 players, scores +10 pts/sec for carrier, and awards +25 Rabbit kill bonus', () => {
    const map = getMapById('crucible-bowl');
    const w = new GameWorld({ mode: 'rabbit', seed: 404 }, map);
    expect(w.players.length).toBe(8);

    const h = w.getHuman();
    const rf = w.flags[1];
    // Move human directly onto midfield Rabbit flag to grab it
    h.pos = { x: rf.pos.x, y: rf.pos.y, z: rf.pos.z };
    h.vel = { x: 0, y: 0, z: 0 };

    const scoreBefore = h.score;
    for (let i = 0; i < 120; i++) {
      // 1 full second holding the Rabbit flag -> ~10 pts!
      w.step(neutralInput(0, 0), SIM_DT);
    }
    expect(w.rabbitHolderId).toBe(h.id);
    expect(h.carryingFlagTeam).toBe(1);
    expect(h.score - scoreBefore).toBeGreaterThanOrEqual(9.5);

    // Now test Rabbit elimination bonus: give a bot the Rabbit flag and let human direct-hit kill it
    const victim = w.players[1];
    h.carryingFlagTeam = null;
    rf.carrierId = victim.id;
    rf.atHome = false;
    victim.carryingFlagTeam = 1;
    const baseY = map.heightAt(0, 0) + 18;
    h.pos = { x: 0, y: baseY, z: 12 };
    h.vel = { x: 0, y: 0, z: 0 };
    victim.pos = { x: 0, y: baseY, z: 0 };
    victim.vel = { x: 0, y: 0, z: 0 };
    victim.hp = 100; // One Spinfusor hit eliminates!
    h.fireCooldown = 0;

    const scoreBeforeKill = h.score;
    const fireInp = neutralInput(0, -0.05);
    fireInp.fire = true;
    for (let i = 0; i < 40; i++) {
      w.step(i === 0 ? fireInp : neutralInput(0, 0), SIM_DT);
    }
    expect(victim.alive).toBe(false);
    expect(h.score - scoreBeforeKill).toBeGreaterThanOrEqual(25);
  });

  it('Honor-Fusor Arena enforces 3v3 Spinfusor-only loadouts and scores +2 on midair kills', () => {
    const map = getMapById('sunburst-canyon');
    const w = new GameWorld(
      { mode: 'arena', humanClass: 'light', humanWeapons: ['light_spinfusor', 'chaingun'] },
      map,
    );
    expect(w.players.length).toBe(6); // 3v3
    for (const pl of w.players) {
      expect(pl.weapons).not.toContain('chaingun');
      expect(pl.weapons).not.toContain('bxt_sniper');
    }

    const h = w.getHuman();
    const enemy = w.players.find((pl) => pl.team === 1);
    expect(enemy).toBeDefined();
    if (!enemy) return;

    const baseY = map.heightAt(0, 0) + 22;
    h.pos = { x: 0, y: baseY, z: 12 };
    h.vel = { x: 0, y: 0, z: 0 };
    enemy.pos = { x: 0, y: baseY, z: 0 };
    enemy.vel = { x: 0, y: 0, z: 0 };
    enemy.grounded = false;
    enemy.hp = 100;
    h.fireCooldown = 0;

    const fireInp = neutralInput(0, -0.05);
    fireInp.fire = true;
    for (let i = 0; i < 40; i++) {
      w.step(i === 0 ? fireInp : neutralInput(0, 0), SIM_DT);
    }
    expect(enemy.alive).toBe(false);
    expect(w.teamScores[0]).toBeGreaterThanOrEqual(2); // +2 Honor Midair kill!
  });

  it('records a complete Flag-Route Time Trial, round-trips BP1 ghost & BP2 proof, and passes bit-exact SIM ✓ verification', async () => {
    const map = getMapById('crucible-bowl');
    const seed = 777123;
    const world = new GameWorld(
      {
        mode: 'timetrial',
        seed,
        humanClass: 'light',
        humanPack: 'downjet',
        humanWeapons: ['light_spinfusor', 'bolt_launcher'],
      },
      map,
    );
    const tt = new TimeTrialController(map, seed);
    let summary = null;

    // Deterministic autopilot steers cleanly to Enemy Flag -> grabs -> returns to Home Stand!
    for (let tick = 0; tick < 7200; tick++) {
      const h = world.getHuman();
      const target = h.carryingFlagTeam === null ? world.flags[1].pos : world.flags[0].pos;
      const dx = target.x - h.pos.x;
      const dz = target.z - h.pos.z;
      const desiredYaw = Math.atan2(-dx, -dz);
      const distHz = Math.hypot(dx, dz);

      const raw = neutralInput(desiredYaw, -0.04);
      raw.moveForward = 1;
      raw.ski = distHz > 18;
      // Gently jet over ridges when needed or climbing toward stand
      const targetY = target.y + 1.2;
      raw.jet = h.pos.y < targetY - 1.5 && h.energy > 28;
      raw.downjet = !raw.jet && h.pos.y > targetY + 8 && h.energy > 35;

      const prepared = tt.prepareInputForStep(raw);
      const events = world.step(prepared, SIM_DT);
      const fin = tt.recordPostStep(world.getHuman(), events);
      if (fin) {
        summary = fin;
        break;
      }
    }

    expect(summary).not.toBeNull();
    if (!summary) return;
    expect(summary.timeMs).toBeGreaterThan(2000);
    expect(summary.grabSplitMs).toBeGreaterThan(500);
    expect(summary.grabSplitMs).toBeLessThan(summary.timeMs);
    expect(summary.ghostFrames.length).toBeGreaterThan(20);
    expect(summary.inputFrames.length).toBeGreaterThan(200);

    // 1. Verify compact BP1 visual ghost round-trip + interpolation
    const bp1 = await encodeGhostBP1(summary.ghostFrames);
    expect(bp1.startsWith('BP1:')).toBe(true);
    const decodedGhost = await decodeGhostBP1(bp1);
    expect(decodedGhost.length).toBe(summary.ghostFrames.length);
    const midTime = summary.timeMs / 2000;
    const sampled = sampleGhostAtTime(decodedGhost, midTime);
    expect(sampled).not.toBeNull();
    expect(Number.isFinite(sampled?.x)).toBe(true);

    // 2. Verify BP2 deterministic 120 Hz input proof round-trip + BIT-EXACT SIM ✓ verification!
    const stateHash = computeWorldStateHash(world);
    const bp2 = await encodeInputProof({
      simVersion: SIM_VERSION,
      mapId: summary.mapId,
      armorClass: summary.armorClass,
      pack: summary.pack,
      weapons: summary.weapons,
      seed: summary.seed,
      timeMs: summary.timeMs,
      grabSplitMs: summary.grabSplitMs,
      stateHash,
      frames: summary.inputFrames,
    });
    expect(bp2.startsWith('BP2:')).toBe(true);

    const verified = await verifyTimeTrialProof(bp2);
    expect(verified.valid).toBe(true);
    expect(verified.verifiedTimeMs).toBe(summary.timeMs);
    expect(verified.verifiedGrabSplitMs).toBe(summary.grabSplitMs);
    expect(verified.stateHash).toBe(stateHash);

    // 3. Anti-cheat integrity check: tampering with claimed finish time MUST fail SIM verification!
    const decodedProof = await decodeInputProof(bp2);
    const tamperedBp2 = await encodeInputProof({
      ...decodedProof,
      timeMs: Math.max(1000, decodedProof.timeMs - 500),
    });
    const tamperedResult = await verifyTimeTrialProof(tamperedBp2);
    expect(tamperedResult.valid).toBe(false);
    expect(tamperedResult.reason).toContain('mismatch');
  });
});
