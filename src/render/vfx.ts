import * as THREE from 'three';
import type { PlayerState, ProjectileState, SimEvent } from '../sim/types';

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  size: number;
  r: number;
  g: number;
  b: number;
}

interface ExplosionBurst {
  core: THREE.Mesh;
  ring: THREE.Mesh;
  light: THREE.PointLight;
  age: number;
  maxAge: number;
  maxRadius: number;
}

const MAX_PARTICLES = 700;
const SNOW_STREAK_COUNT = 220;

/**
 * High-FPS Instanced Particle & Trail VFX Engine:
 * - Vivid glowing plasma trails behind every Spinfusor disc, Bolt, Mortar, Nitron, and Chaingun tracer
 * - Snow spray & glowing hover-ski trails behind every skiing player & bot
 * - Camera-relative alpine wind snow-streaks giving intense visceral speed rush at 150-350 km/h!
 * - Multi-layer explosions with bright bloom core, expanding shockwave ring, spark shower & dynamic light
 */
export class VfxEngine {
  private readonly scene: THREE.Scene;
  private particles: Particle[] = [];
  private particleMesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  private explosions: ExplosionBurst[] = [];

  // Camera-relative wind snow streaks
  private snowPositions: Float32Array;
  private snowPoints: THREE.Points;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Instanced glowing particle pool (single draw call for all trails, sparks, ski spray!)
    const geo = new THREE.OctahedronGeometry(0.5, 0);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.particleMesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    scene.add(this.particleMesh);

