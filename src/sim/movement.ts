import { ARMOR_CLASSES, getEffectiveEnergyRegen, getEffectiveMaxEnergy } from '../content/loadouts';
import { clamp, dot3, GRAVITY, horizontalBasis, len2, len3, MS_TO_KMH } from './detMath';
import { resolveStructureCollisions } from './terrain';
import type { MapDefinition, PlayerInput, PlayerState, SimEvent } from './types';

/**
 * Pure deterministic 120 Hz FPS-Z Movement Integrator:
 * - Frictionless Skiing with continuous terrain-tangent projection (zero bowl-seam snags!)
 * - Responsive Jetpack upward + directional thrust
 * - Legions: Overdrive-inspired Downjet Pack (slam into slopes/bowls for massive speed!)
 * - Pathfinder Thrust Pack (instant directional speed burst)
 * - Soft high-speed aero cap keeping 250-360 km/h controllable and thrilling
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

  // Pack activation (Thrust dash or Shield toggle)
  if (input.packActivate) {
    if (p.pack === 'thrust' && p.thrustCooldown <= 0 && p.energy >= 35) {
      const dirX = wishLen > 0.1 ? wishX : basis.fwdX;
      const dirZ = wishLen > 0.1 ? wishZ : basis.fwdZ;
      const curSpd = len2(p.vel.x, p.vel.z);
      const burst = curSpd < 45 ? 32.0 : 20.0;
      p.vel.x += dirX * burst;
      p.vel.z += dirZ * burst;
      p.vel.y = Math.max(p.vel.y + 5.5, 6.5);
      p.energy = Math.max(0, p.energy - 38);
      p.energyRegenTimer = armor.energyRegenDelay + 0.15;
      p.thrustCooldown = 4.2;
      p.grounded = false;
      events?.push({
        type: 'thrust_dash',
        timeSec,
        actorId: p.id,
        pos: { ...p.pos },
      });
    }
  }
  if (p.pack === 'shield') {
    if (p.shieldActive && p.energy <= 2) {
      p.shieldActive = false;
    } else if (p.shieldActive) {
      p.energy = Math.max(0, p.energy - 6.5 * dt);
      p.energyRegenTimer = 0.25;
    }
  } else {
    p.shieldActive = false;
  }

  const wantsJet = input.jet && p.energy > 0.5;
  const canDownjet = p.pack === 'downjet';
  const wantsDownjet = canDownjet && input.downjet && !wantsJet && p.energy > 0.5;

  p.jetting = wantsJet;
  p.downjetting = wantsDownjet;
  p.skiing = input.ski;

  // Energy burn vs regeneration
  if (wantsJet) {
    p.energy = Math.max(0, p.energy - armor.jetEnergyPerSec * dt);
    p.energyRegenTimer = armor.energyRegenDelay;
  } else if (wantsDownjet) {
    p.energy = Math.max(0, p.energy - armor.downjetEnergyPerSec * dt);
    p.energyRegenTimer = armor.energyRegenDelay * 0.85;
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
    distAboveTerrain <= 0.25 &&
    dot3(p.vel.x, p.vel.y, p.vel.z, terrainN.x, terrainN.y, terrainN.z) <= 3.5;

  if (onTerrain && !wantsJet) {
    p.grounded = true;
    p.lastTerrainNormal = terrainN;
  } else if (wantsJet && p.vel.y > 0.5) {
    p.grounded = false;
  }

  const wasGrounded = p.grounded;

  // Apply Jump impulse if grounded & tapping jump
  if (input.jump && p.grounded) {
    p.vel.y += armor.jumpImpulse;
    p.grounded = false;
  }

  if (p.grounded && !wantsJet) {
    const n = p.lastTerrainNormal;
    if (input.ski) {
      // === FRICTIONLESS TRIBES SKIING ===
      // Project gravity onto slope tangent -> downhill acceleration!
      const gDotN = -GRAVITY * n.y;
      const gx = -gDotN * n.x;
      const gy = -GRAVITY - gDotN * n.y;
      const gz = -gDotN * n.z;
      p.vel.x += gx * dt;
      p.vel.y += gy * dt;
      p.vel.z += gz * dt;

      // Downjet while skiing on a downslope: extra normal force -> amplified downhill acceleration!
      if (wantsDownjet) {
        const downSlopeStrength = Math.sqrt(Math.max(0, 1 - n.y * n.y));
        const extraDown = armor.downjetAccelDown + armor.downjetSlopeBoost;
        const dDotN = -extraDown * n.y;
        p.vel.x += -dDotN * n.x * dt;
        p.vel.y += (-extraDown - dDotN * n.y) * dt;
        p.vel.z += -dDotN * n.z * dt;

        // Also provide slight forward slope-hugging propulsion when carving a bowl
        if (downSlopeStrength > 0.04) {
          const horizSpd = len2(p.vel.x, p.vel.z);
          if (horizSpd > 2.0) {
            const boost = armor.downjetSlopeBoost * 0.45 * downSlopeStrength * dt;
            p.vel.x += (p.vel.x / horizSpd) * boost;
            p.vel.z += (p.vel.z / horizSpd) * boost;
          }
        }
      }

      // Smooth ski carving & gentle forward nudge when slow
      const hSpd = len2(p.vel.x, p.vel.z);
      if (wishLen > 0.01) {
        if (hSpd < 16) {
          p.vel.x += wishX * armor.skiCarveAccel * 1.15 * dt;
          p.vel.z += wishZ * armor.skiCarveAccel * 1.15 * dt;
        } else {
          // Carving force steers smoothly without killing downhill momentum
          const vxHat = p.vel.x / hSpd;
          const vzHat = p.vel.z / hSpd;
          const fwdDot = wishX * vxHat + wishZ * vzHat;
          const latX = wishX - vxHat * fwdDot;
          const latZ = wishZ - vzHat * fwdDot;
          p.vel.x += latX * armor.skiCarveAccel * dt;
          p.vel.z += latZ * armor.skiCarveAccel * dt;
          // Tiny forward push if holding W uphill/flat
          if (fwdDot > 0 && hSpd < 28) {
            p.vel.x += vxHat * fwdDot * 10.0 * dt;
            p.vel.z += vzHat * fwdDot * 10.0 * dt;
          }
        }
      }

      // Redirect velocity cleanly along terrain tangent — pure centripetal normal force does ZERO work!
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
      const blend = Math.min(1, 9.5 * dt);
      p.vel.x += (targetVx - p.vel.x) * blend;
      p.vel.z += (targetVz - p.vel.z) * blend;
      p.vel.y -= GRAVITY * dt;
    }
  } else {
    // === AIRBORNE / JETPACKING / DOWNJETTING ===
    p.vel.y -= GRAVITY * dt;

    if (wantsJet) {
      // Classic Tribes jetpack lift + responsive directional thrust
      p.vel.y += armor.jetAccelUp * dt;
      if (wishLen > 0.01) {
        p.vel.x += wishX * armor.jetAccelHoriz * dt;
        p.vel.z += wishZ * armor.jetAccelHoriz * dt;
      } else {
        // Gentle forward pitch-assisted lift when jetting without WASD
        p.vel.x += basis.fwdX * armor.jetAccelHoriz * 0.28 * dt;
        p.vel.z += basis.fwdZ * armor.jetAccelHoriz * 0.28 * dt;
      }
    } else if (wantsDownjet) {
      // Legions-style active downward thruster: dive sharply into the next bowl!
      p.vel.y -= armor.downjetAccelDown * dt;
      if (wishLen > 0.01) {
        p.vel.x += wishX * armor.airControlAccel * 1.15 * dt;
        p.vel.z += wishZ * armor.airControlAccel * 1.15 * dt;
      }
    } else if (wishLen > 0.01) {
      // Crisp Tribes air-strafe control
      p.vel.x += wishX * armor.airControlAccel * dt;
      p.vel.z += wishZ * armor.airControlAccel * dt;
    }
  }

  // Smooth aerodynamic drag above class soft speed ceiling (zero harsh wall-clamping!)
  const totalSpeed = len3(p.vel.x, p.vel.y, p.vel.z);
  if (totalSpeed > armor.skiMaxSoftSpeed) {
    const excess = totalSpeed - armor.skiMaxSoftSpeed;
    const dragFactor = Math.exp(-0.045 * excess * dt);
    p.vel.x *= dragFactor;
    p.vel.y *= dragFactor;
    p.vel.z *= dragFactor;
  } else if (totalSpeed > 5) {
    // Tiny air drag
    const micro = 1 - 0.008 * dt;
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
            // Smooth continuous concave bowl carving preserves 100% tangential speed!
            const scale = speedBefore / speedAfter;
            p.vel.x *= scale;
            p.vel.y *= scale;
            p.vel.z *= scale;
          } else {
            // Airborne touchdown converts downward plunge cleanly into downhill ski speed!
            const slopeTan = Math.sqrt(Math.max(0, 1 - newNormal.y * newNormal.y));
            const conversion = clamp(
              0.84 + slopeTan * 0.45 + (wantsDownjet ? 0.14 : 0),
              0.84,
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

  // Structure collisions (towers, flag stands, central spires)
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
