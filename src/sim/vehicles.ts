import type { CombatContext } from './combat';
import {
  clamp,
  dist3,
  forwardFromYawPitch,
  GRAVITY,
  horizontalBasis,
  len2,
  len3,
  MS_TO_KMH,
  type Vec3,
} from './detMath';
import type {
  BaseObjectState,
  MapDefinition,
  PlayerInput,
  PlayerState,
  TeamId,
  VehicleKind,
  VehicleState,
} from './types';

export interface VehicleSpec {
  kind: VehicleKind;
  name: string;
  maxHp: number;
  maxEnergy: number;
  energyRegen: number;
  radius: number;
  hoverHeight: number;
  maxSpeed: number; // m/s
  boostSpeed: number; // m/s
  accel: number;
  fireIntervalSec: number;
  projSpeed: number;
  directDamage: number;
  splashDamage: number;
  splashRadius: number;
  impulse: number;
  gravityScale: number;
  weaponLabel: string;
  colorHex: number;
}

export const VEHICLE_SPECS: Record<VehicleKind, VehicleSpec> = {
  grav_cycle: {
    kind: 'grav_cycle',
    name: 'Grav Cycle',
    maxHp: 1100,
    maxEnergy: 120,
    energyRegen: 26,
    radius: 2.3,
    hoverHeight: 2.0,
    maxSpeed: 68, // ~245 km/h cruise
    boostSpeed: 94, // ~338 km/h boosted!
    accel: 64,
    fireIntervalSec: 0.22,
    projSpeed: 155,
    directDamage: 185,
    splashDamage: 120,
    splashRadius: 4.0,
    impulse: 10,
    gravityScale: 0,
    weaponLabel: 'TWIN PLASMA BLASTERS',
    colorHex: 0x38e8ff,
  },
  shrike: {
    kind: 'shrike',
    name: 'Shrike VTOL',
    maxHp: 1450,
    maxEnergy: 140,
    energyRegen: 28,
    radius: 3.3,
    hoverHeight: 3.0,
    maxSpeed: 74, // ~266 km/h flight
    boostSpeed: 96, // ~345 km/h afterburner!
    accel: 68,
    fireIntervalSec: 0.25,
    projSpeed: 175,
    directDamage: 225,
    splashDamage: 150,
    splashRadius: 4.8,
    impulse: 13,
    gravityScale: 0,
    weaponLabel: 'WING PLASMA CANNONS',
    colorHex: 0x52ffa0,
  },
  beowulf: {
    kind: 'beowulf',
    name: 'Beowulf Tank',
    maxHp: 2800,
    maxEnergy: 100,
    energyRegen: 20,
    radius: 3.8,
    hoverHeight: 2.2,
    maxSpeed: 38, // ~137 km/h heavy hover
    boostSpeed: 52,
    accel: 38,
    fireIntervalSec: 1.45,
    projSpeed: 112,
    directDamage: 950,
    splashDamage: 680,
    splashRadius: 14.0,
    impulse: 28,
    gravityScale: 0.72,
    weaponLabel: 'HEAVY TANK CANNON',
    colorHex: 0xffb84d,
  },
};

/**
 * Stages 1 Grav Cycle, 1 Shrike VTOL, and 1 Beowulf Tank cleanly beside each team's Vehicle Pad
 * so players can immediately ski over and press [E] to mount and fly!
 */
