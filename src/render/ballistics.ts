import * as THREE from 'three';
import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, dist3, forwardFromYawPitch, GRAVITY, len3, type Vec3 } from '../sim/detMath';
import { segmentHitsWorld } from '../sim/terrain';
import type { MapDefinition, PlayerState } from '../sim/types';
import type { GameWorld } from '../sim/world';

export interface BallisticPreviewResult {
  points: Vec3[];
  hit: boolean;
  impactPos: Vec3;
  impactNormal: Vec3;
  impactDist: number;
  flightSec: number;
  splashRadius: number;
  colorHex: number;
  enemyInSplash: boolean;
  directEnemyHit: boolean;
  hasGravityArc: boolean;
  inheritanceDeflectDeg: number;
  /** World-space point along true inherited shot vector at ~42m (or impact if closer) for HUD crosshair pip. */
  flightRefPos: Vec3;
}

const MAX_STEPS = 72;
const STEP_DT = 0.032;

/**
 * Exact real-time ballistic forward simulation matching `spawnWeaponProjectile` in `src/sim/combat.ts`
 * (muzzle offset, weapon speed, Tribes velocity inheritance, gravity arc, and terrain/structure hit).
 */
export function computeBallisticPreview(
  world: GameWorld,
  p: PlayerState,
): BallisticPreviewResult | null {
  if (!p.alive || p.vehicleId != null) return null;
  const weaponId = p.weapons[p.activeSlot];
  const spec = WEAPONS[weaponId];
  const armor = ARMOR_CLASSES[p.armorClass];

  const dir = forwardFromYawPitch(p.yaw, p.pitch);
  const muzzle: Vec3 = {
    x: p.pos.x + dir.x * 1.15,
    y: p.pos.y + armor.eyeHeight - 0.14 + dir.y * 1.15,
    z: p.pos.z + dir.z * 1.15,
  };
  const inh = spec.inheritance;
  const vx = dir.x * spec.projectileSpeed + p.vel.x * inh;
  let vy = dir.y * spec.projectileSpeed + p.vel.y * inh;
  const vz = dir.z * spec.projectileSpeed + p.vel.z * inh;

  // Compute angular deflection caused by Tribes velocity inheritance (so we know how curved the shot is!)
  const initSpd = Math.max(1, len3(vx, vy, vz));
  const dotAim = clamp((vx * dir.x + vy * dir.y + vz * dir.z) / initSpd, -1, 1);
  const inheritanceDeflectDeg = (Math.acos(dotAim) * 180) / Math.PI;

  const points: Vec3[] = [{ ...muzzle }];
  let x = muzzle.x;
  let y = muzzle.y;
  let z = muzzle.z;
  let hit = false;
  let directEnemyHit = false;
  let impactPos: Vec3 = { ...muzzle };
  let impactNormal: Vec3 = { x: 0, y: 1, z: 0 };
  let flightSec = 0;

  const maxT = Math.min(spec.maxLifetimeSec, 2.3);
  const steps = Math.min(MAX_STEPS, Math.ceil(maxT / STEP_DT));
  const gravY = GRAVITY * spec.gravityScale;
  const isFfa = world.config.mode === 'rabbit';

  let flightRefPos: Vec3 | null = null;

  for (let i = 0; i < steps; i++) {
    const prev: Vec3 = { x, y, z };
    vy -= gravY * STEP_DT;
    x += vx * STEP_DT;
    y += vy * STEP_DT;
    z += vz * STEP_DT;
    flightSec += STEP_DT;
    const next: Vec3 = { x, y, z };

    if (!flightRefPos && dist3(muzzle, next) >= 42) {
      flightRefPos = { ...next };
    }

    // Check direct enemy/drone intersection along this segment
    for (let j = 0; j < world.players.length; j++) {
      const target = world.players[j];
      if (!target.alive || target.id === p.id) continue;
      if (!isFfa && target.team === p.team) continue;
      const tc: Vec3 = { x: target.pos.x, y: target.pos.y + 1.15, z: target.pos.z };
      if (dist3(next, tc) <= 1.75) {
        hit = true;
        directEnemyHit = true;
        impactPos = tc;
        impactNormal = { x: -dir.x, y: -dir.y, z: -dir.z };
        points.push(impactPos);
        break;
      }
    }
    if (hit) break;

    for (let j = 0; j < world.drones.length; j++) {
      const dr = world.drones[j];
      if (dr.hp <= 0) continue;
      if (dist3(next, dr.pos) <= dr.radius + 0.75) {
        hit = true;
        directEnemyHit = true;
        impactPos = { ...dr.pos };
        impactNormal = { x: -dir.x, y: -dir.y, z: -dir.z };
        points.push(impactPos);
        break;
      }
    }
    if (hit) break;

    // Check terrain & static architectural structures (exact same check as combat.ts)
    const worldHit = segmentHitsWorld(prev, next, world.map);
    if (worldHit.hit) {
      hit = true;
      impactPos = worldHit.pos;
      impactNormal = worldHit.normal;
      points.push(impactPos);
      break;
    }

    points.push(next);
    impactPos = next;
  }

  if (!flightRefPos) {
    flightRefPos = impactPos;
  }

  // Check if any enemy / drone / enemy base structure sits inside splash blast radius at impact!
  let enemyInSplash = directEnemyHit;
  if (!enemyInSplash && hit && spec.splashRadius > 0.5) {
    const rCheck = spec.splashRadius * 1.04;
    for (let j = 0; j < world.players.length; j++) {
      const target = world.players[j];
      if (!target.alive || target.id === p.id) continue;
      if (!isFfa && target.team === p.team) continue;
      const tc: Vec3 = { x: target.pos.x, y: target.pos.y + 1.1, z: target.pos.z };
      if (dist3(impactPos, tc) <= rCheck) {
        enemyInSplash = true;
        break;
      }
    }
    if (!enemyInSplash) {
      for (let j = 0; j < world.drones.length; j++) {
        const dr = world.drones[j];
        if (dr.hp > 0 && dist3(impactPos, dr.pos) <= rCheck + dr.radius) {
          enemyInSplash = true;
          break;
        }
      }
    }
  }

  return {
    points,
    hit,
    impactPos,
    impactNormal,
    impactDist: dist3(muzzle, impactPos),
    flightSec,
    splashRadius: spec.splashRadius,
    colorHex: spec.colorHex,
    enemyInSplash,
    directEnemyHit,
    hasGravityArc: spec.gravityScale > 0.05,
    inheritanceDeflectDeg,
    flightRefPos,
  };
}

