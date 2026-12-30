import { ARMOR_CLASSES, GRENADES, WEAPONS } from '../content/loadouts';
import { applyDamageToBaseObject } from './baseObjects';
import {
  clamp,
  dist3,
  dot3,
  forwardFromYawPitch,
  GRAVITY,
  len3,
  MS_TO_KMH,
  normalize3,
  type Vec3,
} from './detMath';
import { resolveStructureCollisions, segmentHitsWorld } from './terrain';
import type {
  BaseObjectState,
  FlagState,
  MapDefinition,
  PickupNugget,
  PlayerState,
  ProjectileState,
  SimEvent,
  TargetDrone,
  TeamId,
  VehicleState,
} from './types';
import { applyDamageToVehicle } from './vehicles';

export interface CombatContext {
  map: MapDefinition;
  players: PlayerState[];
  projectiles: ProjectileState[];
  flags: [FlagState, FlagState];
  drones: TargetDrone[];
  baseObjects?: BaseObjectState[];
  vehicles?: VehicleState[];
  nuggets?: PickupNugget[];
  events: SimEvent[];
  timeSec: number;
  freeForAll?: boolean;
  inheritanceOverride?: number;
  nextProjectileId: () => number;
  nextNuggetId?: () => number;
  onPlayerKilled: (
    victim: PlayerState,
    killer: PlayerState | null,
    weaponId: string,
    isMidair: boolean,
  ) => void;
}

export function spawnWeaponProjectile(p: PlayerState, ctx: CombatContext): ProjectileState | null {
  if (!p.alive || p.fireCooldown > 0 || p.reloadTimer > 0) return null;
  const weaponId = p.weapons[p.activeSlot];
  const spec = WEAPONS[weaponId];
  if (spec.energyCost > 0 && p.energy < spec.energyCost) return null;

  if (spec.magSize !== undefined) {
    if (p.ammoInMag[p.activeSlot] > spec.magSize) {
      p.ammoInMag[p.activeSlot] = spec.magSize;
    }
    if (p.ammoInMag[p.activeSlot] <= 0) {
      p.reloadTimer = spec.reloadSec ?? 1.25;
      return null;
    }
    p.ammoInMag[p.activeSlot]--;
    if (p.ammoInMag[p.activeSlot] <= 0) {
      p.reloadTimer = spec.reloadSec ?? 1.25;
    }
  }

  const armor = ARMOR_CLASSES[p.armorClass];
  if (spec.energyCost > 0) {
    p.energy = Math.max(0, p.energy - spec.energyCost);
    p.energyRegenTimer = armor.energyRegenDelay + 0.2;
  }
  p.fireCooldown = spec.fireIntervalSec;

  const dir = forwardFromYawPitch(p.yaw, p.pitch);
  const muzzle: Vec3 = {
    x: p.pos.x + dir.x * 1.15,
    y: p.pos.y + armor.eyeHeight - 0.14 + dir.y * 1.15,
    z: p.pos.z + dir.z * 1.15,
  };
  const inh = ctx.inheritanceOverride ?? spec.inheritance;
  const vel: Vec3 = {
    x: dir.x * spec.projectileSpeed + p.vel.x * inh,
    y: dir.y * spec.projectileSpeed + p.vel.y * inh,
    z: dir.z * spec.projectileSpeed + p.vel.z * inh,
  };

  const proj: ProjectileState = {
    id: ctx.nextProjectileId(),
    ownerId: p.id,
    ownerTeam: p.team,
    weaponId,
    isGrenade: false,
    pos: { ...muzzle },
    prevPos: { ...muzzle },
    vel,
    age: 0,
    maxLifetime: spec.maxLifetimeSec,
    gravityScale: spec.gravityScale,
    splashRadius: spec.splashRadius,
    directDamage: spec.directDamage,
    splashDamage: spec.splashDamage,
    impulse: spec.impulse,
    selfImpulseScale: spec.selfImpulseScale,
    selfDamageScale: spec.selfDamageScale,
    armTime: spec.armTimeSec,
    bounces: spec.bounces,
    knocksFlag: false,
    colorHex: spec.colorHex,
    discShape: spec.discShape,
    midairAccolade: spec.midairAccolade,
  };
  ctx.projectiles.push(proj);
  ctx.events.push({
    type: 'weapon_fire',
    timeSec: ctx.timeSec,
    actorId: p.id,
    weaponId,
    pos: { ...muzzle },
    colorHex: spec.colorHex,
  });
  return proj;
}