export function buildVehiclesForMap(
  map: MapDefinition,
  baseObjects: readonly BaseObjectState[],
): VehicleState[] {
  const vehicles: VehicleState[] = [];
  let nextId = 1;

  for (let t = 0; t < 2; t++) {
    const team = t as TeamId;
    const vpad = baseObjects.find((o) => o.team === team && o.kind === 'vpad');
    const anchor = vpad?.pos ?? {
      x: 34,
      y: map.heightAt(34, map.flagHome[team].z),
      z: map.flagHome[team].z,
    };
    const faceYaw = team === 0 ? 0 : Math.PI;
    const sgn = team === 0 ? 1 : -1;

    const layout: Array<{ kind: VehicleKind; dx: number; dz: number }> = [
      { kind: 'grav_cycle', dx: -9, dz: -6 * sgn },
      { kind: 'shrike', dx: 0, dz: 0 },
      { kind: 'beowulf', dx: 11, dz: -6 * sgn },
    ];

    for (const item of layout) {
      const spec = VEHICLE_SPECS[item.kind];
      const sx = anchor.x + item.dx;
      const sz = anchor.z + item.dz;
      const sy = Math.max(map.heightAt(sx, sz), anchor.y) + spec.hoverHeight;
      const spawnPos: Vec3 = { x: sx, y: sy, z: sz };
      vehicles.push({
        id: nextId++,
        team,
        kind: item.kind,
        pos: { ...spawnPos },
        vel: { x: 0, y: 0, z: 0 },
        yaw: faceYaw,
        pitch: 0,
        roll: 0,
        radius: spec.radius,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        energy: spec.maxEnergy,
        maxEnergy: spec.maxEnergy,
        driverId: null,
        fireCooldown: 0,
        alive: true,
        respawnTimer: 0,
        spawnPos,
        spawnYaw: faceYaw,
      });
    }
  }

  return vehicles;
}

export function tryTogglePlayerVehicle(
  player: PlayerState,
  vehicles: VehicleState[],
  ctx: CombatContext,
): VehicleState | null {
  if (!player.alive) return null;

  // 1. Dismount current vehicle cleanly (inherits 75% velocity + upward hop for seamless eject-skiing!)
  if (player.vehicleId != null) {
    const v = vehicles.find((vh) => vh.id === player.vehicleId);
    player.vehicleId = null;
    if (v) {
      v.driverId = null;
      const basis = horizontalBasis(v.yaw);
      player.pos = {
        x: v.pos.x + basis.rightX * (v.radius + 1.2),
        y: Math.max(ctx.map.heightAt(v.pos.x, v.pos.z) + 1.5, v.pos.y + 1.8),
        z: v.pos.z + basis.rightZ * (v.radius + 1.2),
      };
      player.vel = {
        x: v.vel.x * 0.78,
        y: Math.max(v.vel.y * 0.5 + 8.5, 8.5),
        z: v.vel.z * 0.78,
      };
      player.grounded = false;
      ctx.events.push({
        type: 'vehicle_exit',
        timeSec: ctx.timeSec,
        actorId: player.id,
        label: VEHICLE_SPECS[v.kind].name,
        pos: { ...player.pos },
      });
    }
    return null;
  }

  // 2. Mount nearest alive unoccupied vehicle within 9.5m
  let nearest: VehicleState | null = null;
  let bestDist = 9.5;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!v.alive || v.driverId !== null) continue;
    const d = dist3(player.pos, v.pos);
    if (d < bestDist) {
      bestDist = d;
      nearest = v;
    }
  }

  if (nearest) {
    nearest.driverId = player.id;
    player.vehicleId = nearest.id;
    player.yaw = nearest.yaw;
    player.pos = { ...nearest.pos };
    player.vel = { ...nearest.vel };
    ctx.events.push({
      type: 'vehicle_enter',
      timeSec: ctx.timeSec,
      actorId: player.id,
      label: VEHICLE_SPECS[nearest.kind].name,
      pos: { ...nearest.pos },
    });
    return nearest;
  }
  return null;
}

