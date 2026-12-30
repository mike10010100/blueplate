import { ARMOR_CLASSES, GRENADES, getEffectiveMaxEnergy } from '../content/loadouts';
import type { CombatContext } from './combat';
import { clamp, dist3, normalize3, type Vec3 } from './detMath';
import type {
  BaseObjectState,
  MapDefinition,
  PlayerInput,
  PlayerState,
  TeamId,
  VehicleState,
} from './types';

/**
 * Spawns authentic Tribes 2 base infrastructure per team (Generator, 2x Base Turrets,
 * Radar Sensor, Inventory Station, and Vehicle Pad) snapped cleanly to map geometry!
 */
export function buildBaseObjectsForMap(map: MapDefinition): BaseObjectState[] {
  const out: BaseObjectState[] = [];
  let nextId = 1;

  for (let t = 0; t < 2; t++) {
    const team = t as TeamId;
    const f = map.flagHome[team];
    const sgn = team === 0 ? 1 : -1; // Team 0 (+Z) faces -Z; Team 1 (-Z) faces +Z
    const faceYaw = team === 0 ? 0 : Math.PI;
    const snapPos = (x: number, z: number): Vec3 => {
      // On elevated deck maps (Crossfire), keep base structures near deck altitude if inside deck X/Z
      const groundY = map.heightAt(x, z);
      const y =
        map.id === 'crossfire-platforms' && Math.abs(x) < 34 && Math.abs(z - f.z) < 20
          ? f.y - 1.4
          : groundY;
      return { x, y, z };
    };

    // 1. Base Power Generator (2200 HP) — placed inside the enterable hangar bay or lower cruiser deck!
    const genPos: Vec3 =
      map.id === 'crossfire-platforms'
        ? { x: 0, y: f.y - 13.6, z: f.z }
        : map.id === 'custom'
          ? snapPos(-20 * sgn, f.z + 20 * sgn)
          : { x: 0, y: map.heightAt(0, f.z + 34 * sgn), z: f.z + 34 * sgn };
    out.push({
      id: nextId++,
      team,
      kind: 'generator',
      label: team === 0 ? 'DS GENERATOR' : 'BE GENERATOR',
      pos: genPos,
      radius: 3.4,
      hp: 2200,
      maxHp: 2200,
      destructible: true,
      powered: true,
      yaw: faceYaw,
      pitch: 0,
      fireCooldown: 0,
      autoRecoverTimer: 0,
    });

    // 2. Twin Base Plasma Turrets flanking the front approach
    for (const side of [-1, 1]) {
      out.push({
        id: nextId++,
        team,
        kind: 'turret',
        label: team === 0 ? 'DS TURRET' : 'BE TURRET',
        pos: snapPos(side * 28, f.z - 22 * sgn),
        radius: 2.6,
        hp: 1100,
        maxHp: 1100,
        destructible: true,
        powered: true,
        yaw: faceYaw,
        pitch: 0,
        fireCooldown: 0.6 + (side > 0 ? 0.35 : 0),
        autoRecoverTimer: 0,
      });
    }

    // 3. Base Radar Sensor (extends team radar range while powered)
    out.push({
      id: nextId++,
      team,
      kind: 'sensor',
      label: team === 0 ? 'DS RADAR' : 'BE RADAR',
      pos: snapPos(22 * sgn, f.z + 20 * sgn),
      radius: 2.8,
      hp: 900,
      maxHp: 900,
      destructible: true,
      powered: true,
      yaw: faceYaw,
      pitch: 0,
      fireCooldown: 0,
      autoRecoverTimer: 0,
    });

    // 4. Inventory Resupply Station (refills HP, Energy & Nitrons/Grenades when powered)
    out.push({
      id: nextId++,
      team,
      kind: 'inventory',
      label: 'INVENTORY PAD',
      pos: snapPos(-18, f.z - 16 * sgn),
      radius: 3.2,
      hp: 1000,
      maxHp: 1000,
      destructible: false,
      powered: true,
      yaw: faceYaw,
      pitch: 0,
      fireCooldown: 0,
      autoRecoverTimer: 0,
    });

    // 5. Vehicle Launch Pad (hosts Grav Cycle, Shrike & Beowulf when powered)
    out.push({
      id: nextId++,
      team,
      kind: 'vpad',
      label: 'VEHICLE PAD',
      pos: snapPos(34, f.z - 16 * sgn),
      radius: 6.5,
      hp: 1000,
      maxHp: 1000,
      destructible: false,
      powered: true,
      yaw: faceYaw,
      pitch: 0,
      fireCooldown: 0,
      autoRecoverTimer: 0,
    });
  }

  return out;
}