export function throwGrenade(p: PlayerState, ctx: CombatContext): ProjectileState | null {
  if (!p.alive || p.grenadeCooldown > 0 || p.grenadeAmmo <= 0) return null;
  const spec = GRENADES[p.grenadeType];
  const armor = ARMOR_CLASSES[p.armorClass];
  p.grenadeAmmo--;
  p.grenadeCooldown = spec.cooldownSec;

  const dir = forwardFromYawPitch(p.yaw, p.pitch);
  const muzzle: Vec3 = {
    x: p.pos.x + dir.x * 1.0,
    y: p.pos.y + armor.eyeHeight - 0.1 + dir.y * 1.0,
    z: p.pos.z + dir.z * 1.0,
  };
  const loft = dir.y > -0.25 ? 3.5 : 0;
  const vel: Vec3 = {
    x: dir.x * spec.throwSpeed + p.vel.x * spec.inheritance,
    y: dir.y * spec.throwSpeed + p.vel.y * spec.inheritance + loft,
    z: dir.z * spec.throwSpeed + p.vel.z * spec.inheritance,
  };

  const proj: ProjectileState = {
    id: ctx.nextProjectileId(),
    ownerId: p.id,
    ownerTeam: p.team,
    weaponId: p.grenadeType,
    isGrenade: true,
    pos: { ...muzzle },
    prevPos: { ...muzzle },
    vel,
    age: 0,
    maxLifetime: spec.fuseSec > 0 ? spec.fuseSec : 4.0,
    gravityScale: spec.gravityScale,
    splashRadius: spec.splashRadius,
    directDamage: spec.damage,
    splashDamage: spec.damage,
    impulse: spec.impulse,
    selfImpulseScale: spec.selfImpulseScale,
    selfDamageScale: spec.selfDamageScale,
    armTime: Math.max(spec.fuseSec, 0),
    bounces: spec.fuseSec > 0,
    knocksFlag: spec.knocksFlag,
    colorHex: spec.colorHex,
    discShape: false,
    midairAccolade: null,
  };
  ctx.projectiles.push(proj);
  ctx.events.push({
    type: 'weapon_fire',
    timeSec: ctx.timeSec,
    actorId: p.id,
    weaponId: p.grenadeType,
    pos: { ...muzzle },
    colorHex: spec.colorHex,
  });
  return proj;
}

function closestPointOnSegment(a: Vec3, b: Vec3, p: Vec3): Vec3 {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  if (abLenSq <= 1e-8) return a;
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / abLenSq, 0, 1);
  return { x: a.x + abx * t, y: a.y + aby * t, z: a.z + abz * t };
}

/**
 * Exact segment-to-segment closest points (Ericson, Real-Time Collision Detection §5.1.9)
 * for accurate vertical capsule exo-suit hitboxes (helmet to ski boots!).
 */
function closestPointsOnSegments(
  p1: Vec3,
  q1: Vec3,
  p2: Vec3,
  q2: Vec3,
): { c1: Vec3; c2: Vec3; distSq: number } {
  const EPS = 1e-8;
  const d1x = q1.x - p1.x;
  const d1y = q1.y - p1.y;
  const d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x;
  const d2y = q2.y - p2.y;
  const d2z = q2.z - p2.z;
  const rx = p1.x - p2.x;
  const ry = p1.y - p2.y;
  const rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }

  const c1: Vec3 = { x: p1.x + d1x * s, y: p1.y + d1y * s, z: p1.z + d1z * s };
  const c2: Vec3 = { x: p2.x + d2x * t, y: p2.y + d2y * t, z: p2.z + d2z * t };
  const dx = c1.x - c2.x;
  const dy = c1.y - c2.y;
  const dz = c1.z - c2.z;
  return { c1, c2, distSq: dx * dx + dy * dy + dz * dz };
}

function applyDamageToPlayer(
  victim: PlayerState,
  rawDamage: number,
  attackerId: number,
  weaponId: string,
  isDirect: boolean,
  isMidair: boolean,
  ctx: CombatContext,
): void {
  if (!victim.alive || rawDamage <= 0) return;
  let dmg = rawDamage;
  if (victim.shieldActive && victim.energy > 1) {
    const absorbed = Math.min(dmg * 0.6, victim.energy * 14);
    victim.energy = Math.max(0, victim.energy - absorbed / 14);
    dmg -= absorbed;
  }

  victim.hp = Math.max(0, victim.hp - dmg);
  victim.hpRegenTimer = 11.0; // Classic Tribes regen delay after taking damage
  if (attackerId !== victim.id) {
    victim.lastDamagedBy = attackerId;
    victim.lastDamagedAtSec = ctx.timeSec;
  }

  ctx.events.push({
    type: 'hit',
    timeSec: ctx.timeSec,
    actorId: attackerId,
    targetId: victim.id,
    weaponId,
    value: Math.round(dmg),
    isDirect,
    isMidair,
    pos: { ...victim.pos },
  });

  if (victim.hp <= 0) {
    const killer =
      attackerId !== victim.id ? (ctx.players.find((pl) => pl.id === attackerId) ?? null) : null;
    ctx.onPlayerKilled(victim, killer, weaponId, isMidair);
  }
}