export function applyDamageToVehicle(
  v: VehicleState,
  rawDamage: number,
  attackerId: number,
  attackerTeam: TeamId,
  weaponId: string,
  isDirect: boolean,
  ctx: CombatContext,
): void {
  if (!v.alive || rawDamage <= 0) return;
  if (!ctx.freeForAll && v.driverId !== null) {
    const driver = ctx.players.find((p) => p.id === v.driverId);
    if (driver && driver.team === attackerTeam && driver.id !== attackerId) return;
  }

  v.hp = Math.max(0, v.hp - rawDamage);
  ctx.events.push({
    type: 'hit',
    timeSec: ctx.timeSec,
    actorId: attackerId,
    targetId: -(2000 + v.id),
    weaponId,
    value: Math.round(rawDamage),
    isDirect,
    isMidair: v.kind === 'shrike',
    pos: { ...v.pos },
  });

  if (v.hp <= 0) {
    v.alive = false;
    v.respawnTimer = 18.0;
    const driver = v.driverId !== null ? ctx.players.find((p) => p.id === v.driverId) : undefined;
    v.driverId = null;
    if (driver) {
      driver.vehicleId = null;
      driver.vel.y = Math.max(driver.vel.y, 14);
      driver.hp = Math.max(1, driver.hp - 280);
    }
    const attacker = ctx.players.find((p) => p.id === attackerId);
    if (attacker && attacker.team !== v.team) attacker.score += 200;

    ctx.events.push({
      type: 'explosion',
      timeSec: ctx.timeSec,
      pos: { ...v.pos },
      radius: 13,
      colorHex: 0xff8c2b,
      actorId: attackerId,
    });
    ctx.events.push({
      type: 'vehicle_destroyed',
      timeSec: ctx.timeSec,
      actorId: attackerId,
      team: v.team,
      label: `${VEHICLE_SPECS[v.kind].name.toUpperCase()} DESTROYED!`,
      pos: { ...v.pos },
    });
  }
}