export function applyDamageToBaseObject(
  obj: BaseObjectState,
  rawDamage: number,
  attackerId: number,
  attackerTeam: TeamId,
  weaponId: string,
  isDirect: boolean,
  ctx: CombatContext,
): void {
  if (!obj.destructible || obj.hp <= 0 || rawDamage <= 0) return;
  if (!ctx.freeForAll && attackerTeam === obj.team) return;

  const wasAlive = obj.hp > 0;
  obj.hp = Math.max(0, obj.hp - rawDamage);

  ctx.events.push({
    type: 'hit',
    timeSec: ctx.timeSec,
    actorId: attackerId,
    targetId: -(1000 + obj.id),
    weaponId,
    value: Math.round(rawDamage),
    isDirect,
    isMidair: false,
    pos: { x: obj.pos.x, y: obj.pos.y + 2.5, z: obj.pos.z },
  });

  if (wasAlive && obj.hp <= 0) {
    obj.autoRecoverTimer = obj.kind === 'generator' ? 55.0 : 45.0;
    const attacker = ctx.players.find((p) => p.id === attackerId);
    if (attacker) {
      attacker.score += obj.kind === 'generator' ? 300 : 150;
      if (obj.kind === 'generator' && attacker.team !== obj.team) {
        attacker.score += 250;
        ctx.events.push({
          type: 'accolade',
          timeSec: ctx.timeSec,
          actorId: attacker.id,
          team: obj.team,
          label: 'GENERHATER',
          value: 250,
          pos: { ...obj.pos },
        });
      }
    }

    ctx.events.push({
      type: 'explosion',
      timeSec: ctx.timeSec,
      pos: { x: obj.pos.x, y: obj.pos.y + 2.2, z: obj.pos.z },
      radius: obj.kind === 'generator' ? 14 : 9,
      colorHex: obj.team === 0 ? 0x38e8ff : 0xff365d,
      actorId: attackerId,
    });
    ctx.events.push({
      type: 'base_destroyed',
      timeSec: ctx.timeSec,
      actorId: attackerId,
      team: obj.team,
      label:
        obj.kind === 'generator'
          ? `${obj.team === 0 ? 'DIAMOND SWORD' : 'BLOOD EAGLE'} GENERATOR DESTROYED!`
          : `${obj.label} DESTROYED!`,
      pos: { ...obj.pos },
    });
  }
}