export function dropPlayerFlag(p: PlayerState, ctx: CombatContext, throwBoost = 0): void {
  if (p.carryingFlagTeam === null) return;
  const flag = ctx.flags[p.carryingFlagTeam];
  p.carryingFlagTeam = null;
  flag.carrierId = null;
  flag.atHome = false;
  flag.returnTimer = 30.0;
  flag.pickupLockTimer = 0.65;
  flag.pickupLockPlayerId = p.id;
  if (throwBoost >= 18) {
    flag.lastThrownById = p.id;
    flag.lastThrownTeam = p.team;
    flag.lastThrownAtSec = ctx.timeSec;
  } else {
    flag.lastThrownById = null;
    flag.lastThrownTeam = null;
  }

  const dir = forwardFromYawPitch(p.yaw, p.pitch);
  const armor = ARMOR_CLASSES[p.armorClass];
  flag.pos = {
    x: p.pos.x + dir.x * 1.4,
    y: p.pos.y + armor.eyeHeight * 0.75,
    z: p.pos.z + dir.z * 1.4,
  };
  flag.vel = {
    x: p.vel.x * 0.92 + dir.x * throwBoost,
    y: Math.max(p.vel.y * 0.8 + dir.y * throwBoost, 6.5),
    z: p.vel.z * 0.92 + dir.z * throwBoost,
  };

  ctx.events.push({
    type: 'flag_drop',
    timeSec: ctx.timeSec,
    actorId: p.id,
    team: flag.team,
    pos: { ...flag.pos },
  });
}

