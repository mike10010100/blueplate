import * as THREE from 'three';
import type { PlayerState, ProjectileState, SimEvent } from '../sim/types';
import { createShockwaveDomeMaterial } from './shaders';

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
  gravity: number;
}

interface ExplosionBurst {
  core: THREE.Mesh;
  dome: THREE.Mesh;
  domeMat: THREE.ShaderMaterial;
  ring: THREE.Mesh;
  light: THREE.PointLight;
  age: number;
  maxAge: number;
  maxRadius: number;
}

interface JetTrailBuffer {
  line: THREE.Line;
  posAttr: THREE.BufferAttribute;
  colAttr: THREE.BufferAttribute;
  points: Array<{ x: number; y: number; z: number; r: number; g: number; b: number; age: number }>;
  lastEmitTime: number;
}

const MAX_PARTICLES = 900;
const SNOW_STREAK_COUNT = 220;
const MAX_TRAIL_POINTS = 22;

function createGlowParticleShader(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uPixelRatio: {
        value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1,
      },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute vec3 aColor;
      attribute float aAlpha;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(0.5, -mvPos.z);
        // Smooth near-camera fade so close sparks/trails NEVER blind first-person aim!
        float nearFade = smoothstep(1.6, 5.2, dist);
        vColor = aColor;
        vAlpha = aAlpha * nearFade;
        gl_PointSize = clamp((aSize * 290.0 * uPixelRatio) / dist, 1.5, 48.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vAlpha;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        // Soft hot core + smooth exponential plasma halo (ZERO hard polygonal edges!)
        float core = exp(-r2 * 26.0);
        float halo = exp(-r2 * 9.5) * 0.65;
        float intensity = (core + halo) * vAlpha;
        vec3 finalCol = mix(vColor, vec3(1.0, 1.0, 1.0), core * 0.55);
        gl_FragColor = vec4(finalCol * intensity, intensity);
      }
    `,
  });
}

/**
 * High-Readability Stylized Particle, Explosion & Flight-Ribbon VFX Engine:
 * - Soft feathered GPU glow sparks & projectile comet trails (with near-camera anti-blind fade!)
 * - Hollow Fresnel shockwave domes + crisp flash core + expanding ring (never blocks CQC sightlines!)
 * - Persistent team-colored jetpack contrail ribbons behind airborne players so trajectories read at 250m+!
 */
export class VfxEngine {
  private readonly scene: THREE.Scene;
  private particles: Particle[] = [];

  private readonly pPosArr = new Float32Array(MAX_PARTICLES * 3);
  private readonly pColArr = new Float32Array(MAX_PARTICLES * 3);
  private readonly pSizeArr = new Float32Array(MAX_PARTICLES);
  private readonly pAlphaArr = new Float32Array(MAX_PARTICLES);
  private readonly pGeo = new THREE.BufferGeometry();
  private readonly pPosAttr: THREE.BufferAttribute;
  private readonly pColAttr: THREE.BufferAttribute;
  private readonly pSizeAttr: THREE.BufferAttribute;
  private readonly pAlphaAttr: THREE.BufferAttribute;
  private readonly particlePoints: THREE.Points;

  private explosions: ExplosionBurst[] = [];
  private readonly explosionCoreGeo = new THREE.SphereGeometry(1, 12, 10);
  private readonly explosionDomeGeo = new THREE.SphereGeometry(1, 20, 14);
  private readonly explosionRingGeo = new THREE.RingGeometry(0.84, 1.0, 32);
  private readonly warmupDome: THREE.Mesh;
  private jetTrails = new Map<number, JetTrailBuffer>();
  private projTrails = new Map<number, JetTrailBuffer>();
  private elapsedSec = 0;

  // Camera-relative wind snow streaks
  private snowPositions: Float32Array;
  private snowPoints: THREE.Points;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.pPosAttr = new THREE.BufferAttribute(this.pPosArr, 3);
    this.pColAttr = new THREE.BufferAttribute(this.pColArr, 3);
    this.pSizeAttr = new THREE.BufferAttribute(this.pSizeArr, 1);
    this.pAlphaAttr = new THREE.BufferAttribute(this.pAlphaArr, 1);
    this.pPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.pColAttr.setUsage(THREE.DynamicDrawUsage);
    this.pSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.pAlphaAttr.setUsage(THREE.DynamicDrawUsage);

    this.pGeo.setAttribute('position', this.pPosAttr);
    this.pGeo.setAttribute('aColor', this.pColAttr);
    this.pGeo.setAttribute('aSize', this.pSizeAttr);
    this.pGeo.setAttribute('aAlpha', this.pAlphaAttr);
    this.pGeo.setDrawRange(0, 0);

    this.particlePoints = new THREE.Points(this.pGeo, createGlowParticleShader());
    this.particlePoints.frustumCulled = false;
    scene.add(this.particlePoints);

    // Camera-relative soft circular atmospheric wind flecks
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
      grad.addColorStop(0.45, 'rgba(225,246,255,0.68)');
      grad.addColorStop(1, 'rgba(200,235,255,0)');
      fCtx.fillStyle = grad;
      fCtx.fillRect(0, 0, 32, 32);
    }
    const flakeTex = new THREE.CanvasTexture(flakeCanvas);

    const snowMat = new THREE.PointsMaterial({
      color: 0xf0faff,
      map: flakeTex,
      size: 0.26,
      transparent: true,
      opacity: 0.54,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.snowPoints = new THREE.Points(snowGeo, snowMat);
    this.snowPoints.frustumCulled = false;
    scene.add(this.snowPoints);

    // Pre-warm Fresnel shockwave shader program at boot to prevent first-explosion WebGL compile stutter!
    this.warmupDome = new THREE.Mesh(this.explosionDomeGeo, createShockwaveDomeMaterial(0x4df0ff));
    this.warmupDome.scale.setScalar(0.0001);
    this.warmupDome.position.set(0, -5000, 0);
    this.warmupDome.frustumCulled = false;
    scene.add(this.warmupDome);
  }

  /**
   * Toggle visibility of all additive particles, trails, wind flecks, and explosions
   * during the directional shadow depth pass so non-solid VFX never cast shadows.
   */
  setShadowPassHidden(hidden: boolean): void {
    const vis = !hidden;
    this.particlePoints.visible = vis;
    this.snowPoints.visible = vis;
    this.warmupDome.visible = vis;
    for (let i = 0; i < this.explosions.length; i++) {
      const ex = this.explosions[i];
      ex.core.visible = vis;
      ex.dome.visible = vis;
      ex.ring.visible = vis;
    }
    for (const tb of this.jetTrails.values()) {
      tb.line.visible = hidden ? false : tb.points.length >= 2;
    }
    for (const tb of this.projTrails.values()) {
      tb.line.visible = hidden ? false : tb.points.length >= 2;
    }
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

        // Compact white-hot inner flash (decays fast so it NEVER blinds CQC!)
        const core = new THREE.Mesh(
          this.explosionCoreGeo,
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.9,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        core.position.set(ev.pos.x, ev.pos.y, ev.pos.z);

        // Hollow Fresnel plasma shockwave shell (crystal-clear interior, glowing electric rim!)
        const domeMat = createShockwaveDomeMaterial(colHex);
        const dome = new THREE.Mesh(this.explosionDomeGeo, domeMat);
        dome.position.set(ev.pos.x, ev.pos.y, ev.pos.z);

        // Crisp expanding ground/horizontal blast ring
        const ring = new THREE.Mesh(
          this.explosionRingGeo,
          new THREE.MeshBasicMaterial({
            color: colHex,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.88,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        ring.position.set(ev.pos.x, ev.pos.y + 0.15, ev.pos.z);
        ring.rotation.x = -Math.PI / 2;

        const light = new THREE.PointLight(colHex, 4.2, radius * 3.2);
        light.position.set(ev.pos.x, ev.pos.y + 1.4, ev.pos.z);

        this.scene.add(core, dome, ring, light);
        this.explosions.push({
          core,
          dome,
          domeMat,
          ring,
          light,
          age: 0,
          maxAge: 0.4,
          maxRadius: radius,
        });

        // Crisp radial spark shower (feathered glowing droplets!)
        for (let i = 0; i < 24; i++) {
          const theta = Math.random() * Math.PI * 2;
          const up = 0.2 + Math.random() * 0.95;
          const spd = 14 + Math.random() * 32;
          this.spawnParticle({
            x: ev.pos.x,
            y: ev.pos.y + 0.35,
            z: ev.pos.z,
            vx: Math.cos(theta) * spd,
            vy: up * spd,
            vz: Math.sin(theta) * spd,
            age: 0,
            maxAge: 0.28 + Math.random() * 0.32,
            size: 0.75 + Math.random() * 0.85,
            r: Math.min(1, col.r + 0.4),
            g: Math.min(1, col.g + 0.4),
            b: Math.min(1, col.b + 0.4),
            gravity: 16.0,
          });
        }
      }
    }
  }

  private getOrCreateJetTrail(playerId: number): JetTrailBuffer {
    let tb = this.jetTrails.get(playerId);
    if (!tb) {
      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3);
      const colAttr = new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', posAttr);
      geo.setAttribute('color', colAttr);
      geo.setDrawRange(0, 0);
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.scene.add(line);
      tb = { line, posAttr, colAttr, points: [], lastEmitTime: -10 };
      this.jetTrails.set(playerId, tb);
    }
    return tb;
  }

  private getOrCreateProjTrail(projId: number): JetTrailBuffer {
    let tb = this.projTrails.get(projId);
    if (!tb) {
      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3);
      const colAttr = new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      colAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position', posAttr);
      geo.setAttribute('color', colAttr);
      geo.setDrawRange(0, 0);
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.94,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.scene.add(line);
      tb = { line, posAttr, colAttr, points: [], lastEmitTime: -10 };
      this.projTrails.set(projId, tb);
    }
    return tb;
  }

  emitTrails(
    projectiles: readonly ProjectileState[],
    players: readonly PlayerState[],
    humanId = -1,
    thirdPerson = false,
  ): void {
    // 1. Crisp Tribes: Ascend continuous luminous projectile plasma ribbons + soft sparks!
    const activeProjIds = new Set<number>();
    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      activeProjIds.add(pr.id);
      const col = new THREE.Color(pr.colorHex);
      const tr = Math.min(1, col.r + 0.22);
      const tg = Math.min(1, col.g + 0.22);
      const tbCol = Math.min(1, col.b + 0.22);

      // Continuous ribbon wake behind every fired disc, mortar, bolt & chaingun tracer
      const pTrail = this.getOrCreateProjTrail(pr.id);
      pTrail.points.push({
        x: pr.pos.x,
        y: pr.pos.y,
        z: pr.pos.z,
        r: tr,
        g: tg,
        b: tbCol,
        age: 0,
      });
      if (pTrail.points.length > MAX_TRAIL_POINTS) {
        pTrail.points.shift();
      }

      const subSteps = pr.discShape ? 2 : pr.weaponId === 'fusion_mortar' ? 2 : 1;
      for (let s = 0; s < subSteps; s++) {
        const back = s * 0.008;
        this.spawnParticle({
          x: pr.pos.x - pr.vel.x * back,
          y: pr.pos.y - pr.vel.y * back,
          z: pr.pos.z - pr.vel.z * back,
          vx: -pr.vel.x * 0.02,
          vy: -pr.vel.y * 0.02,
          vz: -pr.vel.z * 0.02,
          age: s * 0.012,
          maxAge: pr.discShape ? 0.34 : pr.weaponId === 'chaingun' ? 0.14 : 0.32,
          size: pr.discShape ? 1.05 : pr.weaponId === 'fusion_mortar' ? 1.3 : 0.52,
          r: tr,
          g: tg,
          b: tbCol,
          gravity: 0,
        });
      }
    }
    for (const [id, tb] of this.projTrails) {
      if (!activeProjIds.has(id) && tb.points.length === 0) {
        this.scene.remove(tb.line);
        tb.line.geometry.dispose();
        (tb.line.material as THREE.Material).dispose();
        this.projTrails.delete(id);
      }
    }

    // 2. Hover-ski snow/dust roostertails + team-colored jetpack flight ribbons!
    const activeIds = new Set<number>();
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.alive || p.vehicleId != null) continue;
      activeIds.add(p.id);
      const spdSq = p.vel.x * p.vel.x + p.vel.z * p.vel.z;

      // Ski-carve snow spray sparks (only emit visible behind others or in 3P)
      if (p.grounded && p.skiing && spdSq > 160 && (p.id !== humanId || thirdPerson)) {
        this.spawnParticle({
          x: p.pos.x + (Math.random() - 0.5) * 0.7,
          y: p.pos.y + 0.25,
          z: p.pos.z + (Math.random() - 0.5) * 0.7,
          vx: -p.vel.x * 0.1 + (Math.random() - 0.5) * 3,
          vy: 1.6 + Math.random() * 2.4,
          vz: -p.vel.z * 0.1 + (Math.random() - 0.5) * 3,
          age: 0,
          maxAge: 0.26,
          size: 0.65,
          r: 0.78,
          g: 0.96,
          b: 1.0,
          gravity: 10.0,
        });
      }

      // Jetpack / Downjet sparks & persistent sky contrail ribbon!
      if (p.jetting || p.downjetting) {
        const isDj = p.downjetting;
        const isEnemy = p.team === 1;
        const tr = isDj ? 1.0 : isEnemy ? 1.0 : 0.22;
        const tg = isDj ? 0.7 : isEnemy ? 0.24 : 0.92;
        const tbCol = isDj ? 0.18 : isEnemy ? 0.28 : 1.0;

        if (p.id !== humanId || thirdPerson) {
          this.spawnParticle({
            x: p.pos.x + (Math.random() - 0.5) * 0.35,
            y: p.pos.y + (isDj ? 2.2 : 0.8),
            z: p.pos.z + (Math.random() - 0.5) * 0.35,
            vx: (Math.random() - 0.5) * 2.2,
            vy: isDj ? 8.5 : -8.5,
            vz: (Math.random() - 0.5) * 2.2,
            age: 0,
            maxAge: 0.26,
            size: isEnemy ? 1.15 : 0.85,
            r: tr,
            g: tg,
            b: tbCol,
            gravity: 0,
          });
        }

        // Push vertex to persistent airborne flight ribbon (super readable across the whole valley!)
        if (p.id !== humanId || thirdPerson) {
          const trail = this.getOrCreateJetTrail(p.id);
          if (this.elapsedSec - trail.lastEmitTime >= 0.032) {
            trail.lastEmitTime = this.elapsedSec;
            trail.points.push({
              x: p.pos.x,
              y: p.pos.y + 1.25,
              z: p.pos.z,
              r: tr,
              g: tg,
              b: tbCol,
              age: 0,
            });
            if (trail.points.length > MAX_TRAIL_POINTS) {
              trail.points.shift();
            }
          }
        }
      }
    }

    // Clean up trails for disconnected/dead players
    for (const [id, tb] of this.jetTrails) {
      if (!activeIds.has(id) && tb.points.length === 0) {
        this.scene.remove(tb.line);
        tb.line.geometry.dispose();
        (tb.line.material as THREE.Material).dispose();
        this.jetTrails.delete(id);
      }
    }
  }

  update(dt: number, camPos: THREE.Vector3): void {
    this.elapsedSec += dt;

    // 1. Update soft GPU glow particles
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
      pt.vy -= pt.gravity * dt;
    }

    const count = this.particles.length;
    for (let i = 0; i < count; i++) {
      const pt = this.particles[i];
      const life = 1 - pt.age / pt.maxAge;
      this.pPosArr[i * 3] = pt.x;
      this.pPosArr[i * 3 + 1] = pt.y;
      this.pPosArr[i * 3 + 2] = pt.z;
      this.pColArr[i * 3] = pt.r;
      this.pColArr[i * 3 + 1] = pt.g;
      this.pColArr[i * 3 + 2] = pt.b;
      this.pSizeArr[i] = pt.size * (0.45 + 0.55 * life);
      this.pAlphaArr[i] = life * life;
    }
    this.pGeo.setDrawRange(0, count);
    this.pPosAttr.needsUpdate = true;
    this.pColAttr.needsUpdate = true;
    this.pSizeAttr.needsUpdate = true;
    this.pAlphaAttr.needsUpdate = true;

    // 2. Update persistent jetpack contrail ribbons & fired projectile plasma wakes
    const updateTrailMap = (map: Map<number, JetTrailBuffer>, maxLifeSec: number): void => {
      for (const tb of map.values()) {
        for (let i = tb.points.length - 1; i >= 0; i--) {
          tb.points[i].age += dt;
          if (tb.points[i].age >= maxLifeSec) {
            tb.points.splice(i, 1);
          }
        }
        const n = tb.points.length;
        if (n < 2) {
          tb.line.visible = false;
          continue;
        }
        tb.line.visible = true;
        const posArr = tb.posAttr.array as Float32Array;
        const colArr = tb.colAttr.array as Float32Array;
        for (let i = 0; i < n; i++) {
          const pt = tb.points[i];
          const life = Math.max(0, 1 - pt.age / maxLifeSec);
          const taper = (i / (n - 1)) * life;
          posArr[i * 3] = pt.x;
          posArr[i * 3 + 1] = pt.y;
          posArr[i * 3 + 2] = pt.z;
          colArr[i * 3] = pt.r * taper;
          colArr[i * 3 + 1] = pt.g * taper;
          colArr[i * 3 + 2] = pt.b * taper;
        }
        tb.line.geometry.setDrawRange(0, n);
        tb.posAttr.needsUpdate = true;
        tb.colAttr.needsUpdate = true;
      }
    };
    updateTrailMap(this.jetTrails, 0.72);
    updateTrailMap(this.projTrails, 0.42);

    // 3. Update hollow Fresnel explosions & dynamic point lights
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      if (ex.age >= ex.maxAge) {
        this.scene.remove(ex.core, ex.dome, ex.ring, ex.light);
        (ex.core.material as THREE.Material).dispose();
        ex.domeMat.dispose();
        (ex.ring.material as THREE.Material).dispose();
        this.explosions.splice(i, 1);
        continue;
      }
      const p = ex.age / ex.maxAge;
      const coreP = Math.min(1, ex.age / 0.13);
      ex.core.visible = coreP < 1;
      ex.core.scale.setScalar((0.4 + ex.maxRadius * 0.18 * coreP) * (1 - coreP * 0.35));
      (ex.core.material as THREE.MeshBasicMaterial).opacity = (1 - coreP) * 0.92;

      const domeR = 0.8 + ex.maxRadius * 0.76 * p ** 0.45;
      ex.dome.scale.setScalar(domeR);
      ex.domeMat.uniforms.uOpacity.value = (1 - p) * (1 - p) * 0.92;
      ex.domeMat.uniforms.uTime.value = this.elapsedSec;

      const ringR = 1.0 + ex.maxRadius * p ** 0.5;
      ex.ring.scale.setScalar(ringR);
      (ex.ring.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.85;

      ex.light.intensity = (1 - p) * 4.5;
    }

    // 4. Wrap alpine wind/snow flecks seamlessly around camera box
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

      // Push flakes outside a 6.5m lens buffer so no oversized white blur ever crosses the crosshair!
      const dx = sx - camPos.x;
      const dy = sy - camPos.y;
      const dz = sz - camPos.z;
      if (dx * dx + dy * dy + dz * dz < 42.25) {
        sx += dx >= 0 ? 12 : -12;
        sz += dz >= 0 ? 12 : -12;
      }

      this.snowPositions[i * 3] = sx;
      this.snowPositions[i * 3 + 1] = sy;
      this.snowPositions[i * 3 + 2] = sz;
    }
    (this.snowPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }
}