export function stepBaseObjects(
  dt: number,
  baseObjects: BaseObjectState[],
  teamPower: [boolean, boolean],
  players: PlayerState[],
  vehicles: VehicleState[],
  inputsByPlayerId: ReadonlyMap<number, PlayerInput>,
  ctx: CombatContext,
): void {
  if (baseObjects.length === 0) {
    teamPower[0] = true;
    teamPower[1] = true;
    return;
  }

  // 1. Update Generator auto-recovery + compute live teamPower
  const genAlive: [boolean, boolean] = [false, false];
  for (let i = 0; i < baseObjects.length; i++) {
    const obj = baseObjects[i];
    if (obj.destructible && obj.autoRecoverTimer > 0) {
      obj.autoRecoverTimer -= dt;
      if (obj.autoRecoverTimer <= 0) {
        obj.autoRecoverTimer = 0;
        obj.hp = obj.maxHp;
        ctx.events.push({
          type: 'base_repaired',
          timeSec: ctx.timeSec,
          team: obj.team,
          label: `${obj.label} BACK ONLINE!`,
          pos: { ...obj.pos },
        });
      }
    }
    if (obj.kind === 'generator' && obj.hp > 0 && obj.autoRecoverTimer <= 0) {
      genAlive[obj.team] = true;
    }
  }
  teamPower[0] = genAlive[0];
  teamPower[1] = genAlive[1];

  for (let i = 0; i < baseObjects.length; i++) {
    const obj = baseObjects[i];
    obj.powered = teamPower[obj.team] && obj.hp > 0 && obj.autoRecoverTimer <= 0;
  }

  // 2. Player Interactions: Repair damaged friendly base structures ([E]) & Inventory Resupply!
  for (let pIdx = 0; pIdx < players.length; pIdx++) {
    const p = players[pIdx];
    if (!p.alive || p.vehicleId != null) continue;
    const inp = inputsByPlayerId.get(p.id);

    for (let i = 0; i < baseObjects.length; i++) {
      const obj = baseObjects[i];
      if (obj.team !== p.team) continue;
      const d = dist3(p.pos, obj.pos);

      // Inventory Station instant full resupply when powered
      if (obj.kind === 'inventory' && obj.powered && d <= 4.6) {
        const lastRes = p.lastResupplySec ?? -999;
        const spec = ARMOR_CLASSES[p.armorClass];
        const maxEn = getEffectiveMaxEnergy(spec, p.pack);
        const maxGren = GRENADES[p.grenadeType].maxAmmo;
        const needsRefill =
          p.hp < p.maxHp - 5 ||
          p.energy < maxEn - 5 ||
          p.grenadeAmmo < maxGren ||
          p.reloadTimer > 0;
        if (needsRefill && ctx.timeSec - lastRes >= 2.0) {
          p.hp = p.maxHp;
          p.energy = maxEn;
          p.grenadeAmmo = maxGren;
          p.reloadTimer = 0;
          p.ammoInMag = [999, 999];
          p.lastResupplySec = ctx.timeSec;
          ctx.events.push({
            type: 'resupply',
            timeSec: ctx.timeSec,
            actorId: p.id,
            team: p.team,
            label: 'INVENTORY RESUPPLIED',
            pos: { ...obj.pos },
          });
        }
      }

      // Field Repair Tool (hold Interact [E] near friendly damaged Generator / Turret / Sensor)
      if (inp?.interact && obj.destructible && obj.hp < obj.maxHp && d <= 10.5) {
        obj.hp = Math.min(obj.maxHp, obj.hp + 260 * dt);
        if (obj.autoRecoverTimer > 0 && obj.hp >= obj.maxHp * 0.25) {
          obj.autoRecoverTimer = 0;
          ctx.events.push({
            type: 'base_repaired',
            timeSec: ctx.timeSec,
            actorId: p.id,
            team: obj.team,
            label: `${obj.label} REPAIRED!`,
            pos: { ...obj.pos },
          });
        }
      }
    }
  }

  // 3. Automated Base Plasma Turrets (track & fire at hostile players & vehicles while powered!)
  for (let i = 0; i < baseObjects.length; i++) {
    const t = baseObjects[i];
    if (t.kind === 'sensor' && t.powered) {
      t.yaw += dt * 1.1;
      continue;
    }
    if (t.kind !== 'turret' || !t.powered) continue;
    if (t.fireCooldown > 0) t.fireCooldown = Math.max(0, t.fireCooldown - dt);

    const muzzleY = t.pos.y + 3.4;
    let bestTarget: { x: number; y: number; z: number; vx: number; vy: number; vz: number } | null =
      null;
    let bestDist = 148;

    for (let j = 0; j < players.length; j++) {
      const pl = players[j];
      if (!pl.alive || pl.team === t.team) continue;
      const d = dist3({ x: t.pos.x, y: muzzleY, z: t.pos.z }, pl.pos);
      if (d < bestDist && d > 6) {
        bestDist = d;
        bestTarget = {
          x: pl.pos.x,
          y: pl.pos.y + 1.2,
          z: pl.pos.z,
          vx: pl.vel.x,
          vy: pl.vel.y,
          vz: pl.vel.z,
        };
      }
    }
    for (let j = 0; j < vehicles.length; j++) {
      const v = vehicles[j];
      if (!v.alive || v.team === t.team || v.driverId === null) continue;
      const d = dist3({ x: t.pos.x, y: muzzleY, z: t.pos.z }, v.pos);
      if (d < bestDist && d > 8) {
        bestDist = d;
        bestTarget = {
          x: v.pos.x,
          y: v.pos.y + 1.0,
          z: v.pos.z,
          vx: v.vel.x,
          vy: v.vel.y,
          vz: v.vel.z,
        };
      }
    }

    if (!bestTarget) continue;

    // Lead target for 72 m/s plasma turret bolt
    const projSpeed = 72;
    const tLead = clamp(bestDist / projSpeed, 0.05, 1.4);
    const aimX = bestTarget.x + bestTarget.vx * tLead * 0.72 - t.pos.x;
    const aimY = bestTarget.y + bestTarget.vy * tLead * 0.55 - muzzleY;
    const aimZ = bestTarget.z + bestTarget.vz * tLead * 0.72 - t.pos.z;
    t.yaw = Math.atan2(-aimX, -aimZ);
    t.pitch = clamp(Math.atan2(aimY, Math.hypot(aimX, aimZ)), -0.45, 0.95);

    if (t.fireCooldown <= 0) {
      t.fireCooldown = 1.35;
      const dir = normalize3(aimX, aimY, aimZ);
      const startPos: Vec3 = {
        x: t.pos.x + dir.x * 2.2,
        y: muzzleY + dir.y * 2.2,
        z: t.pos.z + dir.z * 2.2,
      };
      ctx.projectiles.push({
        id: ctx.nextProjectileId(),
        ownerId: -(2000 + t.id),
        ownerTeam: t.team,
        weaponId: 'bolt_launcher',
        isGrenade: false,
        pos: { ...startPos },
        prevPos: { ...startPos },
        vel: { x: dir.x * projSpeed, y: dir.y * projSpeed, z: dir.z * projSpeed },
        age: 0,
        maxLifetime: 2.6,
        gravityScale: 0.05,
        splashRadius: 5.2,
        directDamage: 240,
        splashDamage: 165,
        impulse: 12,
        selfImpulseScale: 0,
        selfDamageScale: 0,
        armTime: 0,
        bounces: false,
        knocksFlag: false,
        colorHex: t.team === 0 ? 0x38e8ff : 0xff4066,
        discShape: false,
        midairAccolade: null,
      });
      ctx.events.push({
        type: 'weapon_fire',
        timeSec: ctx.timeSec,
        actorId: -(2000 + t.id),
        weaponId: 'bolt_launcher',
        pos: startPos,
        colorHex: t.team === 0 ? 0x38e8ff : 0xff4066,
      });
    }
  }
}