function detonateProjectile(
  proj: ProjectileState,
  impactPos: Vec3,
  directVictim: PlayerState | null,
  directDrone: TargetDrone | null,
  ctx: CombatContext,
): void {
  const owner = ctx.players.find((p) => p.id === proj.ownerId) ?? null;

  if (proj.splashRadius > 0 || proj.discShape) {
    ctx.events.push({
      type: 'explosion',
      timeSec: ctx.timeSec,
      pos: { ...impactPos },
      radius: Math.max(2.5, proj.splashRadius),
      colorHex: proj.colorHex,
      weaponId: proj.weaponId,
      actorId: proj.ownerId,
    });
  }

  // Direct hit on player (midair Blue Plate Special / Air Mail check!)
  if (directVictim) {
    const groundY = ctx.map.heightAt(directVictim.pos.x, directVictim.pos.z);
    const altitude = directVictim.pos.y - groundY;
    const isMidair = !directVictim.grounded && altitude >= 2.2;
    const isSelf = directVictim.id === proj.ownerId;
    const isFriendly = !ctx.freeForAll && !isSelf && directVictim.team === proj.ownerTeam;

    if (!isFriendly) {
      const dmg = isSelf ? proj.directDamage * proj.selfDamageScale : proj.directDamage;
      applyDamageToPlayer(directVictim, dmg, proj.ownerId, proj.weaponId, true, isMidair, ctx);
      if (isMidair && !isSelf && proj.midairAccolade && owner) {
        owner.bluePlates++;
        owner.score += 250;
        ctx.events.push({
          type: 'accolade',
          timeSec: ctx.timeSec,
          actorId: owner.id,
          targetId: directVictim.id,
          label: proj.midairAccolade,
          value: Math.round(altitude),
          pos: { ...impactPos },
          isMidair: true,
        });
      }
      if (proj.knocksFlag && !isSelf && directVictim.carryingFlagTeam !== null) {
        dropPlayerFlag(directVictim, ctx, 12);
      }
    }
  }

  // Direct hit on floating practice drone (always midair Blue Plate!)
  if (directDrone && directDrone.hp > 0) {
    directDrone.hp = Math.max(0, directDrone.hp - proj.directDamage);
    ctx.events.push({
      type: 'hit',
      timeSec: ctx.timeSec,
      actorId: proj.ownerId,
      targetId: -directDrone.id,
      weaponId: proj.weaponId,
      value: Math.round(proj.directDamage),
      isDirect: true,
      isMidair: true,
      pos: { ...directDrone.pos },
    });
    if (proj.midairAccolade && owner) {
      owner.bluePlates++;
      owner.score += 250;
      ctx.events.push({
        type: 'accolade',
        timeSec: ctx.timeSec,
        actorId: owner.id,
        label: proj.midairAccolade,
        pos: { ...directDrone.pos },
        isMidair: true,
      });
    }
    if (directDrone.hp <= 0) {
      directDrone.respawnTimer = 4.5;
    }
  }

  // Splash damage + radial impulse (classic Tribes Disc-Jump & Nitron Impulse!)
  if (proj.splashRadius > 0) {
    for (let i = 0; i < ctx.players.length; i++) {
      const p = ctx.players[i];
      if (!p.alive) continue;
      const armor = ARMOR_CLASSES[p.armorClass];
      const center: Vec3 = { x: p.pos.x, y: p.pos.y + armor.height * 0.5, z: p.pos.z };
      const d = dist3(impactPos, center);
      if (d > proj.splashRadius) continue;

      const falloff = clamp(1 - (d / proj.splashRadius) * 0.82, 0.15, 1.0);
      const isSelf = p.id === proj.ownerId;
      const isFriendly = !ctx.freeForAll && !isSelf && p.team === proj.ownerTeam;

      // Apply radial knockback / self disc-jump impulse
      const pushDir = normalize3(
        center.x - impactPos.x,
        Math.max(0.28, center.y - impactPos.y + 0.45),
        center.z - impactPos.z,
      );
      if (isSelf) {
        const mag = (proj.impulse * proj.selfImpulseScale * falloff) / Math.sqrt(armor.mass);
        p.vel.x += pushDir.x * mag;
        p.vel.y += pushDir.y * mag * 0.72;
        p.vel.z += pushDir.z * mag;
        if (mag > 4) p.grounded = false;
      } else if (!isFriendly) {
        const mag = (proj.impulse * falloff) / armor.mass;
        p.vel.x += pushDir.x * mag;
        p.vel.y += pushDir.y * mag * 0.65;
        p.vel.z += pushDir.z * mag;
        if (proj.knocksFlag && p.carryingFlagTeam !== null) {
          dropPlayerFlag(p, ctx, 10);
        }
      }

      // Skip double-damaging the direct hit victim
      if (directVictim && p.id === directVictim.id) continue;
      if (isFriendly) continue;

      const dmg = proj.splashDamage * falloff * (isSelf ? proj.selfDamageScale : 1.0);
      applyDamageToPlayer(p, dmg, proj.ownerId, proj.weaponId, false, false, ctx);
    }

    // Splash on drones too
    for (let i = 0; i < ctx.drones.length; i++) {
      const dr = ctx.drones[i];
      if (dr.hp <= 0 || (directDrone && dr.id === directDrone.id)) continue;
      const d = dist3(impactPos, dr.pos);
      if (d > proj.splashRadius + dr.radius) continue;
      const falloff = clamp(1 - d / (proj.splashRadius + dr.radius), 0.15, 1.0);
      const dmg = proj.splashDamage * falloff;
      dr.hp = Math.max(0, dr.hp - dmg);
      ctx.events.push({
        type: 'hit',
        timeSec: ctx.timeSec,
        actorId: proj.ownerId,
        targetId: -dr.id,
        weaponId: proj.weaponId,
        value: Math.round(dmg),
        isDirect: false,
        isMidair: false,
        pos: { ...dr.pos },
      });
      if (dr.hp <= 0) dr.respawnTimer = 4.5;
    }

    // Splash on destructible Base Objects (Generators, Turrets, Sensors)
    if (ctx.baseObjects) {
      for (let i = 0; i < ctx.baseObjects.length; i++) {
        const obj = ctx.baseObjects[i];
        if (!obj.destructible || obj.hp <= 0) continue;
        const center: Vec3 = { x: obj.pos.x, y: obj.pos.y + 2.0, z: obj.pos.z };
        const d = dist3(impactPos, center);
        if (d > proj.splashRadius + obj.radius) continue;
        const falloff = clamp(1 - d / (proj.splashRadius + obj.radius), 0.18, 1.0);
        applyDamageToBaseObject(
          obj,
          proj.splashDamage * falloff,
          proj.ownerId,
          proj.ownerTeam,
          proj.weaponId,
          false,
          ctx,
        );
      }
    }

    // Splash on Vehicles
    if (ctx.vehicles) {
      for (let i = 0; i < ctx.vehicles.length; i++) {
        const v = ctx.vehicles[i];
        if (!v.alive) continue;
        const d = dist3(impactPos, v.pos);
        if (d > proj.splashRadius + v.radius) continue;
        const falloff = clamp(1 - d / (proj.splashRadius + v.radius), 0.18, 1.0);
        applyDamageToVehicle(
          v,
          proj.splashDamage * falloff,
          proj.ownerId,
          proj.ownerTeam,
          proj.weaponId,
          false,
          ctx,
        );
      }
    }

    // Classic Tribes Flag Punting: radial explosion impulse launches dropped flags!
    for (let fIdx = 0; fIdx < 2; fIdx++) {
      const fl = ctx.flags[fIdx as TeamId];
      if (fl.atHome || fl.carrierId !== null) continue;
      const d = dist3(impactPos, fl.pos);
      if (d > proj.splashRadius + 2.5) continue;
      const falloff = clamp(1 - d / (proj.splashRadius + 2.5), 0.25, 1.0);
      const pushDir = normalize3(
        fl.pos.x - impactPos.x,
        Math.max(0.45, fl.pos.y - impactPos.y + 0.65),
        fl.pos.z - impactPos.z,
      );
      const mag = proj.impulse * falloff * 1.15;
      fl.vel.x += pushDir.x * mag;
      fl.vel.y += pushDir.y * mag;
      fl.vel.z += pushDir.z * mag;
    }
  }
}