    // Camera-relative soft circular alpine snowflakes (feathered radial sprite -> ZERO blocky squares!)
    this.snowPositions = new Float32Array(SNOW_STREAK_COUNT * 3);
    for (let i = 0; i < SNOW_STREAK_COUNT; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 90;
      this.snowPositions[i * 3 + 1] = (Math.random() - 0.5) * 45;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 90;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));

    const flakeCanvas = document.createElement('canvas');
    flakeCanvas.width = 32;
    flakeCanvas.height = 32;
    const fCtx = flakeCanvas.getContext('2d');
    if (fCtx) {
      const grad = fCtx.createRadialGradient(16, 16, 1, 16, 16, 15);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.45, 'rgba(225,246,255,0.75)');
      grad.addColorStop(1, 'rgba(200,235,255,0)');
      fCtx.fillStyle = grad;
      fCtx.fillRect(0, 0, 32, 32);
    }
    const flakeTex = new THREE.CanvasTexture(flakeCanvas);

    const snowMat = new THREE.PointsMaterial({
      color: 0xf0faff,
      map: flakeTex,
      size: 0.44,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.snowPoints = new THREE.Points(snowGeo, snowMat);
    this.snowPoints.frustumCulled = false;
    scene.add(this.snowPoints);
  }

  private spawnParticle(p: Particle): void {
    if (this.particles.length >= MAX_PARTICLES) {
      this.particles.shift();
    }
    this.particles.push(p);
  }

  ingestEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'explosion' && ev.pos) {
        const colHex = ev.colorHex ?? 0x4df0ff;
        const col = new THREE.Color(colHex);
        const radius = ev.radius ?? 10;

        const core = new THREE.Mesh(
          new THREE.IcosahedronGeometry(1, 1),
          new THREE.MeshBasicMaterial({
            color: colHex,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        core.position.set(ev.pos.x, ev.pos.y, ev.pos.z);

        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.72, 1.0, 24),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        ring.position.set(ev.pos.x, ev.pos.y, ev.pos.z);
        ring.rotation.x = -Math.PI / 2;

        const light = new THREE.PointLight(colHex, 4.5, radius * 3.5);
        light.position.set(ev.pos.x, ev.pos.y + 1.5, ev.pos.z);

        this.scene.add(core, ring, light);
        this.explosions.push({ core, ring, light, age: 0, maxAge: 0.42, maxRadius: radius });

        // Burst of 18 luminous sparks!
        for (let i = 0; i < 18; i++) {
          const theta = Math.random() * Math.PI * 2;
          const up = 0.25 + Math.random() * 0.9;
          const spd = 12 + Math.random() * 28;
          this.spawnParticle({
            x: ev.pos.x,
            y: ev.pos.y + 0.4,
            z: ev.pos.z,
            vx: Math.cos(theta) * spd,
            vy: up * spd,
            vz: Math.sin(theta) * spd,
            age: 0,
            maxAge: 0.32 + Math.random() * 0.32,
            size: 0.55 + Math.random() * 0.65,
            r: Math.min(1, col.r + 0.35),
            g: Math.min(1, col.g + 0.35),
            b: Math.min(1, col.b + 0.35),
          });
        }
      }
    }
  }

  emitTrails(projectiles: readonly ProjectileState[], players: readonly PlayerState[]): void {
    // 1. Vivid dense plasma comet trails interpolated along velocity behind EVERY projectile!
    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      const col = new THREE.Color(pr.colorHex);
      const subSteps = pr.discShape ? 3 : pr.weaponId === 'fusion_mortar' ? 2 : 1;
      for (let s = 0; s < subSteps; s++) {
        const back = s * 0.008;
        this.spawnParticle({
          x: pr.pos.x - pr.vel.x * back,
          y: pr.pos.y - pr.vel.y * back,
          z: pr.pos.z - pr.vel.z * back,
          vx: -pr.vel.x * 0.025,
          vy: -pr.vel.y * 0.025,
          vz: -pr.vel.z * 0.025,
          age: s * 0.012,
          maxAge: pr.discShape ? 0.46 : pr.weaponId === 'chaingun' ? 0.16 : 0.38,
          size: pr.discShape ? 1.02 : pr.weaponId === 'fusion_mortar' ? 1.1 : 0.44,
          r: Math.min(1, col.r + (s === 0 ? 0.25 : 0)),
          g: Math.min(1, col.g + (s === 0 ? 0.25 : 0)),
          b: Math.min(1, col.b + (s === 0 ? 0.25 : 0)),
        });
      }
    }

    // 2. Hover-ski snow sparks & jet/Downjet exhaust trails behind moving players/bots!
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.alive) continue;
      const spdSq = p.vel.x * p.vel.x + p.vel.z * p.vel.z;
      if (p.grounded && p.skiing && spdSq > 140) {
        this.spawnParticle({
          x: p.pos.x + (Math.random() - 0.5) * 0.6,
          y: p.pos.y + 0.2,
          z: p.pos.z + (Math.random() - 0.5) * 0.6,
          vx: -p.vel.x * 0.12 + (Math.random() - 0.5) * 3,
          vy: 1.5 + Math.random() * 2.5,
          vz: -p.vel.z * 0.12 + (Math.random() - 0.5) * 3,
          age: 0,
          maxAge: 0.28,
          size: 0.42,
          r: 0.62,
          g: 0.95,
          b: 1.0,
        });
      }
      if (p.jetting || p.downjetting) {
        const isDj = p.downjetting;
        const isEnemy = p.team === 1;
        this.spawnParticle({
          x: p.pos.x + (Math.random() - 0.5) * 0.4,
          y: p.pos.y + (isDj ? 2.1 : 0.7),
          z: p.pos.z + (Math.random() - 0.5) * 0.4,
          vx: (Math.random() - 0.5) * 2.5,
          vy: isDj ? 9.0 : -9.0,
          vz: (Math.random() - 0.5) * 2.5,
          age: 0,
          maxAge: 0.28,
          size: isEnemy ? 0.68 : 0.52,
          r: isDj ? 1.0 : isEnemy ? 1.0 : 0.35,
          g: isDj ? 0.68 : isEnemy ? 0.22 : 0.92,
          b: isDj ? 0.18 : isEnemy ? 0.28 : 1.0,
        });
      }
    }
  }

  update(dt: number, camPos: THREE.Vector3): void {
    // 1. Update instanced glow particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.age += dt;
      if (pt.age >= pt.maxAge) {
        this.particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.z += pt.vz * dt;
      pt.vy -= 8.0 * dt;
    }

    const count = this.particles.length;
    this.particleMesh.count = count;
    for (let i = 0; i < count; i++) {
      const pt = this.particles[i];
      const life = 1 - pt.age / pt.maxAge;
      this.dummy.position.set(pt.x, pt.y, pt.z);
      this.dummy.scale.setScalar(pt.size * life);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
      this.tmpColor.setRGB(pt.r * life, pt.g * life, pt.b * life);
      this.particleMesh.setColorAt(i, this.tmpColor);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;

    // 2. Update explosion fireballs & point lights
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      if (ex.age >= ex.maxAge) {
        this.scene.remove(ex.core, ex.ring, ex.light);
        this.explosions.splice(i, 1);
        continue;
      }
      const p = ex.age / ex.maxAge;
      const r = 1.0 + ex.maxRadius * p ** 0.5;
      ex.core.scale.setScalar(r * 0.62);
      (ex.core.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.88;
      ex.ring.scale.setScalar(r);
      (ex.ring.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.92;
      ex.light.intensity = (1 - p) * 5.0;
    }

    // 3. Wrap alpine wind/snow particles seamlessly around camera box so high speed rushes past you!
    const boxXZ = 90;
    const boxY = 45;
    const halfXZ = boxXZ * 0.5;
    const halfY = boxY * 0.5;
    for (let i = 0; i < SNOW_STREAK_COUNT; i++) {
      let sx = this.snowPositions[i * 3] - 4.0 * dt;
      let sy = this.snowPositions[i * 3 + 1] - 6.5 * dt;
      let sz = this.snowPositions[i * 3 + 2];

      while (sx - camPos.x > halfXZ) sx -= boxXZ;
      while (sx - camPos.x < -halfXZ) sx += boxXZ;
      while (sy - camPos.y > halfY) sy -= boxY;
      while (sy - camPos.y < -halfY) sy += boxY;
      while (sz - camPos.z > halfXZ) sz -= boxXZ;
      while (sz - camPos.z < -halfXZ) sz += boxXZ;

      this.snowPositions[i * 3] = sx;
      this.snowPositions[i * 3 + 1] = sy;
      this.snowPositions[i * 3 + 2] = sz;
    }
    (this.snowPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}