/**
 * 3-Iteration Exact Ballistic Intercept Solver for Tribes Midair Blue Plates!
 * Solves where to aim so a projectile with speed `projSpeed`, shooter velocity `inheritance`,
 * and gravity `gravityScale` intercepts a moving (and potentially falling!) target.
 */
export function solveBallisticLead(params: {
  shooterPos: Vec3;
  shooterVel: Vec3;
  targetPos: Vec3;
  targetVel: Vec3;
  targetGrounded: boolean;
  projSpeed: number;
  inheritance: number;
  gravityScale: number;
  map: MapDefinition;
}): { x: number; y: number; z: number; flightSec: number } {
  const {
    shooterPos,
    shooterVel,
    targetPos,
    targetVel,
    targetGrounded,
    projSpeed,
    inheritance,
    gravityScale,
    map,
  } = params;
  const speed = Math.max(30, projSpeed);
  let t = clamp(dist3(shooterPos, targetPos) / speed, 0.03, 2.0);
  let aimX = targetPos.x;
  let aimY = targetPos.y;
  let aimZ = targetPos.z;

  for (let iter = 0; iter < 3; iter++) {
    // Predict target future position (including gentle ballistic drop if airborne, clamped above terrain)
    const predX = targetPos.x + targetVel.x * t;
    const predZ = targetPos.z + targetVel.z * t;
    const dropFactor = targetGrounded ? 0 : 0.35; // Partial gravity prediction (airborne targets often tap jets)
    let predY = targetPos.y + targetVel.y * t - 0.5 * GRAVITY * dropFactor * t * t;
    const minGround = map.heightAt(predX, predZ) + 1.05;
    if (predY < minGround) predY = minGround;

    // Compensate for shooter's velocity inheritance AND weapon gravity drop!
    aimX = predX - shooterVel.x * inheritance * t;
    aimY = predY - shooterVel.y * inheritance * t + 0.5 * GRAVITY * gravityScale * t * t;
    aimZ = predZ - shooterVel.z * inheritance * t;

    const dx = aimX - shooterPos.x;
    const dy = aimY - shooterPos.y;
    const dz = aimZ - shooterPos.z;
    t = clamp(len3(dx, dy, dz) / speed, 0.03, 2.0);
  }

  return { x: aimX, y: aimY, z: aimZ, flightSec: t };
}