export function stepProjectiles(dt: number, ctx: CombatContext): void {
  for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
    const proj = ctx.projectiles[i];
    proj.age += dt;
    proj.prevPos.x = proj.pos.x;
    proj.prevPos.y = proj.pos.y;
    proj.prevPos.z = proj.pos.z;

    if (proj.gravityScale > 0) {
      proj.vel.y -= GRAVITY * proj.gravityScale * dt;
    }

    proj.pos.x += proj.vel.x * dt;
    proj.pos.y += proj.vel.y * dt;
    proj.pos.z += proj.vel.z * dt;

    // Fuse expiry (Mortar / Frag / max lifetime)
    if (proj.age >= proj.maxLifetime) {
      if (proj.isGrenade || proj.bounces) {
        detonateProjectile(proj, proj.pos, null, null, ctx);
      }
      ctx.projectiles.splice(i, 1);
      continue;
    }

    // 1. Check direct player capsule hits along segment [prevPos -> pos]
    let directPlayer: PlayerState | null = null;
    let directImpactPos: Vec3 = proj.pos;
    for (let j = 0; j < ctx.players.length; j++) {
      const p = ctx.players[j];
      if (!p.alive) continue;
      if (p.id === proj.ownerId && proj.age < 0.08) continue;
      if (!ctx.freeForAll && p.id !== proj.ownerId && p.team === proj.ownerTeam) continue;

      const armor = ARMOR_CLASSES[p.armorClass];
      const capBottom: Vec3 = {
        x: p.pos.x,
        y: p.pos.y + Math.min(armor.radius, armor.height * 0.45),
        z: p.pos.z,
      };
      const capTop: Vec3 = {
        x: p.pos.x,
        y: p.pos.y + Math.max(armor.height - armor.radius, armor.height * 0.55),
        z: p.pos.z,
      };
      const { c1, distSq } = closestPointsOnSegments(proj.prevPos, proj.pos, capBottom, capTop);
      const hitRadius = armor.radius + (proj.discShape ? 0.52 : 0.34);
      if (distSq <= hitRadius * hitRadius) {
        directPlayer = p;
        directImpactPos = c1;
        break;
      }
    }

    if (directPlayer) {
      detonateProjectile(proj, directImpactPos, directPlayer, null, ctx);
      ctx.projectiles.splice(i, 1);
      continue;
    }

    // 2. Check direct drone hits
    let directDrone: TargetDrone | null = null;
    for (let j = 0; j < ctx.drones.length; j++) {
      const dr = ctx.drones[j];
      if (dr.hp <= 0) continue;
      const cp = closestPointOnSegment(proj.prevPos, proj.pos, dr.pos);
      if (dist3(cp, dr.pos) <= dr.radius + (proj.discShape ? 0.6 : 0.35)) {
        directDrone = dr;
        directImpactPos = cp;
        break;
      }
    }

    if (directDrone) {
      detonateProjectile(proj, directImpactPos, null, directDrone, ctx);
      ctx.projectiles.splice(i, 1);
      continue;
    }

    // 2.5 Check direct hits on Base Objects & Vehicles
    let hitSandboxTarget = false;
    if (ctx.baseObjects) {
      for (let j = 0; j < ctx.baseObjects.length; j++) {
        const obj = ctx.baseObjects[j];
        if (!obj.destructible || obj.hp <= 0) continue;
        if (!ctx.freeForAll && obj.team === proj.ownerTeam) continue;
        const center: Vec3 = { x: obj.pos.x, y: obj.pos.y + 2.2, z: obj.pos.z };
        const cp = closestPointOnSegment(proj.prevPos, proj.pos, center);
        if (dist3(cp, center) <= obj.radius + 0.5) {
          applyDamageToBaseObject(
            obj,
            proj.directDamage,
            proj.ownerId,
            proj.ownerTeam,
            proj.weaponId,
            true,
            ctx,
          );
          detonateProjectile(proj, cp, null, null, ctx);
          ctx.projectiles.splice(i, 1);
          hitSandboxTarget = true;
          break;
        }
      }
    }
    if (hitSandboxTarget) continue;

    if (ctx.vehicles) {
      for (let j = 0; j < ctx.vehicles.length; j++) {
        const v = ctx.vehicles[j];
        if (!v.alive) continue;
        if (v.driverId === proj.ownerId && proj.age < 0.15) continue;
        const cp = closestPointOnSegment(proj.prevPos, proj.pos, v.pos);
        if (dist3(cp, v.pos) <= v.radius + 0.5) {
          applyDamageToVehicle(
            v,
            proj.directDamage,
            proj.ownerId,
            proj.ownerTeam,
            proj.weaponId,
            true,
            ctx,
          );
          detonateProjectile(proj, cp, null, null, ctx);
          ctx.projectiles.splice(i, 1);
          hitSandboxTarget = true;
          break;
        }
      }
    }
    if (hitSandboxTarget) continue;

    // 3. Check world terrain & static structures
    const worldHit = segmentHitsWorld(proj.prevPos, proj.pos, ctx.map, 4);
    if (worldHit.hit) {
      if (proj.bounces && proj.age < proj.armTime) {
        // Bounce off terrain/wall (Mortar / Frag grenade before arming/fuse)
        const vn = dot3(
          proj.vel.x,
          proj.vel.y,
          proj.vel.z,
          worldHit.normal.x,
          worldHit.normal.y,
          worldHit.normal.z,
        );
        proj.vel.x = (proj.vel.x - 2 * vn * worldHit.normal.x) * 0.55;
        proj.vel.y = (proj.vel.y - 2 * vn * worldHit.normal.y) * 0.55;
        proj.vel.z = (proj.vel.z - 2 * vn * worldHit.normal.z) * 0.55;
        proj.pos = {
          x: worldHit.pos.x + worldHit.normal.x * 0.12,
          y: worldHit.pos.y + worldHit.normal.y * 0.12,
          z: worldHit.pos.z + worldHit.normal.z * 0.12,
        };
      } else {
        detonateProjectile(proj, worldHit.pos, null, null, ctx);
        ctx.projectiles.splice(i, 1);
      }
    }
  }
}

