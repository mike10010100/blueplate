import { describe, expect, it } from 'vitest';
import { ARMOR_CLASSES } from '../src/content/loadouts';
import { computeBotInput } from '../src/sim/ai';
import { applyDamageToBaseObject } from '../src/sim/baseObjects';
import { DetRng, len3, MS_TO_KMH, SIM_DT } from '../src/sim/detMath';
import { KATABATIC_SPIRE, resolveStructureCollisions } from '../src/sim/terrain';
import { neutralInput, type SimEvent, type StaticBox } from '../src/sim/types';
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

  it('uses vertical capsule hitboxes matching helmet-to-boot exo-suit geometry', () => {
    const testShot = (offsetX: number, targetYOffset: number) => {
      const w = new GameWorld({ mode: 'tdm', botsPerTeam: 1, seed: 77 });
      const h = w.getHuman();
      const enemy = w.players.find((p) => p.team !== h.team);
      expect(enemy).toBeDefined();
      if (!enemy) return false;

      const armor = ARMOR_CLASSES[h.armorClass];
      const baseY = KATABATIC_SPIRE.heightAt(0, 0) + 28;
      // Place shooter so projectile muzzle (y + eyeHeight - 0.14) travels horizontally at targetYOffset above enemy feet
      const enemyFeetY = baseY + (armor.eyeHeight - 0.14) - targetYOffset;
      h.pos = { x: 0, y: baseY, z: 14 };
      h.vel = { x: 0, y: 0, z: 0 };
      h.fireCooldown = 0;
      enemy.pos = { x: offsetX, y: enemyFeetY, z: 0 };
      enemy.vel = { x: 0, y: 0, z: 0 };
      enemy.grounded = false;

      const fireInp = neutralInput(0, 0);
      fireInp.fire = true;
      let directHit = false;
      for (let i = 0; i < 40; i++) {
        const evs = w.step(i === 0 ? fireInp : neutralInput(0, 0), SIM_DT);
        if (
          evs.some(
            (e) =>
              e.type === 'hit' &&
              e.actorId === h.id &&
              e.targetId === enemy.id &&
              Boolean(e.isDirect),
          )
        ) {
          directHit = true;
        }
      }
      return directHit;
    };

    const enemyArmor = ARMOR_CLASSES.light;
    expect(testShot(0, enemyArmor.height - 0.15)).toBe(true); // Helmet direct hit
    expect(testShot(0, 0.25)).toBe(true); // Ski-boot direct hit
    expect(testShot(enemyArmor.radius + 1.1, enemyArmor.height * 0.5)).toBe(false); // Clean lateral miss
  });

  it('drops collectible nuggets on kill, heals/refills on pickup, and punts dropped flags on splash', () => {
    const w = new GameWorld({ mode: 'ctf', botsPerTeam: 2, seed: 88 });
    const h = w.getHuman();
    const enemy = w.players.find((p) => p.team !== h.team);
    expect(enemy).toBeDefined();
    if (!enemy) return;

    const baseY = KATABATIC_SPIRE.heightAt(0, 0) + 18;
    h.pos = { x: 0, y: baseY, z: 12 };
    h.vel = { x: 0, y: 0, z: 0 };
    h.hp = 500;
    h.grenadeAmmo = 1;
    h.fireCooldown = 0;
    enemy.pos = { x: 0, y: baseY, z: 0 };
    enemy.vel = { x: 0, y: 0, z: 0 };
    enemy.hp = 100;
    enemy.fireCooldown = 99;

    // Kill enemy -> spawns collectible nugget!
    for (let i = 0; i < 40 && enemy.alive; i++) {
      w.step(i === 0 ? { ...neutralInput(0, 0), fire: true } : neutralInput(0, 0), SIM_DT);
    }
    expect(enemy.alive).toBe(false);
    expect(h.alive).toBe(true);
    expect(w.nuggets.length).toBeGreaterThanOrEqual(1);

    // Move human onto nugget -> heals +35% HP & +1 grenade!
    const nug = w.nuggets[0];
    const hpBeforePickup = h.hp;
    h.pos = { x: nug.pos.x, y: nug.pos.y, z: nug.pos.z };
    h.vel = { x: 0, y: 0, z: 0 };
    const pickupEvs = w.step(neutralInput(0, 0), SIM_DT);
    expect(pickupEvs.some((e) => e.type === 'pickup' && e.actorId === h.id)).toBe(true);
    expect(h.hp).toBeGreaterThan(hpBeforePickup + 200);
    expect(h.grenadeAmmo).toBe(2);

    // Flag punting: drop enemy flag at ground level, fire Spinfusor beside it -> launches upward!
    const fl = w.flags[1];
    fl.atHome = false;
    fl.carrierId = null;
    fl.returnTimer = 30.0;
    const fz = 40;
    const fy = KATABATIC_SPIRE.heightAt(0, fz);
    fl.pos = { x: 0, y: fy + 0.6, z: fz };
    fl.vel = { x: 0, y: 0, z: 0 };
    h.pos = { x: 0, y: fy + 0.5, z: fz + 8 };
    h.vel = { x: 0, y: 0, z: 0 };
    h.fireCooldown = 0;
    for (let i = 0; i < 35; i++) {
      w.step(i === 0 ? { ...neutralInput(0, -0.22), fire: true } : neutralInput(0, 0), SIM_DT);
    }
    expect(fl.vel.y).toBeGreaterThan(4.0);
  });

  it('awards HIGH-SPEED GRAB, FLAG DEFENDER, and GENERHATER accolades and reloads 40-round Chaingun', () => {
    const w = new GameWorld({ mode: 'ctf', botsPerTeam: 2, basePlayEnabled: true, seed: 91 });
    const h = w.getHuman();
    const enemyFlag = w.flags[1];

    // 1. HIGH-SPEED GRAB (>= 180 km/h)
    h.pos = { x: enemyFlag.pos.x, y: enemyFlag.pos.y, z: enemyFlag.pos.z };
    h.vel = { x: 0, y: 0, z: -56 }; // ~201 km/h!
    const grabEvs = w.step(neutralInput(0, 0), SIM_DT);
    expect(grabEvs.some((e) => e.type === 'accolade' && e.label === 'HIGH-SPEED GRAB')).toBe(true);

    // 2. GENERHATER on destroying enemy generator
    const beGen = w.baseObjects.find((o) => o.team === 1 && o.kind === 'generator');
    expect(beGen).toBeDefined();
    if (beGen) {
      const evs: SimEvent[] = [];
      applyDamageToBaseObject(beGen, 3000, h.id, 0, 'fusion_mortar', true, {
        map: w.map,
        players: w.players,
        flags: w.flags,
        drones: w.drones,
        baseObjects: w.baseObjects,
        vehicles: w.vehicles,
        projectiles: w.projectiles,
        events: evs,
        timeSec: w.timeSec,
        nextProjectileId: () => 5000,
        onPlayerKilled: () => {},
      });
      expect(evs.some((e) => e.type === 'accolade' && e.label === 'GENERHATER')).toBe(true);
    }

    // 3. FLAG DEFENDER on killing enemy carrying DS flag
    const enemy = w.players.find((p) => p.team === 1);
    expect(enemy).toBeDefined();
    if (enemy) {
      const dsFlag = w.flags[0];
      dsFlag.carrierId = enemy.id;
      dsFlag.atHome = false;
      enemy.carryingFlagTeam = 0;
      const baseY = KATABATIC_SPIRE.heightAt(0, 0) + 18;
      h.pos = { x: 0, y: baseY, z: 12 };
      h.vel = { x: 0, y: 0, z: 0 };
      h.fireCooldown = 0;
      enemy.pos = { x: 0, y: baseY, z: 0 };
      enemy.vel = { x: 0, y: 0, z: 0 };
      enemy.hp = 100;
      let sawDefender = false;
      for (let i = 0; i < 40; i++) {
        const evs = w.step(
          i === 0 ? { ...neutralInput(0, 0), fire: true } : neutralInput(0, 0),
          SIM_DT,
        );
        if (evs.some((e) => e.type === 'accolade' && e.label === 'FLAG DEFENDER')) {
          sawDefender = true;
        }
      }
      expect(sawDefender).toBe(true);
    }

    // 4. Chaingun 40-round magazine triggers reload and refills cleanly
    w.setHumanLoadout('light', 'downjet', ['light_spinfusor', 'chaingun']);
    expect(h.ammoInMag[1]).toBe(40);
    for (let i = 0; i < 650 && h.reloadTimer <= 0; i++) {
      w.step({ ...neutralInput(0, 0), weaponSlot: 1, fire: true }, SIM_DT);
    }
    expect(h.reloadTimer).toBeGreaterThan(0);
    for (let i = 0; i < 200; i++) {
      w.step({ ...neutralInput(0, 0), weaponSlot: 1, fire: false }, SIM_DT);
    }
    expect(h.reloadTimer).toBe(0);
    expect(h.ammoInMag[1]).toBe(40);
  });

  it('respects LOS in bot AI and elevates players smoothly onto sloped ski-ramps', () => {
    const w = new GameWorld({ mode: 'ctf', botsPerTeam: 5, basePlayEnabled: true, seed: 105 });
    const bot = w.players.find((p) => p.isBot && p.team === 0);
    const enemy = w.players.find((p) => p.team === 1);
    expect(bot).toBeDefined();
    expect(enemy).toBeDefined();
    if (!bot || !enemy) return;

    // Place bot and enemy on opposite sides of Katabatic's thick central cliff mound (no LOS!)
    bot.botRole = 'duelist';
    bot.botBoostTimer = 99;
    bot.pos = { x: -135, y: KATABATIC_SPIRE.heightAt(-135, 0) + 1.0, z: 0 };
    enemy.pos = { x: -40, y: KATABATIC_SPIRE.heightAt(-40, 0) + 1.0, z: 0 };
    const botInp = computeBotInput(
      bot,
      [bot, enemy],
      w.flags,
      w.map,
      'ctf',
      'veteran',
      new DetRng(1),
      SIM_DT,
      w.baseObjects,
      w.vehicles,
      10,
    );
    expect(botInp.fire).toBe(false);

    // Ramp collision lifts player linearly along wedge surface
    const ramp: StaticBox = {
      id: 'test-ramp',
      minX: -5,
      maxX: 5,
      minY: 0,
      maxY: 10,
      minZ: 0,
      maxZ: 20,
      colorHex: 0xffffff,
      kind: 'ramp',
      rampDir: '+z',
    };
    const pos = { x: 0, y: 4.5, z: 10 };
    const vel = { x: 0, y: -2, z: 20 };
    const res = resolveStructureCollisions(pos, vel, 0.8, 2.0, [ramp], true);
    expect(res.hitFloor).toBe(true);
    expect(pos.y).toBeCloseTo(5.0, 2);
    expect(vel.y).toBeGreaterThan(0); // Redirected upward along ramp slope!
  });
});
