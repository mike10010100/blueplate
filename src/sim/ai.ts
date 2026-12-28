import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, type DetRng, dist3, len2, len3, type Vec3 } from './detMath';
import {
  type BotDifficulty,
  type FlagState,
  type GameModeId,
  type MapDefinition,
  neutralInput,
  type PlayerInput,
  type PlayerState,
  type TeamId,
} from './types';

const DIFFICULTY_TUNING: Record<
  BotDifficulty,
  { aimJitterRad: number; fireRange: number; leadAccuracy: number; skiSkill: number }
> = {
  rookie: { aimJitterRad: 0.09, fireRange: 95, leadAccuracy: 0.62, skiSkill: 0.72 },
  veteran: { aimJitterRad: 0.042, fireRange: 135, leadAccuracy: 0.86, skiSkill: 0.92 },
  shazbot: { aimJitterRad: 0.018, fireRange: 165, leadAccuracy: 0.97, skiSkill: 1.0 },
};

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
 * Skiing-Capable AI Bot Controller:
 * Generates pure `PlayerInput` frames obeying the exact same 120 Hz movement physics as humans—
 * carving bowls, jetting over ridges, using Downjet into downhill slopes, chasing flag carriers,
 * and leading Spinfusor/Chaingun shots!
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
): PlayerInput {
  const out = neutralInput(bot.yaw, bot.pitch);
  if (!bot.alive) return out;

  const tune = DIFFICULTY_TUNING[difficulty];
  const enemyTeam: TeamId = bot.team === 0 ? 1 : 0;
  const ownFlag = flags[bot.team];
  const enemyFlag = flags[enemyTeam];

  bot.botDecisionTimer -= dt;
  if (bot.botDecisionTimer <= 0) {
    bot.botDecisionTimer = 0.45 + rng.next() * 0.4;
    if (rng.next() < 0.35) bot.botStrafeDir = -bot.botStrafeDir;
  }

  // 1. Pick strategic navigation goal based on mode & role
  let navGoal: Vec3 = { x: 0, y: map.heightAt(0, 0), z: 0 };
  let wantsFastSki = true;

  if (mode === 'rabbit') {
    const rabbitFlag = flags[1];
    if (bot.carryingFlagTeam !== null) {
      // I am the Rabbit -> carve high-speed evasion loops around the outer bowls!
      const orbitAng = bot.id * 1.1 + bot.botStrafeDir * 1.4;
      const rx = Math.cos(orbitAng) * map.halfExtent * 0.45;
      const rz = Math.sin(orbitAng) * map.halfExtent * 0.45;
      navGoal = { x: rx, y: map.heightAt(rx, rz), z: rz };
    } else {
      // Hunt the Rabbit or race for the loose golden Rabbit flag!
      navGoal = rabbitFlag.pos;
    }
  } else if (mode === 'arena') {
    // Honor-Fusor Arena: intense midfield bowl aerial dueling!
    const roamX = Math.sin(bot.id * 1.9 + bot.botStrafeDir) * (map.halfExtent * 0.25);
    const roamZ = Math.cos(bot.id * 1.3) * (map.halfExtent * 0.22);
    navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
  } else if (mode === 'ctf') {
    if (bot.carryingFlagTeam !== null) {
      // Carrying enemy flag -> ski straight home along high-speed flank!
      navGoal = ownFlag.homePos;
    } else if (bot.botRole === 'hof') {
      // Heavy on Flag: defend own flag stand (or chase nearby dropped flag)
      navGoal = !ownFlag.atHome && ownFlag.carrierId === null ? ownFlag.pos : ownFlag.homePos;
      wantsFastSki = dist3(bot.pos, navGoal) > 28;
    } else if (bot.botRole === 'chaser' && !ownFlag.atHome) {
      // Intercept enemy flag carrier or return dropped flag
      navGoal = ownFlag.pos;
    } else if (bot.botRole === 'capper') {
      // Follow curved bowl cap route to enemy flag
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
      // Midfield duelist roams the central valley & bowls
      const roamX = Math.sin(bot.id * 1.7 + bot.botStrafeDir) * 115;
      const roamZ = (bot.team === 0 ? -1 : 1) * 40;
      navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
    }
  } else {
    // TDM / Sandbox: roam bowls toward nearest enemy
    const roamX = Math.cos(bot.id * 2.1) * 120;
    const roamZ = Math.sin(bot.id * 1.3) * 140;
    navGoal = { x: roamX, y: map.heightAt(roamX, roamZ), z: roamZ };
  }

  // 2. Find best visible combat target (Free-for-all hunting in Rabbit, team-vs-team otherwise)
  let bestTarget: PlayerState | null = null;
  let bestDist = tune.fireRange;
  for (let i = 0; i < players.length; i++) {
    const other = players[i];
    if (!other.alive || other.id === bot.id) continue;
    if (mode !== 'rabbit' && other.team === bot.team) continue;
    const d = dist3(bot.pos, other.pos);
    // Prioritize Rabbit / enemy flag carrier!
    const effectiveDist =
      mode === 'rabbit' && other.carryingFlagTeam !== null
        ? d * 0.35
        : other.carryingFlagTeam !== null
          ? d * 0.62
          : d;
    if (effectiveDist < bestDist) {
      bestDist = effectiveDist;
      bestTarget = other;
    }
  }

  // 3. Movement steering: ski bowls, jet over crests, Downjet into downslopes!
  const toGoalX = navGoal.x - bot.pos.x;
  const toGoalZ = navGoal.z - bot.pos.z;
  const goalDist = len2(toGoalX, toGoalZ);
  const navYaw = Math.atan2(-toGoalX, -toGoalZ);

  const curSpeed = len2(bot.vel.x, bot.vel.z);
  const curGroundY = map.heightAt(bot.pos.x, bot.pos.z);
  const altitude = bot.pos.y - curGroundY;
  const aheadX = bot.pos.x + (goalDist > 1 ? (toGoalX / goalDist) * 18 : 0);
  const aheadZ = bot.pos.z + (goalDist > 1 ? (toGoalZ / goalDist) * 18 : 0);
  const aheadSlope = map.heightAt(aheadX, aheadZ) - curGroundY;

  out.ski = wantsFastSki && (curSpeed > 11 || aheadSlope < -0.5 || altitude > 1.5);
  out.moveForward = goalDist > 8 ? 1 : 0;

  // Jet up hills or to clear structures/creasts when energy is healthy
  const risingSlope = aheadSlope > 2.2;
  const lowEnergy = bot.energy < 24;
  if (
    wantsFastSki &&
    !lowEnergy &&
    (risingSlope || (curSpeed > 26 && altitude < 4 && aheadSlope > 0.6))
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

  // 4. Aiming & weapon selection
  if (bestTarget && dist3(bot.pos, bestTarget.pos) <= tune.fireRange) {
    const targetDist = dist3(bot.pos, bestTarget.pos);
    const targetAlt = bestTarget.pos.y - map.heightAt(bestTarget.pos.x, bestTarget.pos.z);

    // Switch to Chaingun for high-altitude distant targets, Spinfusor/Mortar for close/ground/midair duels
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

    // Smooth look + difficulty-tuned jitter
    out.yaw = lead.yaw + (rng.next() - 0.5) * tune.aimJitterRad * 2;
    out.pitch = clamp(lead.pitch + (rng.next() - 0.5) * tune.aimJitterRad * 1.5, -1.2, 1.2);
    out.fire = true;

    // While fighting, steer sideways relative to look direction toward navGoal!
    const angleDiff = navYaw - out.yaw;
    out.moveForward = Math.cos(angleDiff);
    out.moveRight = -Math.sin(angleDiff);

    // Throw Impact Nitron if enemy flag carrier is close!
    if (
      bot.grenadeType === 'impact_nitron' &&
      bot.grenadeAmmo > 0 &&
      bot.grenadeCooldown <= 0 &&
      bestTarget.carryingFlagTeam !== null &&
      targetDist < 38
    ) {
      out.grenade = true;
    }
  } else {
    // Pure navigation look
    out.yaw = navYaw;
    out.pitch = clamp(aheadSlope * 0.025, -0.35, 0.35);
    out.moveRight = curSpeed > 25 ? bot.botStrafeDir * 0.25 : 0;
  }

  return out;
}