export function stepFlags(
  dt: number,
  flags: [FlagState, FlagState],
  players: PlayerState[],
  map: MapDefinition,
  teamScores: [number, number],
  timeSec: number,
  events: SimEvent[],
): void {
  for (let t = 0; t < 2; t++) {
    const flag = flags[t as TeamId];
    if (flag.pickupLockTimer > 0) {
      flag.pickupLockTimer = Math.max(0, flag.pickupLockTimer - dt);
      if (flag.pickupLockTimer <= 0) flag.pickupLockPlayerId = null;
    }

    if (flag.carrierId !== null) {
      const carrier = players.find((p) => p.id === flag.carrierId && p.alive);
      if (!carrier) {
        flag.carrierId = null;
        flag.atHome = false;
        flag.returnTimer = 30.0;
      } else {
        const armor = ARMOR_CLASSES[carrier.armorClass];
        flag.pos = { x: carrier.pos.x, y: carrier.pos.y + armor.height + 0.4, z: carrier.pos.z };
        flag.vel = { ...carrier.vel };

        // Check capture! Carrier touches their own home flag stand while own flag is home
        const ownFlag = flags[carrier.team];
        if (ownFlag.atHome && dist3(carrier.pos, ownFlag.homePos) <= 6.5) {
          teamScores[carrier.team]++;
          carrier.flagCaps++;
          carrier.score += 1000;
          carrier.carryingFlagTeam = null;
          flag.carrierId = null;
          flag.atHome = true;
          flag.pos = { ...flag.homePos };
          flag.vel = { x: 0, y: 0, z: 0 };
          events.push({
            type: 'flag_cap',
            timeSec,
            actorId: carrier.id,
            team: carrier.team,
            pos: { ...ownFlag.homePos },
            label: 'FLAG CAPTURED',
          });
        }
      }
      continue;
    }

    // Loose flag physics
    if (!flag.atHome) {
      flag.vel.y -= GRAVITY * dt;
      flag.pos.x += flag.vel.x * dt;
      flag.pos.y += flag.vel.y * dt;
      flag.pos.z += flag.vel.z * dt;
      const th = map.heightAt(flag.pos.x, flag.pos.z) + 0.6;
      if (flag.pos.y <= th) {
        flag.pos.y = th;
        flag.vel.x *= 0.85;
        flag.vel.z *= 0.85;
        flag.vel.y = Math.abs(flag.vel.y) > 3 ? -flag.vel.y * 0.35 : 0;
      }
      const boxRes = resolveStructureCollisions(flag.pos, flag.vel, 0.5, 1.2, map.structures, true);
      if (boxRes.hitFloor) {
        flag.vel.x *= 0.88;
        flag.vel.z *= 0.88;
      }

      flag.returnTimer -= dt;
      if (flag.returnTimer <= 0) {
        flag.atHome = true;
        flag.pos = { ...flag.homePos };
        flag.vel = { x: 0, y: 0, z: 0 };
        events.push({
          type: 'flag_return',
          timeSec,
          team: flag.team,
          pos: { ...flag.homePos },
        });
        continue;
      }
    }

    // Check player touches for Grab (enemy) or Instant Return (friendly dropped flag)
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.alive) continue;
      if (flag.pickupLockTimer > 0 && flag.pickupLockPlayerId === p.id) continue;
      if (dist3(p.pos, flag.pos) > 4.2) continue;

      if (p.team === flag.team) {
        if (!flag.atHome) {
          flag.atHome = true;
          flag.pos = { ...flag.homePos };
          flag.vel = { x: 0, y: 0, z: 0 };
          p.flagReturns++;
          p.score += 150;
          events.push({
            type: 'flag_return',
            timeSec,
            actorId: p.id,
            team: flag.team,
            pos: { ...flag.homePos },
          });
          break;
        }
      } else if (p.carryingFlagTeam === null) {
        const wasThrownByAlly =
          flag.lastThrownById != null &&
          flag.lastThrownById !== p.id &&
          flag.lastThrownTeam === p.team &&
          timeSec - (flag.lastThrownAtSec ?? -99) <= 5.0;
        const grabKmh = len3(p.vel.x, p.vel.y, p.vel.z) * MS_TO_KMH;
        if (grabKmh > p.fastestGrabKmh) p.fastestGrabKmh = grabKmh;

        flag.carrierId = p.id;
        flag.atHome = false;
        flag.lastThrownById = null;
        flag.lastThrownTeam = null;
        p.carryingFlagTeam = flag.team;
        p.score += 200;
        events.push({
          type: 'flag_grab',
          timeSec,
          actorId: p.id,
          team: flag.team,
          pos: { ...flag.pos },
        });
        if (wasThrownByAlly) {
          p.score += 200;
          events.push({
            type: 'accolade',
            timeSec,
            actorId: p.id,
            label: 'FLAG PASS',
            value: Math.round(grabKmh),
            pos: { ...flag.pos },
          });
        } else if (!flags[p.team].atHome) {
          p.score += 250;
          events.push({
            type: 'accolade',
            timeSec,
            actorId: p.id,
            label: 'E-GRAB',
            value: Math.round(grabKmh),
            pos: { ...flag.pos },
          });
        } else if (grabKmh >= 180) {
          p.score += 200;
          events.push({
            type: 'accolade',
            timeSec,
            actorId: p.id,
            label: 'HIGH-SPEED GRAB',
            value: Math.round(grabKmh),
            pos: { ...flag.pos },
          });
        }
        break;
      }
    }
  }
}

