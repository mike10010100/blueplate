import { ARMOR_CLASSES, getEffectiveEnergyRegen, getEffectiveMaxEnergy } from '../content/loadouts';
import { clamp, dot3, GRAVITY, horizontalBasis, len2, len3, MS_TO_KMH } from './detMath';
import { resolveStructureCollisions } from './terrain';
import type { MapDefinition, PlayerInput, PlayerState, SimEvent } from './types';

/**
 * Pure deterministic 120 Hz FPS-Z Movement Integrator (v2 — Tuned for crisp Tribes: Ascend feel):
 * - Frictionless Skiing with 100% tangential energy preservation & responsive speed-scaled carving
 * - Zero low-speed molasses (pushing Forward while holding Ski accelerates cleanly up to ~80 km/h)
 * - Snappy Jetpack ground-pop (+7.5 m/s instant liftoff) + responsive midair trajectory steering
 * - Blistering Legions-style Downjet Pack: slam downward into bowls to surge 120 -> 260+ km/h!
 */
export function stepPlayerMovement(
  p: PlayerState,
  input: PlayerInput,
  map: MapDefinition,
  dt: number,
  timeSec: number,
  events?: SimEvent[],
): void {
  if (!p.alive) return;

  const armor = ARMOR_CLASSES[p.armorClass];
  p.maxEnergy = getEffectiveMaxEnergy(armor, p.pack);
  const energyRegen = getEffectiveEnergyRegen(armor, p.pack);

  p.yaw = input.yaw;
  p.pitch = clamp(input.pitch, -1.48, 1.48);

  if (p.thrustCooldown > 0) p.thrustCooldown = Math.max(0, p.thrustCooldown - dt);

  const basis = horizontalBasis(p.yaw);
  const inFwd = clamp(input.moveForward, -1, 1);
  const inRight = clamp(input.moveRight, -1, 1);
  let wishX = basis.fwdX * inFwd + basis.rightX * inRight;
  let wishZ = basis.fwdZ * inFwd + basis.rightZ * inRight;
  const wishLen = len2(wishX, wishZ);
  if (wishLen > 1) {
    wishX /= wishLen;
    wishZ /= wishLen;
  }

  // Pack activation (Thrust dash)
  if (input.packActivate && p.pack === 'thrust' && p.thrustCooldown <= 0 && p.energy >= 35) {
    const dirX = wishLen > 0.1 ? wishX : basis.fwdX;
    const dirZ = wishLen > 0.1 ? wishZ : basis.fwdZ;
    const curSpd = len2(p.vel.x, p.vel.z);
    const burst = curSpd < 45 ? 34.0 : 22.0;
    p.vel.x += dirX * burst;
    p.vel.z += dirZ * burst;
    p.vel.y = Math.max(p.vel.y + 6.0, 7.5);
    p.energy = Math.max(0, p.energy - 36);
    p.energyRegenTimer = armor.energyRegenDelay + 0.12;
    p.thrustCooldown = 4.0;
    p.grounded = false;
    events?.push({
      type: 'thrust_dash',
      timeSec,
      actorId: p.id,
      pos: { ...p.pos },
    });
  }

  if (p.pack === 'shield') {
    if (p.shieldActive && p.energy <= 2) {
      p.shieldActive = false;
    } else if (p.shieldActive) {
      p.energy = Math.max(0, p.energy - 6.0 * dt);
      p.energyRegenTimer = 0.25;
    }
  } else {
    p.shieldActive = false;
  }

  const wantsJet = input.jet && p.energy > 0.5;
  const canDownjet = p.pack === 'downjet';
  const wantsDownjet = canDownjet && input.downjet && !wantsJet && p.energy > 0.5;

  const prevJetting = p.jetting;
  p.jetting = wantsJet;
  p.downjetting = wantsDownjet;
  p.skiing = input.ski;

  // Energy burn vs crisp Tribes recharge
  if (wantsJet) {
    p.energy = Math.max(0, p.energy - armor.jetEnergyPerSec * dt);
    p.energyRegenTimer = armor.energyRegenDelay;
  } else if (wantsDownjet) {
    p.energy = Math.max(0, p.energy - armor.downjetEnergyPerSec * dt);
    p.energyRegenTimer = armor.energyRegenDelay * 0.8;
  } else if (p.energyRegenTimer > 0) {
    p.energyRegenTimer = Math.max(0, p.energyRegenTimer - dt);
  } else {
    p.energy = Math.min(p.maxEnergy, p.energy + energyRegen * dt);
  }

  // Evaluate ground state before integration
  const terrainY = map.heightAt(p.pos.x, p.pos.z);
  const terrainN = map.normalAt(p.pos.x, p.pos.z);
  const distAboveTerrain = p.pos.y - terrainY;
  const onTerrain =
    distAboveTerrain <= 0.35 &&
    dot3(p.vel.x, p.vel.y, p.vel.z, terrainN.x, terrainN.y, terrainN.z) <= 4.0;

  if (onTerrain && !wantsJet) {
    p.grounded = true;
    p.lastTerrainNormal = terrainN;
  } else if (wantsJet && p.vel.y > 0.5) {
    p.grounded = false;
  }

  const wasGrounded = p.grounded;

  // Crisp Jump / Ground-Jet Liftoff Pop (Tribes: Ascend signature feel!)
  if (p.grounded && (input.jump || (wantsJet && !prevJetting))) {
    p.vel.y = Math.max(p.vel.y, 0) + (input.jump ? armor.jumpImpulse : 7.8);
    if (wishLen > 0.1 && len2(p.vel.x, p.vel.z) < 24) {
      p.vel.x += wishX * 5.0;
      p.vel.z += wishZ * 5.0;
    }
    p.grounded = false;
  }

  if (p.grounded && !wantsJet) {
    const n = p.lastTerrainNormal;
    if (input.ski) {
      // === FRICTIONLESS TRIBES SKIING ===
      // 1. Project gravity cleanly onto slope tangent (amplified 1.22x for punchy alpine carving)
      const effG = GRAVITY * 1.22;
      const gDotN = -effG * n.y;
      p.vel.x += -gDotN * n.x * dt;
      p.vel.y += (-effG - gDotN * n.y) * dt;
      p.vel.z += -gDotN * n.z * dt;

      // 2. Downjet while skiing on a slope -> amplified downhill thrust into the bowl!
      if (wantsDownjet) {
        const downSlopeStrength = Math.sqrt(Math.max(0, 1 - n.y * n.y));
        const extraDown = armor.downjetAccelDown * 1.25 + armor.downjetSlopeBoost;
        const dDotN = -extraDown * n.y;
        p.vel.x += -dDotN * n.x * dt;
        p.vel.y += (-extraDown - dDotN * n.y) * dt;
        p.vel.z += -dDotN * n.z * dt;

        if (downSlopeStrength > 0.03) {
          const horizSpd = len2(p.vel.x, p.vel.z);
          if (horizSpd > 1.5) {
            const boost = armor.downjetSlopeBoost * 0.72 * downSlopeStrength * dt;
            p.vel.x += (p.vel.x / horizSpd) * boost;
            p.vel.z += (p.vel.z / horizSpd) * boost;
          }
        }
      }

      // 3. Athletic speed-scaled ski carving (never sluggish at 250 km/h, never molasses at 0 km/h!)
      const hSpd = len2(p.vel.x, p.vel.z);
      if (wishLen > 0.01) {
        if (hSpd < 22) {
          // Crisp low-speed ski skate push so you immediately glide out of spawn!
          p.vel.x += wishX * 38.0 * dt;
          p.vel.z += wishZ * 38.0 * dt;
        } else {
          // Speed-scaled lateral carving steers smoothly around wide bowls without killing momentum
          const vxHat = p.vel.x / hSpd;
          const vzHat = p.vel.z / hSpd;
          const fwdDot = wishX * vxHat + wishZ * vzHat;
          const latX = wishX - vxHat * fwdDot;
          const latZ = wishZ - vzHat * fwdDot;
          const dynamicCarve = armor.skiCarveAccel + hSpd * 0.44;
          p.vel.x += latX * dynamicCarve * dt;
          p.vel.z += latZ * dynamicCarve * dt;
          if (fwdDot > 0 && hSpd < 34) {
            p.vel.x += vxHat * fwdDot * 16.0 * dt;
            p.vel.z += vzHat * fwdDot * 16.0 * dt;
          }
        }
      }

      // 4. Redirect velocity along terrain tangent with 100% kinetic energy preservation!
      const vDotN = dot3(p.vel.x, p.vel.y, p.vel.z, n.x, n.y, n.z);
      if (vDotN < 0) {
        const speedBefore = len3(p.vel.x, p.vel.y, p.vel.z);
        p.vel.x -= vDotN * n.x;
        p.vel.y -= vDotN * n.y;
        p.vel.z -= vDotN * n.z;
        const speedAfter = len3(p.vel.x, p.vel.y, p.vel.z);
        if (speedAfter > 1e-4 && speedBefore > speedAfter) {
          const scale = speedBefore / speedAfter;
          p.vel.x *= scale;
          p.vel.y *= scale;
          p.vel.z *= scale;
        }
      }
    } else {
      // === HIGH-TRACTION FOOT MOVEMENT ===
      const targetVx = wishX * armor.runSpeed;
      const targetVz = wishZ * armor.runSpeed;
      const blend = Math.min(1, 11.0 * dt);
      p.vel.x += (targetVx - p.vel.x) * blend;
      p.vel.z += (targetVz - p.vel.z) * blend;
      p.vel.y -= GRAVITY * dt;
    }
  } else {
    // === AIRBORNE / VECTORED JETPACKING / DOWNJETTING ===
    p.vel.y -= GRAVITY * dt;
    const hSpd = len2(p.vel.x, p.vel.z);

    if (wantsJet) {
      // Vectored Tribes Jetpack: crisp upward lift + strong directional thruster steering!
      // Tilting your movement stick/WASD vectors part of jet thrust in your desired direction
      // and carves your aerial trajectory smoothly even at 200+ km/h!
      p.vel.y += armor.jetAccelUp * 0.92 * dt;
      if (wishLen > 0.01) {
        if (hSpd > 8) {
          const vxHat = p.vel.x / hSpd;
          const vzHat = p.vel.z / hSpd;
          const fwdDot = wishX * vxHat + wishZ * vzHat;
          const latX = wishX - vxHat * fwdDot;
          const latZ = wishZ - vzHat * fwdDot;

          // 1. Speed-scaled lateral vectored banking so high-speed aerial turns feel effortless!
          const latThrust = armor.jetAccelHoriz * 1.7 + Math.min(hSpd, 85) * 0.52;
          p.vel.x += latX * latThrust * dt;
          p.vel.z += latZ * latThrust * dt;

          // 2. Along-velocity vectored thrust: strong takeoff & crisp air-braking without runaway overshoot
          const alongAccel =
            fwdDot >= 0
              ? armor.jetAccelHoriz * (hSpd < 36 ? 1.55 : 0.9)
              : armor.jetAccelHoriz * 1.85;
          p.vel.x += vxHat * fwdDot * alongAccel * dt;
          p.vel.z += vzHat * fwdDot * alongAccel * dt;
        } else {
          // Low-speed takeoff / hover: full directional jetpack thrust!
          const directThrust = armor.jetAccelHoriz * 1.75;
          p.vel.x += wishX * directThrust * dt;
          p.vel.z += wishZ * directThrust * dt;
        }
      } else {
        p.vel.x += basis.fwdX * armor.jetAccelHoriz * 0.42 * dt;
        p.vel.z += basis.fwdZ * armor.jetAccelHoriz * 0.42 * dt;
      }
    } else if (wantsDownjet) {
      // Legions-style vectored downward dive thruster: slams down AND actively steers toward
      // your desired downslope / bowl entry!
      p.vel.y -= armor.downjetAccelDown * 1.18 * dt;
      if (wishLen > 0.01) {
        if (hSpd > 8) {
          const vxHat = p.vel.x / hSpd;
          const vzHat = p.vel.z / hSpd;
          const fwdDot = wishX * vxHat + wishZ * vzHat;
          const latX = wishX - vxHat * fwdDot;
          const latZ = wishZ - vzHat * fwdDot;

          const latDive = armor.jetAccelHoriz * 1.45 + Math.min(hSpd, 85) * 0.44;
          p.vel.x += latX * latDive * dt;
          p.vel.z += latZ * latDive * dt;

          const alongDive =
            fwdDot >= 0
              ? armor.jetAccelHoriz * (hSpd < 50 ? 1.35 : 0.88)
              : armor.jetAccelHoriz * 1.45;
          p.vel.x += vxHat * fwdDot * alongDive * dt;
          p.vel.z += vzHat * fwdDot * alongDive * dt;
        } else {
          const directDive = armor.jetAccelHoriz * 1.45;
          p.vel.x += wishX * directDive * dt;
          p.vel.z += wishZ * directDive * dt;
        }
      }
    } else if (wishLen > 0.01) {
      // Responsive passive air-strafe control so landing on downslopes feels pinpoint accurate
      if (hSpd > 10) {
        const vxHat = p.vel.x / hSpd;
        const vzHat = p.vel.z / hSpd;
        const fwdDot = wishX * vxHat + wishZ * vzHat;
        const latX = wishX - vxHat * fwdDot;
        const latZ = wishZ - vzHat * fwdDot;
        const latGlide = armor.airControlAccel * 1.65 + Math.min(hSpd, 75) * 0.22;
        p.vel.x += latX * latGlide * dt;
        p.vel.z += latZ * latGlide * dt;
        p.vel.x += vxHat * fwdDot * armor.airControlAccel * 1.45 * dt;
        p.vel.z += vzHat * fwdDot * armor.airControlAccel * 1.45 * dt;
      } else {
        p.vel.x += wishX * armor.airControlAccel * 1.65 * dt;
        p.vel.z += wishZ * armor.airControlAccel * 1.65 * dt;
      }
    }
  }

  // Smooth aerodynamic drag above class soft speed ceiling
  const totalSpeed = len3(p.vel.x, p.vel.y, p.vel.z);
  if (totalSpeed > armor.skiMaxSoftSpeed) {
    const excess = totalSpeed - armor.skiMaxSoftSpeed;
    const dragFactor = Math.exp(-0.045 * excess * dt);
    p.vel.x *= dragFactor;
    p.vel.y *= dragFactor;
    p.vel.z *= dragFactor;
  } else if (totalSpeed > 5) {
    const micro = 1 - 0.005 * dt;
    p.vel.x *= micro;
    p.vel.z *= micro;
  }

  // Integrate position
  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;

  // Keep cleanly within world boundary
  const bound = map.halfExtent - 10;
  if (p.pos.x < -bound) {
    p.pos.x = -bound;
    if (p.vel.x < 0) p.vel.x = -p.vel.x * 0.5;
  } else if (p.pos.x > bound) {
    p.pos.x = bound;
    if (p.vel.x > 0) p.vel.x = -p.vel.x * 0.5;
  }
  if (p.pos.z < -bound) {
    p.pos.z = -bound;
    if (p.vel.z < 0) p.vel.z = -p.vel.z * 0.5;
  } else if (p.pos.z > bound) {
    p.pos.z = bound;
    if (p.vel.z > 0) p.vel.z = -p.vel.z * 0.5;
  }

  // Terrain contact resolution
  const newTerrainY = map.heightAt(p.pos.x, p.pos.z);
  const newNormal = map.normalAt(p.pos.x, p.pos.z);
  let touchedGround = false;

  if (p.pos.y <= newTerrainY) {
    p.pos.y = newTerrainY;
    p.lastTerrainNormal = newNormal;
    touchedGround = true;

    const vDotN = dot3(p.vel.x, p.vel.y, p.vel.z, newNormal.x, newNormal.y, newNormal.z);
    if (vDotN < 0) {
      if (input.ski) {
        const speedBefore = len3(p.vel.x, p.vel.y, p.vel.z);
        p.vel.x -= vDotN * newNormal.x;
        p.vel.y -= vDotN * newNormal.y;
        p.vel.z -= vDotN * newNormal.z;
        const speedAfter = len3(p.vel.x, p.vel.y, p.vel.z);
        if (speedAfter > 0.5 && speedBefore > speedAfter) {
          if (wasGrounded) {
            const scale = speedBefore / speedAfter;
            p.vel.x *= scale;
            p.vel.y *= scale;
            p.vel.z *= scale;
          } else {
            const slopeTan = Math.sqrt(Math.max(0, 1 - newNormal.y * newNormal.y));
            const conversion = clamp(
              0.86 + slopeTan * 0.45 + (wantsDownjet ? 0.14 : 0),
              0.86,
              0.995,
            );
            const targetSpd = speedAfter + (speedBefore - speedAfter) * conversion;
            const scale = targetSpd / speedAfter;
            p.vel.x *= scale;
            p.vel.y *= scale;
            p.vel.z *= scale;
          }
        }
      } else {
        p.vel.x -= vDotN * newNormal.x;
        p.vel.y -= vDotN * newNormal.y;
        p.vel.z -= vDotN * newNormal.z;
      }
    }
  }

  // Structure collisions
  const boxRes = resolveStructureCollisions(
    p.pos,
    p.vel,
    armor.radius,
    armor.height,
    map.structures,
    input.ski,
  );
  if (boxRes.hitFloor) {
    touchedGround = true;
    p.lastTerrainNormal = boxRes.floorNormal;
  }

  p.grounded = touchedGround && !wantsJet;

  const kmh = len3(p.vel.x, p.vel.y, p.vel.z) * MS_TO_KMH;
  if (kmh > p.topSpeedKmh) p.topSpeedKmh = kmh;
}
