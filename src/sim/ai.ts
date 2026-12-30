import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, type DetRng, dist3, len2, len3, type Vec3 } from './detMath';
import { segmentHitsWorld } from './terrain';
import {
  type BaseObjectState,
  type BotDifficulty,
  type FlagState,
  type GameModeId,
  type MapDefinition,
  neutralInput,
  type PlayerInput,
  type PlayerState,
  type TeamId,
  type VehicleState,
} from './types';

const DIFFICULTY_TUNING: Record<
  BotDifficulty,
  { aimJitterRad: number; fireRange: number; leadAccuracy: number; skiSkill: number }
> = {
  rookie: { aimJitterRad: 0.09, fireRange: 95, leadAccuracy: 0.62, skiSkill: 0.72 },
  veteran: { aimJitterRad: 0.042, fireRange: 135, leadAccuracy: 0.86, skiSkill: 0.92 },
  shazbot: { aimJitterRad: 0.018, fireRange: 165, leadAccuracy: 0.97, skiSkill: 1.0 },
};

function hasLineOfSight(from: Vec3, to: Vec3, map: MapDefinition): boolean {
  const d = dist3(from, to);
  if (d < 2.0) return true;
  const steps = clamp(Math.ceil(d / 16), 4, 12);
  return !segmentHitsWorld(from, to, map, steps).hit;
}

/**
 * Compute authentic yaw/pitch to lead a moving target with a projectile that inherits shooter velocity.
 */
function computeLeadAngles(
  shooter: PlayerState,
  targetPos: Vec3,
  targetVel: Vec3,
  projSpeed: number,
  inheritance: number,
  gravityScale: number,
  leadAccuracy: number,
): { yaw: number; pitch: number; dist: number } {
  const armor = ARMOR_CLASSES[shooter.armorClass];
  const ox = shooter.pos.x;
  const oy = shooter.pos.y + armor.eyeHeight;
  const oz = shooter.pos.z;

  const dx0 = targetPos.x - ox;
  const dy0 = targetPos.y + 1.0 - oy;
  const dz0 = targetPos.z - oz;
  const dist = len3(dx0, dy0, dz0);
  const tFlight = clamp(dist / Math.max(25, projSpeed), 0.04, 2.2) * leadAccuracy;

  // Compensate for target velocity AND our own inherited projectile velocity!
  const aimX = dx0 + (targetVel.x - shooter.vel.x * inheritance) * tFlight;
  const aimY =
    dy0 +
    (targetVel.y - shooter.vel.y * inheritance) * tFlight +
    0.5 * 24.0 * gravityScale * tFlight * tFlight;
  const aimZ = dz0 + (targetVel.z - shooter.vel.z * inheritance) * tFlight;

  const yaw = Math.atan2(-aimX, -aimZ);
  const horiz = Math.max(0.001, len2(aimX, aimZ));
  const pitch = clamp(Math.atan2(aimY, horiz), -1.25, 1.25);
  return { yaw, pitch, dist };
}

/**
 * Skiing-Capable Tactical Tribes Bot AI:
 * Generates pure deterministic `PlayerInput` frames obeying exact 120 Hz physics:
 * - LOS-gated firing (`hasLineOfSight`) + forward obstacle avoidance
 * - Capper self disc-jump / Impact Nitron boosts down slopes for 250+ km/h flag grabs
 * - Raider generator/turret assaults (routing through open hangar bays) & Technician field repair
 * - Vehicle piloting (up to 1 Shrike/Beowulf bot pilot per team with low-HP eject)
 */