export function stepRabbitFlag(
  dt: number,
  rabbitFlag: FlagState,
  players: PlayerState[],
  map: MapDefinition,
  timeSec: number,
  events: SimEvent[],
): number | null {
  if (rabbitFlag.pickupLockTimer > 0) {
    rabbitFlag.pickupLockTimer = Math.max(0, rabbitFlag.pickupLockTimer - dt);
    if (rabbitFlag.pickupLockTimer <= 0) rabbitFlag.pickupLockPlayerId = null;
  }

  if (rabbitFlag.carrierId !== null) {
    const carrier = players.find((p) => p.id === rabbitFlag.carrierId && p.alive);
    if (!carrier) {
      rabbitFlag.carrierId = null;
      rabbitFlag.atHome = false;
      rabbitFlag.returnTimer = 18.0;
    } else {
      const armor = ARMOR_CLASSES[carrier.armorClass];
      rabbitFlag.pos = {
        x: carrier.pos.x,
        y: carrier.pos.y + armor.height + 0.5,
        z: carrier.pos.z,
      };
      rabbitFlag.vel = { ...carrier.vel };
      // Holding the Golden Rabbit Flag earns +10 pts/sec!
      carrier.score += 10 * dt;
      return carrier.id;
    }
  }

  if (!rabbitFlag.atHome) {
    rabbitFlag.vel.y -= GRAVITY * dt;
    rabbitFlag.pos.x += rabbitFlag.vel.x * dt;
    rabbitFlag.pos.y += rabbitFlag.vel.y * dt;
    rabbitFlag.pos.z += rabbitFlag.vel.z * dt;
    const th = map.heightAt(rabbitFlag.pos.x, rabbitFlag.pos.z) + 0.8;
    if (rabbitFlag.pos.y <= th) {
      rabbitFlag.pos.y = th;
      rabbitFlag.vel.x *= 0.85;
      rabbitFlag.vel.z *= 0.85;
      rabbitFlag.vel.y = Math.abs(rabbitFlag.vel.y) > 3 ? -rabbitFlag.vel.y * 0.4 : 0;
    }
    const rBoxRes = resolveStructureCollisions(
      rabbitFlag.pos,
      rabbitFlag.vel,
      0.5,
      1.2,
      map.structures,
      true,
    );
    if (rBoxRes.hitFloor) {
      rabbitFlag.vel.x *= 0.88;
      rabbitFlag.vel.z *= 0.88;
    }
    rabbitFlag.returnTimer -= dt;
    if (rabbitFlag.returnTimer <= 0) {
      rabbitFlag.atHome = true;
      rabbitFlag.pos = { ...rabbitFlag.homePos };
      rabbitFlag.vel = { x: 0, y: 0, z: 0 };
      events.push({
        type: 'flag_return',
        timeSec,
        team: 1,
        pos: { ...rabbitFlag.homePos },
      });
    }
  }

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!p.alive) continue;
    if (rabbitFlag.pickupLockTimer > 0 && rabbitFlag.pickupLockPlayerId === p.id) continue;
    if (dist3(p.pos, rabbitFlag.pos) > 4.6) continue;

    rabbitFlag.carrierId = p.id;
    rabbitFlag.atHome = false;
    p.carryingFlagTeam = 1;
    p.score += 10;
    events.push({
      type: 'flag_grab',
      timeSec,
      actorId: p.id,
      team: 1,
      label: p.isHuman ? 'YOU ARE THE RABBIT!' : `${p.handle} IS THE RABBIT!`,
      pos: { ...rabbitFlag.pos },
    });
    return p.id;
  }

  return null;
}