export function stepVehicles(
  dt: number,
  vehicles: VehicleState[],
  players: PlayerState[],
  inputsByPlayerId: ReadonlyMap<number, PlayerInput>,
  teamPower: readonly [boolean, boolean],
  map: MapDefinition,
  ctx: CombatContext,
): void {
  const bound = map.halfExtent - 16;

  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    const spec = VEHICLE_SPECS[v.kind];

    if (!v.alive) {
      if (teamPower[v.team]) {
        v.respawnTimer -= dt;
        if (v.respawnTimer <= 0) {
          v.alive = true;
          v.hp = spec.maxHp;
          v.energy = spec.maxEnergy;
          v.pos = { ...v.spawnPos };
          v.vel = { x: 0, y: 0, z: 0 };
          v.yaw = v.spawnYaw;
          v.pitch = 0;
          v.roll = 0;
          v.driverId = null;
        }
      }
      continue;
    }

    if (v.fireCooldown > 0) v.fireCooldown = Math.max(0, v.fireCooldown - dt);

    const driver = v.driverId !== null ? players.find((p) => p.id === v.driverId && p.alive) : null;
    if (v.driverId !== null && !driver) {
      v.driverId = null;
    }

    if (driver) {
      const inp = inputsByPlayerId.get(driver.id);
      if (inp) {
        const boosting = (inp.jet || inp.ski) && v.energy > 3;
        if (boosting) {
          v.energy = Math.max(0, v.energy - 28 * dt);
        } else {
          v.energy = Math.min(spec.maxEnergy, v.energy + spec.energyRegen * dt);
        }

        v.yaw = inp.yaw;
        v.pitch = clamp(inp.pitch, -1.1, 1.1);
        const basis = horizontalBasis(v.yaw);
        const targetCap = boosting ? spec.boostSpeed : spec.maxSpeed;

        if (v.kind === 'shrike') {
          // Agile VTOL 3D Flight Physics!
          const look = forwardFromYawPitch(v.yaw, v.pitch);
          const throttle = clamp(inp.moveForward, -0.7, 1.0);
          const strafe = clamp(inp.moveRight, -1, 1);
          const thrust = boosting ? spec.accel * 1.45 : spec.accel;

          v.vel.x += (look.x * throttle + basis.rightX * strafe * 0.72) * thrust * dt;
          v.vel.y += look.y * throttle * thrust * dt;
          v.vel.z += (look.z * throttle + basis.rightZ * strafe * 0.72) * thrust * dt;

          // VTOL hover-lift / climb (Space/Jet) or airbrake dive (Shift/Downjet)
          if (inp.jet) v.vel.y += 28 * dt;
          if (inp.downjet) v.vel.y -= 30 * dt;

          // Aerodynamic drag & soft speed ceiling
          const drag = Math.exp(-1.15 * dt);
          v.vel.x *= drag;
          v.vel.y *= Math.exp(-1.55 * dt);
          v.vel.z *= drag;

          const spd = len3(v.vel.x, v.vel.y, v.vel.z);
          if (spd > targetCap) {
            const s = targetCap / spd;
            v.vel.x *= s;
            v.vel.y *= s;
            v.vel.z *= s;
          }

          // Smooth banking roll into turns
          const lat = v.vel.x * basis.rightX + v.vel.z * basis.rightZ;
          v.roll += (clamp(-lat * 0.018, -0.6, 0.6) - v.roll) * Math.min(1, dt * 7);

          // Ground cushion prevents Shrike from digging underground
          const groundY = map.heightAt(v.pos.x, v.pos.z) + spec.hoverHeight;
          if (v.pos.y < groundY) {
            v.pos.y = groundY;
            if (v.vel.y < 0) v.vel.y = Math.max(0, -v.vel.y * 0.3);
          }

          // Midair Roadkill Ramming!
          if (spd > 32) {
            for (let pIdx = 0; pIdx < players.length; pIdx++) {
              const victim = players[pIdx];
              if (!victim.alive || victim.id === driver.id) continue;
              if (!ctx.freeForAll && victim.team === driver.team) continue;
              if (dist3(v.pos, victim.pos) < v.radius + 1.2) {
                victim.hp = 0;
                driver.score += 300;
                ctx.events.push({
                  type: 'accolade',
                  timeSec: ctx.timeSec,
                  actorId: driver.id,
                  targetId: victim.id,
                  label: 'SHRIKE ROADKILL!',
                  value: Math.round(spd * MS_TO_KMH),
                  pos: { ...victim.pos },
                  isMidair: !victim.grounded,
                });
                ctx.onPlayerKilled(victim, driver, 'shrike_ram', !victim.grounded);
              }
            }
          }
        } else {
          // Hovercraft Terrain-Skimming Physics (Grav Cycle & Beowulf Tank)
          const wishX = basis.fwdX * inp.moveForward + basis.rightX * inp.moveRight * 0.85;
          const wishZ = basis.fwdZ * inp.moveForward + basis.rightZ * inp.moveRight * 0.85;
          const accel = boosting ? spec.accel * 1.48 : spec.accel;
          v.vel.x += wishX * accel * dt;
          v.vel.z += wishZ * accel * dt;

          // Downhill gravity boost so Grav Cycles scream down ski-bowls!
          const n = map.normalAt(v.pos.x, v.pos.z);
          v.vel.x += n.x * GRAVITY * 0.85 * dt;
          v.vel.z += n.z * GRAVITY * 0.85 * dt;

          // Soft hover friction & speed cap
          const hDrag = Math.exp((v.kind === 'grav_cycle' ? -0.78 : -1.45) * dt);
          v.vel.x *= hDrag;
          v.vel.z *= hDrag;
          const hSpd = len2(v.vel.x, v.vel.z);
          if (hSpd > targetCap) {
            const s = targetCap / hSpd;
            v.vel.x *= s;
            v.vel.z *= s;
          }

          // Spring-damped hover suspension over smooth heightfield
          const targetY = map.heightAt(v.pos.x, v.pos.z) + spec.hoverHeight;
          const altErr = targetY - v.pos.y;
          if (altErr > -3.5) {
            v.vel.y += (altErr * 28.0 - v.vel.y * 6.5) * dt;
          } else {
            v.vel.y -= GRAVITY * 0.85 * dt;
          }
          if (v.pos.y < targetY - 1.1) {
            v.pos.y = targetY - 1.1;
            if (v.vel.y < 0) v.vel.y = 0;
          }

          const lat = v.vel.x * basis.rightX + v.vel.z * basis.rightZ;
          v.roll += (clamp(-lat * 0.015, -0.45, 0.45) - v.roll) * Math.min(1, dt * 8);
        }

        // Vehicle Weapons (LMB / R2)
        if (inp.fire && v.fireCooldown <= 0) {
          v.fireCooldown = spec.fireIntervalSec;
          const dir = forwardFromYawPitch(v.yaw, v.pitch);
          const startPos: Vec3 = {
            x: v.pos.x + dir.x * (v.radius + 1.2),
            y: v.pos.y + 0.6 + dir.y * (v.radius + 1.2),
            z: v.pos.z + dir.z * (v.radius + 1.2),
          };
          ctx.projectiles.push({
            id: ctx.nextProjectileId(),
            ownerId: driver.id,
            ownerTeam: driver.team,
            weaponId: v.kind === 'beowulf' ? 'fusion_mortar' : 'spinfusor',
            isGrenade: false,
            pos: { ...startPos },
            prevPos: { ...startPos },
            vel: {
              x: dir.x * spec.projSpeed + v.vel.x * 0.45,
              y: dir.y * spec.projSpeed + v.vel.y * 0.45,
              z: dir.z * spec.projSpeed + v.vel.z * 0.45,
            },
            age: 0,
            maxLifetime: 3.4,
            gravityScale: spec.gravityScale,
            splashRadius: spec.splashRadius,
            directDamage: spec.directDamage,
            splashDamage: spec.splashDamage,
            impulse: spec.impulse,
            selfImpulseScale: 0,
            selfDamageScale: 0,
            armTime: 0,
            bounces: false,
            knocksFlag: false,
            colorHex: spec.colorHex,
            discShape: v.kind !== 'beowulf',
            midairAccolade: v.kind === 'beowulf' ? 'MORTAR MIDAIR' : 'AIR MAIL',
          });
          ctx.events.push({
            type: 'weapon_fire',
            timeSec: ctx.timeSec,
            actorId: driver.id,
            weaponId: v.kind === 'beowulf' ? 'fusion_mortar' : 'spinfusor',
            pos: startPos,
            colorHex: spec.colorHex,
          });
        }
      }
    } else {
      // Unoccupied vehicle settles smoothly on hover cushion
      const drag = Math.exp(-3.5 * dt);
      v.vel.x *= drag;
      v.vel.z *= drag;
      const targetY = map.heightAt(v.pos.x, v.pos.z) + spec.hoverHeight;
      v.vel.y += ((targetY - v.pos.y) * 20 - v.vel.y * 7) * dt;
      v.roll *= Math.exp(-5 * dt);
      v.pitch *= Math.exp(-5 * dt);
      v.energy = Math.min(spec.maxEnergy, v.energy + spec.energyRegen * dt);
    }

    // Integrate position & clamp inside arena bounds
    v.pos.x += v.vel.x * dt;
    v.pos.y += v.vel.y * dt;
    v.pos.z += v.vel.z * dt;
    if (Math.abs(v.pos.x) > bound) {
      v.pos.x = Math.sign(v.pos.x) * bound;
      v.vel.x *= -0.4;
    }
    if (Math.abs(v.pos.z) > bound) {
      v.pos.z = Math.sign(v.pos.z) * bound;
      v.vel.z *= -0.4;
    }
    v.pos.y = Math.min(v.pos.y, 260);

    // Sync driver seat coordinates & top speed stats
    if (driver) {
      driver.pos = { x: v.pos.x, y: v.pos.y, z: v.pos.z };
      driver.vel = { x: v.vel.x, y: v.vel.y, z: v.vel.z };
      driver.yaw = v.yaw;
      driver.pitch = v.pitch;
      driver.skiing = false;
      driver.jetting = false;
      driver.downjetting = false;
      driver.grounded = false;
      const kmh = len3(v.vel.x, v.vel.y, v.vel.z) * MS_TO_KMH;
      if (kmh > driver.topSpeedKmh) driver.topSpeedKmh = kmh;
    }
  }
}