export function computeBotInput(
  bot: PlayerState,
  players: readonly PlayerState[],
  flags: readonly [FlagState, FlagState],
  map: MapDefinition,
  mode: GameModeId,
  difficulty: BotDifficulty,
  rng: DetRng,
  dt: number,
  baseObjects: readonly BaseObjectState[] = [],
  vehicles: readonly VehicleState[] = [],
  timeSec = 0,
): PlayerInput {
  const out = neutralInput(bot.yaw, bot.pitch);
  if (!bot.alive) return out;

  const tune = DIFFICULTY_TUNING[difficulty];
  const enemyTeam: TeamId = bot.team === 0 ? 1 : 0;
  const ownFlag = flags[bot.team];
  const enemyFlag = flags[enemyTeam];
  const armor = ARMOR_CLASSES[bot.armorClass];
  const eyePos: Vec3 = { x: bot.pos.x, y: bot.pos.y + armor.eyeHeight, z: bot.pos.z };

  bot.botDecisionTimer -= dt;
  if (bot.botDecisionTimer <= 0) {
    bot.botDecisionTimer = 0.45 + rng.next() * 0.4;
    if (rng.next() < 0.35) bot.botStrafeDir = -bot.botStrafeDir;
  }
  if (bot.botBoostTimer > 0) {
    bot.botBoostTimer = Math.max(0, bot.botBoostTimer - dt);
  }

  // 0. If currently piloting a vehicle, fly/drive tactically & fire at visible targets!
  if (bot.vehicleId != null) {
    const veh = vehicles.find((v) => v.id === bot.vehicleId && v.alive);
    if (!veh) {
      return out;
    }
    if (veh.hp < veh.maxHp * 0.18) {
      out.interact = true;
      return out;
    }

    let vTarget: PlayerState | null = null;
    let vBestDist = 165;
    for (let i = 0; i < players.length; i++) {
      const other = players[i];
      if (!other.alive || other.id === bot.id) continue;
      if (mode !== 'rabbit' && other.team === bot.team) continue;
      const d = dist3(veh.pos, other.pos);
      if (d < vBestDist) {
        const tPos: Vec3 = { x: other.pos.x, y: other.pos.y + 1.1, z: other.pos.z };
        if (hasLineOfSight({ x: veh.pos.x, y: veh.pos.y + 0.8, z: veh.pos.z }, tPos, map)) {
          vBestDist = d;
          vTarget = other;
        }
      }
    }

    const vGoal: Vec3 =
      vTarget?.pos ??
      (mode === 'ctf' ? (!ownFlag.atHome ? ownFlag.pos : enemyFlag.pos) : { x: 0, y: 50, z: 0 });
    const dx = vGoal.x - veh.pos.x;
    const dz = vGoal.z - veh.pos.z;
    const groundY = map.heightAt(veh.pos.x, veh.pos.z);
    const alt = veh.pos.y - groundY;

    if (veh.kind === 'shrike') {
      out.moveForward = 1;
      out.jet = alt < 24;
      out.downjet = alt > 52;
      if (vTarget) {
        const lead = computeLeadAngles(
          bot,
          vTarget.pos,
          vTarget.vel,
          175,
          0.45,
          0,
          tune.leadAccuracy,
        );
        out.yaw = lead.yaw;
        out.pitch = clamp(lead.pitch, -0.55, 0.45);
        out.fire = true;
      } else {
        out.yaw = Math.atan2(-dx, -dz);
        out.pitch = clamp((groundY + 34 - veh.pos.y) * 0.025, -0.35, 0.35);
      }
    } else {
      out.moveForward = vBestDist > 22 || !vTarget ? 1 : 0.2;
      out.ski = dist3(veh.pos, vGoal) > 65;
      if (vTarget) {
        const lead = computeLeadAngles(
          bot,
          vTarget.pos,
          vTarget.vel,
          veh.kind === 'beowulf' ? 112 : 155,
          0.45,
          veh.kind === 'beowulf' ? 0.72 : 0,
          tune.leadAccuracy,
        );
        out.yaw = lead.yaw;
        out.pitch = clamp(lead.pitch, -0.45, 0.75);
        out.fire = true;
      } else {
        out.yaw = Math.atan2(-dx, -dz);
        out.pitch = -0.02;
      }
    }
    return out;
  }

  // 1. Pick strategic navigation goal based on mode, role, base play & vehicle availability
  let navGoal: Vec3 = { x: 0, y: map.heightAt(0, 0), z: 0 };
  let wantsFastSki = true;
  let raidTarget: BaseObjectState | null = null;
  let repairTarget: BaseObjectState | null = null;
  let vehicleGoal: VehicleState | null = null;

  const isTeamBaseMode = (mode === 'ctf' || mode === 'tdm') && baseObjects.length > 0;

  // Consider mounting an available friendly Shrike or Beowulf (max 1 bot pilot per team!)
  if (
    isTeamBaseMode &&
    timeSec > 4 &&
    bot.carryingFlagTeam === null &&
    (bot.botRole === 'duelist' || bot.botRole === 'raider') &&
    vehicles.length > 0
  ) {
    const teamBotDriving = players.some(
      (pl) => pl.isBot && pl.team === bot.team && pl.alive && pl.vehicleId != null,
    );
    if (!teamBotDriving) {
      let bestVeh: VehicleState | null = null;
      let bestVehDist = 160;
      for (let i = 0; i < vehicles.length; i++) {
        const v = vehicles[i];
        if (!v.alive || v.driverId !== null || v.team !== bot.team) continue;
        if (v.kind !== 'shrike' && v.kind !== 'beowulf') continue;
        const d = dist3(bot.pos, v.pos);
        if (d < bestVehDist) {
          bestVehDist = d;
          bestVeh = v;
        }
      }
      if (bestVeh) {
        vehicleGoal = bestVeh;
        navGoal = bestVeh.pos;
        wantsFastSki = bestVehDist > 16;
        if (bestVehDist <= 8.5) {
          out.interact = true;
        }
      }
    }
  }

  if (!vehicleGoal) {
    if (mode === 'rabbit') {
      const rabbitFlag = flags[1];
      if (bot.carryingFlagTeam !== null) {
        const orbitAng = bot.id * 1.1 + bot.botStrafeDir * 1.4;
        const rx = Math.cos(orbitAng) * map.halfExtent * 0.45;
        const rz = Math.sin(orbitAng) * map.halfExtent * 0.45;
        navGoal = { x: rx, y: map.heightAt(rx, rz), z: rz };
      } else {
        navGoal = rabbitFlag.pos;
      }
    } else if (mode === 'arena') {
      const roamX = Math.sin(bot.id * 1.9 + bot.botStrafeDir) * (map.halfExtent * 0.25);
      const roamZ = Math.cos(bot.id * 1.3) * (map.halfExtent * 0.22);
      navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
    } else if (bot.botRole === 'tech' && isTeamBaseMode && bot.carryingFlagTeam === null) {
      // Technician repairs damaged/destroyed friendly generator or turret
      const damaged = baseObjects
        .filter((o) => o.team === bot.team && o.destructible && o.hp < o.maxHp * 0.85)
        .sort((a, b) => (a.kind === 'generator' ? -1 : b.kind === 'generator' ? 1 : a.hp - b.hp));
      if (damaged.length > 0) {
        repairTarget = damaged[0];
        navGoal = repairTarget.pos;
        const dRep = dist3(bot.pos, repairTarget.pos);
        wantsFastSki = dRep > 14;
        if (dRep <= 9.0) {
          out.interact = true;
        }
      } else {
        navGoal = ownFlag.homePos;
        wantsFastSki = dist3(bot.pos, navGoal) > 32;
      }
    } else if (bot.botRole === 'raider' && isTeamBaseMode && bot.carryingFlagTeam === null) {
      // Raider assaults enemy Generator (through front hangar opening) or enemy Turrets
      const targets = baseObjects
        .filter((o) => o.team === enemyTeam && o.destructible && o.hp > 0)
        .sort((a, b) => (a.kind === 'generator' ? -1 : b.kind === 'generator' ? 1 : 0));
      if (targets.length > 0) {
        raidTarget = targets[0];
        if (raidTarget.kind === 'generator') {
          const genAim: Vec3 = {
            x: raidTarget.pos.x,
            y: raidTarget.pos.y + 1.8,
            z: raidTarget.pos.z,
          };
          const genDist = dist3(bot.pos, raidTarget.pos);
          if (genDist > 26 && !hasLineOfSight(eyePos, genAim, map)) {
            const frontZ = raidTarget.pos.z - (raidTarget.team === 0 ? 18 : -18);
            navGoal = { x: 0, y: map.heightAt(0, frontZ), z: frontZ };
          } else {
            navGoal = raidTarget.pos;
            wantsFastSki = genDist > 28;
          }
        } else {
          navGoal = raidTarget.pos;
          wantsFastSki = dist3(bot.pos, raidTarget.pos) > 42;
        }
      } else {
        navGoal = enemyFlag.pos;
      }
    } else if (mode === 'ctf') {
      if (bot.carryingFlagTeam !== null) {
        navGoal = ownFlag.homePos;
      } else if (bot.botRole === 'hof') {
        navGoal = !ownFlag.atHome && ownFlag.carrierId === null ? ownFlag.pos : ownFlag.homePos;
        wantsFastSki = dist3(bot.pos, navGoal) > 28;
      } else if (bot.botRole === 'chaser' && !ownFlag.atHome) {
        navGoal = ownFlag.pos;
      } else if (bot.botRole === 'capper') {
        const routes = map.capRoutes[bot.team];
        const route = routes[bot.botRouteIdx % routes.length];
        if (
          !enemyFlag.atHome &&
          enemyFlag.carrierId === null &&
          dist3(bot.pos, enemyFlag.pos) < 120
        ) {
          navGoal = enemyFlag.pos;
        } else {
          const wp = route[bot.botWaypointIdx % route.length];
          if (dist3(bot.pos, wp) < 32) {
            bot.botWaypointIdx = (bot.botWaypointIdx + 1) % route.length;
          }
          navGoal = route[bot.botWaypointIdx % route.length];
        }
      } else {
        const roamX = Math.sin(bot.id * 1.7 + bot.botStrafeDir) * 115;
        const roamZ = (bot.team === 0 ? -1 : 1) * 40;
        navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
      }
    } else {
      const roamX = Math.cos(bot.id * 2.1) * 120;
      const roamZ = Math.sin(bot.id * 1.3) * 140;
      navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
    }
  }

  // 2. Find best visible (LOS-checked!) combat target
  let bestTarget: PlayerState | null = null;
  let bestDist = tune.fireRange;
  let nearestEnemyDist = 999;
  for (let i = 0; i < players.length; i++) {
    const other = players[i];
    if (!other.alive || other.id === bot.id) continue;
    if (mode !== 'rabbit' && other.team === bot.team) continue;
    const d = dist3(bot.pos, other.pos);
    if (d < nearestEnemyDist) nearestEnemyDist = d;
    const effectiveDist =
      mode === 'rabbit' && other.carryingFlagTeam !== null
        ? d * 0.35
        : other.carryingFlagTeam !== null
          ? d * 0.62
          : d;
    if (effectiveDist < bestDist && d <= tune.fireRange) {
      const tAim: Vec3 = { x: other.pos.x, y: other.pos.y + 1.1, z: other.pos.z };
      if (hasLineOfSight(eyePos, tAim, map)) {
        bestDist = effectiveDist;
        bestTarget = other;
      }
    }
  }

  // 3. Movement steering: ski bowls, jet over crests, Downjet into downslopes, avoid obstacles!
  const toGoalX = navGoal.x - bot.pos.x;
  const toGoalZ = navGoal.z - bot.pos.z;
  const goalDist = len2(toGoalX, toGoalZ);
  const navYaw = Math.atan2(-toGoalX, -toGoalZ);

  const curSpeed = len2(bot.vel.x, bot.vel.z);
  const curGroundY = map.heightAt(bot.pos.x, bot.pos.z);
  const altitude = bot.pos.y - curGroundY;
  const dirX = goalDist > 1 ? toGoalX / goalDist : -Math.sin(navYaw);
  const dirZ = goalDist > 1 ? toGoalZ / goalDist : -Math.cos(navYaw);
  const aheadX = bot.pos.x + dirX * 18;
  const aheadZ = bot.pos.z + dirZ * 18;
  const aheadSlope = map.heightAt(aheadX, aheadZ) - curGroundY;

  out.ski = wantsFastSki && (curSpeed > 11 || aheadSlope < -0.5 || altitude > 1.5);
  out.moveForward = goalDist > 8 ? 1 : 0;

  // Forward obstacle avoidance (walls/towers/steep ridges 14m ahead)
  let blockedAhead = false;
  if (goalDist > 16) {
    const probeFrom: Vec3 = { x: bot.pos.x, y: bot.pos.y + 1.2, z: bot.pos.z };
    const probeTo: Vec3 = {
      x: bot.pos.x + dirX * 14,
      y: bot.pos.y + 1.2,
      z: bot.pos.z + dirZ * 14,
    };
    if (segmentHitsWorld(probeFrom, probeTo, map, 4).hit) {
      blockedAhead = true;
      out.moveRight = bot.botStrafeDir;
    }
  }

  // Jet up hills or to clear structures/creasts when energy is healthy
  const risingSlope = aheadSlope > 2.2;
  const lowEnergy = bot.energy < 24;
  if (
    (wantsFastSki &&
      !lowEnergy &&
      (risingSlope || (curSpeed > 26 && altitude < 4 && aheadSlope > 0.6))) ||
    (blockedAhead && bot.energy > 20)
  ) {
    out.jet = true;
  }

  // Downjet into bowls when descending with Downjet pack!
  if (
    bot.pack === 'downjet' &&
    !out.jet &&
    bot.energy > 35 &&
    aheadSlope < -2.4 &&
    altitude > 1.0 &&
    altitude < 26 &&
    tune.skiSkill > 0.8
  ) {
    out.downjet = true;
  }

  // Thrust pack burst when starting a cap/chase from low speed
  if (
    bot.pack === 'thrust' &&
    bot.thrustCooldown <= 0 &&
    curSpeed < 30 &&
    goalDist > 60 &&
    bot.energy > 55
  ) {
    out.packActivate = true;
  }

  // Shield pack toggle when taking fire
  if (bot.pack === 'shield') {
    const underFire = bestTarget !== null && bestDist < 75 && bot.energy > 30;
    bot.shieldActive = underFire;
  }

  // Capper / Carrier self disc-jump or Impact Nitron speed boost downslopes!
  if (
    !repairTarget &&
    !vehicleGoal &&
    (bot.botRole === 'capper' || bot.carryingFlagTeam !== null) &&
    bot.botBoostTimer <= 0 &&
    curSpeed < 58 &&
    aheadSlope < -1.0 &&
    altitude < 3.0 &&
    bot.hp > bot.maxHp * 0.62 &&
    nearestEnemyDist > 45 &&
    bot.fireCooldown <= 0
  ) {
    out.yaw = navYaw + Math.PI;
    out.pitch = -0.82;
    out.ski = true;
    out.moveForward = -1; // Facing backward -> -1 keeps pushing toward navGoal!
    if (bot.grenadeType === 'impact_nitron' && bot.grenadeAmmo > 1 && bot.grenadeCooldown <= 0) {
      out.grenade = true;
    } else {
      out.weaponSlot = 0;
      out.fire = true;
    }
    bot.botBoostTimer = 5.5;
    return out;
  }

  // 4. Aiming & weapon selection (only fires when LOS is clear!)
  if (bestTarget) {
    const targetDist = dist3(bot.pos, bestTarget.pos);
    const targetAlt = bestTarget.pos.y - map.heightAt(bestTarget.pos.x, bestTarget.pos.z);

    const slot0Spec = WEAPONS[bot.weapons[0]];
    const slot1Spec = WEAPONS[bot.weapons[1]];
    if (
      slot1Spec.id === 'chaingun' &&
      targetDist > 42 &&
      targetAlt > 6 &&
      bot.armorClass !== 'heavy'
    ) {
      out.weaponSlot = 1;
    } else if (slot1Spec.id === 'fusion_mortar' && targetDist > 55 && targetAlt < 3) {
      out.weaponSlot = 1;
    } else {
      out.weaponSlot = 0;
    }

    const activeSpec = out.weaponSlot === 0 ? slot0Spec : slot1Spec;
    const lead = computeLeadAngles(
      bot,
      bestTarget.pos,
      bestTarget.vel,
      activeSpec.projectileSpeed,
      activeSpec.inheritance,
      activeSpec.gravityScale,
      tune.leadAccuracy,
    );

    out.yaw = lead.yaw + (rng.next() - 0.5) * tune.aimJitterRad * 2;
    out.pitch = clamp(lead.pitch + (rng.next() - 0.5) * tune.aimJitterRad * 1.5, -1.2, 1.2);
    out.fire = true;

    const angleDiff = navYaw - out.yaw;
    out.moveForward = Math.cos(angleDiff);
    out.moveRight = -Math.sin(angleDiff);

    if (
      bot.grenadeType === 'impact_nitron' &&
      bot.grenadeAmmo > 0 &&
      bot.grenadeCooldown <= 0 &&
      bestTarget.carryingFlagTeam !== null &&
      targetDist < 38
    ) {
      out.grenade = true;
    }
  } else if (raidTarget && dist3(bot.pos, raidTarget.pos) <= 120) {
    const rAim: Vec3 = {
      x: raidTarget.pos.x,
      y: raidTarget.pos.y + 1.8,
      z: raidTarget.pos.z,
    };
    if (hasLineOfSight(eyePos, rAim, map)) {
      const dx = rAim.x - eyePos.x;
      const dy = rAim.y - eyePos.y;
      const dz = rAim.z - eyePos.z;
      out.yaw = Math.atan2(-dx, -dz);
      out.pitch = clamp(Math.atan2(dy, Math.max(0.01, len2(dx, dz))), -1.1, 1.1);
      out.weaponSlot = 0;
      out.fire = true;
    } else {
      out.yaw = navYaw;
      out.pitch = clamp(aheadSlope * 0.025, -0.35, 0.35);
    }
  } else {
    out.yaw = navYaw;
    out.pitch = clamp(aheadSlope * 0.025, -0.35, 0.35);
    if (!blockedAhead) {
      out.moveRight = curSpeed > 25 ? bot.botStrafeDir * 0.25 : 0;
    }
  }

  return out;
}