export function stepDrones(dt: number, timeSec: number, drones: TargetDrone[]): void {
  for (let i = 0; i < drones.length; i++) {
    const dr = drones[i];
    if (dr.hp <= 0) {
      dr.respawnTimer -= dt;
      if (dr.respawnTimer <= 0) {
        dr.hp = dr.maxHp;
      }
      continue;
    }
    const ang = timeSec * 0.55 + dr.phase;
    const prevX = dr.pos.x;
    const prevY = dr.pos.y;
    const prevZ = dr.pos.z;
    dr.pos.x = dr.anchorPos.x + Math.cos(ang) * dr.orbitRadius;
    dr.pos.z = dr.anchorPos.z + Math.sin(ang * 0.85) * dr.orbitRadius;
    dr.pos.y = dr.anchorPos.y + Math.sin(timeSec * 1.1 + dr.phase) * dr.bobAmp;
    dr.vel.x = (dr.pos.x - prevX) / dt;
    dr.vel.y = (dr.pos.y - prevY) / dt;
    dr.vel.z = (dr.pos.z - prevZ) / dt;
  }
}

export function stepNuggets(
  dt: number,
  nuggets: PickupNugget[],
  players: PlayerState[],
  map: MapDefinition,
  timeSec: number,
  events: SimEvent[],
): void {
  for (let i = nuggets.length - 1; i >= 0; i--) {
    const n = nuggets[i];
    n.age += dt;
    if (n.age >= n.maxAge) {
      nuggets.splice(i, 1);
      continue;
    }

    n.vel.y -= GRAVITY * dt;
    n.pos.x += n.vel.x * dt;
    n.pos.y += n.vel.y * dt;
    n.pos.z += n.vel.z * dt;
    const th = map.heightAt(n.pos.x, n.pos.z) + 0.55;
    if (n.pos.y <= th) {
      n.pos.y = th;
      n.vel.x *= 0.78;
      n.vel.z *= 0.78;
      n.vel.y = Math.abs(n.vel.y) > 2.5 ? -n.vel.y * 0.35 : 0;
    }
    resolveStructureCollisions(n.pos, n.vel, 0.4, 0.8, map.structures, true);

    let picked = false;
    for (let j = 0; j < players.length; j++) {
      const p = players[j];
      if (!p.alive || p.vehicleId != null) continue;
      if (dist3(p.pos, n.pos) <= 3.4) {
        p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.35));
        const gMax = GRENADES[p.grenadeType].maxAmmo;
        if (p.grenadeAmmo < gMax) p.grenadeAmmo++;
        const spec = WEAPONS[p.weapons[p.activeSlot]];
        if (spec.magSize !== undefined) {
          p.ammoInMag[p.activeSlot] = spec.magSize;
        }
        p.reloadTimer = 0;
        events.push({
          type: 'pickup',
          timeSec,
          actorId: p.id,
          pos: { ...n.pos },
          label: 'AMMO & HEALTH NUGGET',
        });
        picked = true;
        break;
      }
    }
    if (picked) nuggets.splice(i, 1);
  }
}
