import { describe, expect, it } from 'vitest';
import { getMapById, setActiveCustomMap } from '../src/content/maps';
import { applyDamageToBaseObject } from '../src/sim/baseObjects';
import {
  applyForgeBrush,
  buildMapDefinitionFromForge,
  createForgeTemplate,
  FORGE_GRID,
} from '../src/sim/customMap';
import { len3, MS_TO_KMH, SIM_DT } from '../src/sim/detMath';
import { neutralInput, type SimEvent } from '../src/sim/types';
import { applyDamageToVehicle } from '../src/sim/vehicles';
import { GameWorld } from '../src/sim/world';
import { decodeForgeMapBPM1, encodeForgeMapBPM1 } from '../src/storage/atprotoMaps';

describe('Phase 5: Tribes 2 Base Play, Vehicles & Map Forge', () => {
  it('cuts team power on Base Generator destruction and restores power via [E] Field Repair', () => {
    const map = getMapById('katabatic-spire');
    const world = new GameWorld(
      {
        mode: 'ctf',
        basePlayEnabled: true,
        seed: 5001,
      },
      map,
    );

    expect(world.baseObjects.length).toBe(12); // 6 structures per team
    expect(world.vehicles.length).toBe(6); // Grav Cycle + Shrike + Beowulf per team
    expect(world.teamPower).toEqual([true, true]);

    const dsGen = world.baseObjects.find((o) => o.team === 0 && o.kind === 'generator');
    const dsTurret = world.baseObjects.find((o) => o.team === 0 && o.kind === 'turret');
    expect(dsGen).toBeDefined();
    expect(dsTurret).toBeDefined();
    if (!dsGen || !dsTurret) return;

    // Enemy Blood Eagle player destroys Diamond Sword's Generator
    const enemy = world.players.find((p) => p.team === 1);
    expect(enemy).toBeDefined();
    if (!enemy) return;

    const events: SimEvent[] = [];
    const fakeCtx = {
      map,
      players: world.players,
      flags: world.flags,
      drones: world.drones,
      baseObjects: world.baseObjects,
      vehicles: world.vehicles,
      projectiles: world.projectiles,
      events,
      timeSec: world.timeSec,
      freeForAll: false,
      nextProjectileId: () => 9999,
      onPlayerKilled: () => {},
    };

    applyDamageToBaseObject(dsGen, 2500, enemy.id, 1, 'fusion_mortar', true, fakeCtx);
    expect(dsGen.hp).toBe(0);
    expect(events.some((e) => e.type === 'base_destroyed')).toBe(true);

    // Step one tick: team 0 loses power across Generator, Turrets, Sensor, Inventory, VPad!
    world.step(neutralInput(), SIM_DT);
    expect(world.teamPower[0]).toBe(false);
    expect(world.teamPower[1]).toBe(true);
    expect(dsTurret.powered).toBe(false);

    // Friendly human stands next to destroyed DS Generator and holds [E] (interact) for ~2.6s
    const h = world.getHuman();
    h.pos = { x: dsGen.pos.x + 3, y: dsGen.pos.y + 1, z: dsGen.pos.z };
    h.vel = { x: 0, y: 0, z: 0 };

    let sawRepairedEvent = false;
    for (let i = 0; i < 320; i++) {
      const evs = world.step({ ...neutralInput(), interact: true }, SIM_DT);
      if (evs.some((e) => e.type === 'base_repaired')) sawRepairedEvent = true;
    }

    expect(sawRepairedEvent).toBe(true);
    expect(world.teamPower[0]).toBe(true);
    expect(dsTurret.powered).toBe(true);
    expect(dsGen.hp).toBeGreaterThanOrEqual(dsGen.maxHp * 0.25);
  });

  it('resupplies HP, Energy & Grenades on Inventory Pad and fires automated Base Turrets at enemies', () => {
    const map = getMapById('katabatic-spire');
    const world = new GameWorld(
      {
        mode: 'ctf',
        basePlayEnabled: true,
        seed: 5002,
      },
      map,
    );

    const h = world.getHuman();
    const invPad = world.baseObjects.find((o) => o.team === 0 && o.kind === 'inventory');
    expect(invPad).toBeDefined();
    if (!invPad) return;

    // Deplete player resources & move onto powered friendly Inventory Pad
    h.hp = 250;
    h.energy = 10;
    h.grenadeAmmo = 0;
    h.pos = { x: invPad.pos.x, y: invPad.pos.y + 0.5, z: invPad.pos.z };
    h.vel = { x: 0, y: 0, z: 0 };

    const resupplyEvents = world.step(neutralInput(), SIM_DT);
    expect(resupplyEvents.some((e) => e.type === 'resupply')).toBe(true);
    expect(h.hp).toBe(h.maxHp);
    expect(h.grenadeAmmo).toBeGreaterThan(0);

    // Move an enemy right in front of a powered DS Base Turret and verify turret fires plasma bolts
    const dsTurret = world.baseObjects.find((o) => o.team === 0 && o.kind === 'turret');
    const enemy = world.players.find((p) => p.team === 1);
    expect(dsTurret).toBeDefined();
    expect(enemy).toBeDefined();
    if (!dsTurret || !enemy) return;

    dsTurret.fireCooldown = 0;
    enemy.pos = { x: dsTurret.pos.x, y: dsTurret.pos.y + 5, z: dsTurret.pos.z - 45 };
    enemy.vel = { x: 0, y: 0, z: 0 };

    let turretFired = false;
    for (let i = 0; i < 15; i++) {
      const evs = world.step(neutralInput(), SIM_DT);
      if (evs.some((e) => e.type === 'weapon_fire' && e.actorId === -(2000 + dsTurret.id))) {
        turretFired = true;
        break;
      }
    }
    expect(turretFired).toBe(true);
  });

  it('mounts, flies, roadkills with Shrike VTOL, drives Grav Cycle, and ejects from destroyed Beowulf', () => {
    const map = getMapById('katabatic-spire');
    const world = new GameWorld(
      {
        mode: 'ctf',
        basePlayEnabled: true,
        seed: 5003,
      },
      map,
    );

    const h = world.getHuman();
    const shrike = world.vehicles.find((v) => v.team === 0 && v.kind === 'shrike');
    expect(shrike).toBeDefined();
    if (!shrike) return;

    // 1. Walk beside Shrike and press [E] (rising-edge interact) to mount
    h.pos = { x: shrike.pos.x + 2, y: shrike.pos.y, z: shrike.pos.z };
    const enterEvents = world.step({ ...neutralInput(0, 0.14), interact: true }, SIM_DT);
    expect(enterEvents.some((e) => e.type === 'vehicle_enter')).toBe(true);
    expect(h.vehicleId).toBe(shrike.id);
    expect(shrike.driverId).toBe(h.id);

    // 2. Fly Shrike forward & upward with afterburner + fire wing cannons
    let firedWingCannon = false;
    for (let i = 0; i < 180; i++) {
      const evs = world.step(
        {
          ...neutralInput(0, 0.12),
          moveForward: 1,
          jet: true,
          fire: i === 20,
        },
        SIM_DT,
      );
      if (evs.some((e) => e.type === 'weapon_fire' && e.actorId === h.id)) {
        firedWingCannon = true;
      }
    }
    const shrikeSpeedKmh = len3(shrike.vel.x, shrike.vel.y, shrike.vel.z) * MS_TO_KMH;
    expect(firedWingCannon).toBe(true);
    expect(shrikeSpeedKmh).toBeGreaterThan(170);

    // 3. Score a high-speed SHRIKE ROADKILL! against an enemy directly in flight path
    const victim = world.players.find((p) => p.team === 1 && p.alive);
    expect(victim).toBeDefined();
    if (!victim) return;
    victim.pos = {
      x: shrike.pos.x + shrike.vel.x * SIM_DT,
      y: shrike.pos.y + shrike.vel.y * SIM_DT,
      z: shrike.pos.z + shrike.vel.z * SIM_DT,
    };
    const ramEvents = world.step({ ...neutralInput(0, 0.12), moveForward: 1 }, SIM_DT);
    expect(ramEvents.some((e) => e.type === 'accolade' && e.label === 'SHRIKE ROADKILL!')).toBe(
      true,
    );

    // 4. Eject cleanly with rising-edge [E] and verify velocity inheritance
    world.step(neutralInput(), SIM_DT); // release interact
    const ejectEvents = world.step({ ...neutralInput(), interact: true }, SIM_DT);
    expect(ejectEvents.some((e) => e.type === 'vehicle_exit')).toBe(true);
    expect(h.vehicleId).toBeNull();
    expect(len3(h.vel.x, h.vel.y, h.vel.z) * MS_TO_KMH).toBeGreaterThan(100);

    // 5. Mount Beowulf Tank and verify lethal damage destroys tank and safely ejects driver
    const beowulf = world.vehicles.find((v) => v.team === 0 && v.kind === 'beowulf');
    expect(beowulf).toBeDefined();
    if (!beowulf) return;
    world.step(neutralInput(), SIM_DT);
    h.pos = { x: beowulf.pos.x + 2, y: beowulf.pos.y, z: beowulf.pos.z };
    world.step({ ...neutralInput(), interact: true }, SIM_DT);
    expect(h.vehicleId).toBe(beowulf.id);

    const dmgEvents: SimEvent[] = [];
    applyDamageToVehicle(beowulf, 3200, victim.id, 1, 'fusion_mortar', true, {
      map,
      players: world.players,
      flags: world.flags,
      drones: world.drones,
      baseObjects: world.baseObjects,
      vehicles: world.vehicles,
      projectiles: world.projectiles,
      events: dmgEvents,
      timeSec: world.timeSec,
      freeForAll: false,
      nextProjectileId: () => 8888,
      onPlayerKilled: () => {},
    });
    expect(beowulf.alive).toBe(false);
    expect(h.vehicleId).toBeNull();
    expect(dmgEvents.some((e) => e.type === 'vehicle_destroyed')).toBe(true);
  });

  it('sculpts symmetric CTF Map Forge terrain, compiles smooth Catmull-Rom arena, and round-trips BPM1:', async () => {
    const forged = createForgeTemplate('twin-bowls', 'volcanic');
    forged.title = 'Obsidian Pipe';

    // Apply mirrored bowl + spire stamps
    applyForgeBrush(forged, {
      tool: 'bowl',
      gx: 8,
      gz: 11,
      radiusCells: 3.5,
      strength: 12,
      mirrorCtf: true,
    });
    applyForgeBrush(forged, {
      tool: 'spire',
      gx: 10,
      gz: 7,
      radiusCells: 2.0,
      strength: 10,
      mirrorCtf: true,
    });

    // Verify exact 180-degree CTF height symmetry across entire 33x33 grid!
    for (let gz = 0; gz < FORGE_GRID; gz++) {
      for (let gx = 0; gx < FORGE_GRID; gx++) {
        const a = forged.heights[gz * FORGE_GRID + gx];
        const b = forged.heights[(FORGE_GRID - 1 - gz) * FORGE_GRID + (FORGE_GRID - 1 - gx)];
        expect(Math.abs(a - b)).toBeLessThan(0.01);
      }
    }

    // Round-trip compact BPM1: binary codec
    const bpmCode = await encodeForgeMapBPM1(forged);
    expect(bpmCode.startsWith('BPM1:')).toBe(true);
    expect(bpmCode.length).toBeLessThan(3500);

    const decoded = await decodeForgeMapBPM1(bpmCode);
    expect(decoded.title).toBe('Obsidian Pipe');
    expect(decoded.biome).toBe('volcanic');
    expect(decoded.structures.length).toBe(forged.structures.length);
    for (let i = 0; i < FORGE_GRID * FORGE_GRID; i++) {
      expect(Math.abs(decoded.heights[i] - forged.heights[i])).toBeLessThan(0.1);
    }

    // Reject tampered CRC32 BPM1 code
    const lastChar = bpmCode.slice(-1);
    const tampered = bpmCode.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');
    await expect(decodeForgeMapBPM1(tampered)).rejects.toThrow();

    // Compile live Catmull-Rom MapDefinition & verify finite smooth downhill skiing!
    const compiled = buildMapDefinitionFromForge(decoded);
    setActiveCustomMap(compiled);
    expect(getMapById('custom').name).toBe('Obsidian Pipe');
    expect(compiled.theme.biome).toBe('volcanic');

    const world = new GameWorld({ mode: 'ctf', basePlayEnabled: true, seed: 5004 }, compiled);
    const h = world.getHuman();
    for (let i = 0; i < 240; i++) {
      world.step(
        {
          ...neutralInput(0, -0.05),
          moveForward: 1,
          ski: true,
          downjet: i > 40 && i < 160,
        },
        SIM_DT,
      );
    }
    expect(Number.isFinite(h.pos.x)).toBe(true);
    expect(Number.isFinite(h.pos.y)).toBe(true);
    expect(Number.isFinite(h.pos.z)).toBe(true);
    expect(h.topSpeedKmh).toBeGreaterThan(95);
  });
});