/**
 * Diegetic 3D Holographic Ballistic Preview Rig:
 * - Crisp fading luminous 3D trajectory line (for arcing weapons & high-inheritance slides)
 * - Surface-normal-aligned Impact Reticle + Blast-Radius Ring on terrain/structures
 * - Pulses hot gold when an enemy sits inside your predicted splash radius!
 */
export class BallisticPreviewVisual {
  readonly group = new THREE.Group();
  private readonly arcLine: THREE.Line;
  private readonly arcPosAttr: THREE.BufferAttribute;
  private readonly arcColAttr: THREE.BufferAttribute;
  private readonly arcMat: THREE.LineBasicMaterial;

  private readonly impactGroup = new THREE.Group();
  private readonly innerRing: THREE.Mesh;
  private readonly innerMat: THREE.MeshBasicMaterial;
  private readonly outerRing: THREE.Mesh;
  private readonly outerMat: THREE.MeshBasicMaterial;
  private readonly crossTicks: THREE.LineSegments;
  private readonly tickMat: THREE.LineBasicMaterial;
  private readonly upAxis = new THREE.Vector3(0, 0, 1);
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpCol = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.group.frustumCulled = false;

    const maxVerts = MAX_STEPS + 2;
    const positions = new Float32Array(maxVerts * 3);
    const colors = new Float32Array(maxVerts * 3);
    const arcGeo = new THREE.BufferGeometry();
    this.arcPosAttr = new THREE.BufferAttribute(positions, 3);
    this.arcColAttr = new THREE.BufferAttribute(colors, 3);
    this.arcPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.arcColAttr.setUsage(THREE.DynamicDrawUsage);
    arcGeo.setAttribute('position', this.arcPosAttr);
    arcGeo.setAttribute('color', this.arcColAttr);

    this.arcMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.arcLine = new THREE.Line(arcGeo, this.arcMat);
    this.arcLine.frustumCulled = false;
    this.group.add(this.arcLine);

    // Surface-aligned impact bullseye + outer splash blast-radius ring
    this.innerMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.innerRing = new THREE.Mesh(new THREE.RingGeometry(0.65, 1.05, 28), this.innerMat);

    this.outerMat = new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.outerRing = new THREE.Mesh(new THREE.RingGeometry(0.96, 1.0, 48), this.outerMat);

