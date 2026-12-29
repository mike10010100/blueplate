import { describe, expect, it } from 'vitest';
import { computeBallisticPreview, solveBallisticLead } from '../src/render/ballistics';
import { len3, MS_TO_KMH, SIM_DT } from '../src/sim/detMath';
import { KATABATIC_SPIRE } from '../src/sim/terrain';
import { neutralInput } from '../src/sim/types';
import { GameWorld } from '../src/sim/world';
import { VgsController } from '../src/ui/vgs';

describe('blueplate 120 Hz skiing, downjet, and impulse physics', () => {
  it('accelerates immediately off the Katabatic launch apron out of spawn (>140 km/h in 3s)', () => {
    const world = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
    const h = world.getHuman();
    const inp = neutralInput(h.yaw, -0.06);
    inp.ski = true;
    inp.moveForward = 1;

    let peakKmh = 0;
    for (let i = 0; i < 360; i++) {
      world.step(inp, SIM_DT);
      const kmh = len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH;
      if (kmh > peakKmh) peakKmh = kmh;
    }

    expect(peakKmh).toBeGreaterThan(140);
  });

  it('accelerates smoothly downhill into Katabatic Spire bowl while skiing', () => {
    const world = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
    const h = world.getHuman();
    // Place on the high west crag ridge descending into the X=-170 flank U-bowl
    h.pos = { x: -92, y: KATABATIC_SPIRE.heightAt(-92, 40) + 1.5, z: 40 };
    h.vel = { x: -16, y: 0, z: -14 };

    const inp = neutralInput(0.75, -0.1);
    inp.ski = true;
    inp.moveForward = 1;

    let peakKmh = 0;
    for (let i = 0; i < 480; i++) {
      world.step(inp, SIM_DT);
      const kmh = len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH;
      if (kmh > peakKmh) peakKmh = kmh;
    }

    expect(Number.isFinite(h.pos.x)).toBe(true);
    expect(Number.isFinite(h.pos.y)).toBe(true);
    expect(peakKmh).toBeGreaterThan(150);
  });

  it('Legions Downjet pack plunges into bowls faster and boosts speed over passive gravity', () => {
    const runDive = (useDownjet: boolean) => {
      const w = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
      const h = w.getHuman();
      // Start airborne above the steep back-bowl slope descending toward the base valley
      h.pos = { x: 0, y: KATABATIC_SPIRE.heightAt(0, 420) + 16, z: 420 };
      h.vel = { x: 0, y: 0, z: -18 };
      let peakKmh = 0;
      for (let i = 0; i < 300; i++) {
        const inp = neutralInput(0, -0.15);
        inp.ski = true;
        inp.downjet = useDownjet && i < 180;
        w.step(inp, SIM_DT);
        const kmh = len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH;
        if (kmh > peakKmh) peakKmh = kmh;
      }
      return { peakKmh, endEnergy: h.energy };
    };

    const passive = runDive(false);
    const downjet = runDive(true);
    expect(downjet.peakKmh).toBeGreaterThan(passive.peakKmh + 18);
    expect(downjet.endEnergy).toBeLessThan(passive.endEnergy);
  });

  it('Spinfusor disc-jump and Impact Nitron deliver strong deterministic self-impulse', () => {
    const testSelfBoost = (useNitron: boolean) => {
      const w = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
      const h = w.getHuman();
      const startZ = 280;
      h.pos = { x: 0, y: KATABATIC_SPIRE.heightAt(0, startZ) + 0.1, z: startZ };
      h.vel = { x: 0, y: 0, z: -20 };

      // Aim behind and down at skis while skiing forward (-Z)
      const boostInp = neutralInput(Math.PI, -0.82);
      boostInp.ski = true;
      if (useNitron) boostInp.grenade = true;
      else boostInp.fire = true;
      w.step(boostInp, SIM_DT);

      const skiInp = neutralInput(0, 0);
      skiInp.ski = true;
      let peakHoriz = 0;
      for (let i = 0; i < 45; i++) {
        w.step(skiInp, SIM_DT);
        const hSpd = Math.hypot(h.vel.x, h.vel.z);
        if (hSpd > peakHoriz) peakHoriz = hSpd;
      }
      return peakHoriz;
    };

    const discHoriz = testSelfBoost(false);
    const nitronHoriz = testSelfBoost(true);
    expect(discHoriz).toBeGreaterThan(33); // +13+ m/s horizontal surge from 20 m/s!
    expect(nitronHoriz).toBeGreaterThan(36); // Nitron gives even stronger horizontal impulse!
  });

  it('awards BLUE PLATE SPECIAL on midair Spinfusor direct hit', () => {
    const w = new GameWorld({ mode: 'tdm', botsPerTeam: 1, seed: 42 });
    const h = w.getHuman();
    const enemy = w.players.find((p) => p.team !== h.team);
    expect(enemy).toBeDefined();
    if (!enemy) return;

    // Place shooter & airborne target 14m apart in clear air
    const baseY = KATABATIC_SPIRE.heightAt(0, 0) + 18;
    h.pos = { x: 0, y: baseY, z: 14 };
    h.vel = { x: 0, y: 0, z: 0 };
    enemy.pos = { x: 0, y: baseY, z: 0 };
    enemy.vel = { x: 0, y: 0, z: 0 };
    enemy.grounded = false;

    const inp = neutralInput(0, -0.05);
    inp.fire = true;
    let sawBluePlate = false;
    for (let i = 0; i < 45; i++) {
      const evs = w.step(i === 0 ? inp : neutralInput(0, 0), SIM_DT);
      if (evs.some((e) => e.type === 'accolade' && e.label === 'BLUE PLATE SPECIAL')) {
        sawBluePlate = true;
      }
    }
    expect(sawBluePlate).toBe(true);
    expect(h.bluePlates).toBeGreaterThanOrEqual(1);
  });

  it('is bit-exact deterministic across identical 120 Hz runs and stable with 5v5 skiing bots', () => {
    const runMatch = () => {
      const w = new GameWorld({
        mode: 'ctf',
        botsPerTeam: 5,
        botDifficulty: 'shazbot',
        seed: 9001,
      });
      for (let i = 0; i < 600; i++) {
        const inp = neutralInput(Math.sin(i * 0.01) * 0.25, -0.05);
        inp.ski = true;
        inp.jet = i % 120 < 40;
        inp.moveForward = 1;
        w.step(inp, SIM_DT);
      }
      return w;
    };

    const a = runMatch();
    const b = runMatch();

    expect(a.players.length).toBe(10);
    for (let i = 0; i < a.players.length; i++) {
      expect(a.players[i].pos).toEqual(b.players[i].pos);
      expect(a.players[i].vel).toEqual(b.players[i].vel);
      expect(a.players[i].hp).toBe(b.players[i].hp);
      expect(Number.isFinite(a.players[i].pos.x)).toBe(true);
      expect(Number.isFinite(a.players[i].pos.y)).toBe(true);
      expect(Number.isFinite(a.players[i].pos.z)).toBe(true);
    }

    // Bots actually ski fast!
    const fastestBot = Math.max(...a.players.filter((p) => p.isBot).map((p) => p.topSpeedKmh));
    expect(fastestBot).toBeGreaterThan(95);
  });

  it('resolves iconic VGS quick-chat macros cleanly', () => {
    const vgs = new VgsController();
    expect(vgs.handleKey('V')).toBeNull();
    expect(vgs.isOpen()).toBe(true);
    expect(vgs.handleKey('G')).toBeNull();
    const shazbot = vgs.handleKey('S');
    expect(shazbot?.code).toBe('VGS');
    expect(shazbot?.text).toBe('Shazbot!');
    expect(vgs.isOpen()).toBe(false);

    vgs.handleKey('V');
    vgs.handleKey('G');
    vgs.handleKey('T');
    const taunt = vgs.handleKey('G');
    expect(taunt?.code).toBe('VGTG');
    expect(taunt?.text).toBe('I am the greatest!');
  });

  it('vectors jetpack and downjet thrust in desired air-steering direction at high speed', () => {
    const worldJet = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
    const pJet = worldJet.getHuman();
    // Airborne at 220 km/h heading straight -Z (yaw = 0)
    pJet.pos = { x: 0, y: worldJet.map.heightAt(0, 0) + 45, z: 0 };
    pJet.vel = { x: 0, y: 2, z: -61 };
    pJet.grounded = false;

    for (let i = 0; i < 96; i++) {
      worldJet.step({ ...neutralInput(0, 0), jet: true, moveRight: 1 }, SIM_DT);
    }
    const turnDegJet = (Math.atan2(pJet.vel.x, -pJet.vel.z) * 180) / Math.PI;
    expect(pJet.vel.y).toBeGreaterThan(8); // Still climbs strongly upward!
    expect(turnDegJet).toBeGreaterThan(28); // Crisp vectored aerial carving!
    expect(Math.hypot(pJet.vel.x, pJet.vel.z) * MS_TO_KMH).toBeGreaterThan(190);

    // Same test for Downjet + Left air-steering dive
    const worldDive = new GameWorld({ mode: 'sandbox', humanClass: 'light', humanPack: 'downjet' });
    const pDive = worldDive.getHuman();
    pDive.pos = { x: 0, y: worldDive.map.heightAt(0, 0) + 75, z: 0 };
    pDive.vel = { x: 0, y: 0, z: -61 };
    pDive.grounded = false;

    for (let i = 0; i < 84; i++) {
      worldDive.step({ ...neutralInput(0, 0), downjet: true, moveRight: -1 }, SIM_DT);
    }
    const turnDegDive = (Math.atan2(-pDive.vel.x, -pDive.vel.z) * 180) / Math.PI;
    expect(pDive.vel.y).toBeLessThan(-25); // Dives sharply downward!
    expect(turnDegDive).toBeGreaterThan(20); // Actively steers dive trajectory left!
  });

  it('predicts exact velocity-inherited terrain impacts, enemy splash locks, and 3-iteration lead intercepts', () => {
    const world = new GameWorld({ mode: 'ctf', humanClass: 'light', humanPack: 'downjet' });
    const h = world.getHuman();
    // Open Katabatic bowl apron (clear of central arch)
    h.pos = { x: -45, y: world.map.heightAt(-45, 110) + 22, z: 110 };
    h.yaw = 0;
    h.pitch = -0.34; // Aimed down at the open bowl floor ahead (-Z)
    h.vel = { x: 55, y: 0, z: 0 }; // Carving 198 km/h sideways!

    const preview = computeBallisticPreview(world, h);
    expect(preview).not.toBeNull();
    expect(preview?.hit).toBe(true);
    // 50% velocity inheritance deflects predicted impact sharply right (+X) and > 10° off aim axis!
    expect((preview?.impactPos.x ?? -45) - h.pos.x).toBeGreaterThan(8);
    expect(preview?.inheritanceDeflectDeg ?? 0).toBeGreaterThan(10);

    // Placing an enemy inside the predicted splash ring triggers enemyInSplash!
    const enemy = world.players.find((pl) => pl.team !== h.team);
    expect(enemy).toBeDefined();
    if (enemy && preview) {
      enemy.alive = true;
      enemy.pos = {
        x: preview.impactPos.x + 3.5,
        y: world.map.heightAt(preview.impactPos.x + 3.5, preview.impactPos.z),
        z: preview.impactPos.z,
      };
      const lockedPreview = computeBallisticPreview(world, h);
      expect(lockedPreview?.enemyInSplash).toBe(true);
    }

    // 3-iteration ballistic lead solver leads ahead of a lateral target and compensates for shooter inheritance
    const lead = solveBallisticLead({
      shooterPos: { x: 0, y: 40, z: 0 },
      shooterVel: { x: 0, y: 0, z: 0 },
      targetPos: { x: 0, y: 40, z: -90 },
      targetVel: { x: 30, y: 0, z: 0 },
      targetGrounded: true,
      projSpeed: 90,
      inheritance: 0.5,
      gravityScale: 0,
      map: world.map,
    });
    expect(lead.x).toBeGreaterThan(28); // Leads ~1s * 30 m/s ahead to the right!
    expect(lead.flightSec).toBeGreaterThan(0.95);
  });
});