    // 4 crisp cardinal cross ticks inside the impact marker
    const tickPts = new Float32Array([
      -1.8, 0, 0, -1.15, 0, 0, 1.15, 0, 0, 1.8, 0, 0, 0, -1.8, 0, 0, -1.15, 0, 0, 1.15, 0, 0, 1.8,
      0,
    ]);
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.BufferAttribute(tickPts, 3));
    this.tickMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.crossTicks = new THREE.LineSegments(tickGeo, this.tickMat);

    this.impactGroup.add(this.innerRing, this.outerRing, this.crossTicks);
    this.group.add(this.impactGroup);
    scene.add(this.group);
  }

  update(preview: BallisticPreviewResult | null, elapsedSec: number): void {
    if (!preview || preview.points.length < 2) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    const colHex = preview.enemyInSplash ? 0xffcf33 : preview.colorHex;
    this.tmpCol.setHex(colHex);

    // Show full luminous arc for arcing weapons (Bolt / Mortar) OR noticeable Tribes velocity inheritance (> 1.4°)
    const showArc =
      preview.hasGravityArc || preview.inheritanceDeflectDeg >= 1.4 || preview.enemyInSplash;
    this.arcLine.visible = showArc;

    if (showArc) {
      // Skip first ~4m near face so the trajectory line starts cleanly ahead of the weapon!
      const pts = preview.points;
      const startIdx = Math.min(pts.length - 2, 1);
      const count = pts.length - startIdx;
      const posArr = this.arcPosAttr.array as Float32Array;
      const colArr = this.arcColAttr.array as Float32Array;

      const intensity = preview.hasGravityArc
        ? 0.92
        : preview.enemyInSplash
          ? 0.85
          : clamp((preview.inheritanceDeflectDeg - 1.2) / 7.0, 0.28, 0.78);

      for (let i = 0; i < count; i++) {
        const pt = pts[startIdx + i];
        const t = i / Math.max(1, count - 1);
        posArr[i * 3] = pt.x;
        posArr[i * 3 + 1] = pt.y;
        posArr[i * 3 + 2] = pt.z;

        // Dashed pulse flowing forward along the trajectory so direction & speed read intuitively!
        const dash = Math.sin(t * 26 - elapsedSec * 14) > -0.25 ? 1.0 : 0.25;
        const fade = Math.sin(t * Math.PI * 0.85 + 0.15) * intensity * dash;
        colArr[i * 3] = this.tmpCol.r * fade;
        colArr[i * 3 + 1] = this.tmpCol.g * fade;
        colArr[i * 3 + 2] = this.tmpCol.b * fade;
      }
      this.arcLine.geometry.setDrawRange(0, count);
      this.arcPosAttr.needsUpdate = true;
      this.arcColAttr.needsUpdate = true;
      this.arcMat.opacity = preview.hasGravityArc ? 0.86 : 0.74;
    }

    // Impact landing reticle + blast-radius halo flush on terrain/structure
    if (preview.hit && preview.impactDist > 4 && preview.impactDist < 260) {
      this.impactGroup.visible = true;
      const n = preview.impactNormal;
      this.impactGroup.position.set(
        preview.impactPos.x + n.x * 0.22,
        preview.impactPos.y + n.y * 0.22,
        preview.impactPos.z + n.z * 0.22,
      );
      this.tmpNormal.set(n.x, n.y, n.z).normalize();
      this.impactGroup.quaternion.setFromUnitVectors(this.upAxis, this.tmpNormal);

      const pulse = preview.enemyInSplash ? 1.0 + Math.sin(elapsedSec * 18) * 0.14 : 1.0;
      const distScale = clamp(0.65 + preview.impactDist * 0.008, 0.7, 2.2);
      this.innerRing.scale.setScalar(distScale * pulse);
      this.crossTicks.scale.setScalar(distScale * pulse);
      this.innerMat.color.setHex(colHex);
      this.innerMat.opacity = preview.enemyInSplash ? 0.96 : 0.76;
      this.tickMat.color.setHex(preview.enemyInSplash ? 0xfff4b0 : 0xffffff);

      const showSplash = preview.splashRadius > 2.5 && !preview.directEnemyHit;
      this.outerRing.visible = showSplash;
      if (showSplash) {
        this.outerRing.scale.setScalar(preview.splashRadius * (preview.enemyInSplash ? 1.02 : 1.0));
        this.outerMat.color.setHex(colHex);
        this.outerMat.opacity = preview.enemyInSplash ? 0.65 : 0.24;
      }
    } else {
      this.impactGroup.visible = false;
    }
  }
}
