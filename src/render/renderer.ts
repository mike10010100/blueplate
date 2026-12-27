import * as THREE from 'three';
import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, forwardFromYawPitch, len3, MS_TO_KMH } from '../sim/detMath';
import type {
  ArmorClassId,
  MapDefinition,
  PlayerState,
  ProjectileState,
  SimEvent,
  TargetDrone,
  TeamId,
} from '../sim/types';
import type { GameWorld } from '../sim/world';

interface ExplosionFx {
  mesh: THREE.Mesh;
  ring: THREE.Mesh;
  age: number;
  maxAge: number;
  maxRadius: number;
}

interface PlayerVisual {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  jetFlame: THREE.Mesh;
  downjetFlame: THREE.Mesh;
  shieldShell: THREE.Mesh;
  skiGlowL: THREE.Mesh;
  skiGlowR: THREE.Mesh;
  armorClass: ArmorClassId;
}

/**
 * Stylized High-Readability 3D Renderer (Three.js WebGL 2):
 * - Custom GLSL alpine contour/slope terrain shader so downhill ski bowls read effortlessly at 300+ km/h
 * - Distinct Light / Medium / Heavy sci-fi exo-suit silhouettes with glowing ski boots, jet plumes & Downjet flares
 * - First-person viewmodel with luminous spinning Spinfusor plasma disc + toggleable 3rd-person camera
 * - Dynamic speed-reactive FOV, vibrant glowing projectiles, expanding shockwave explosions & animated CTF flags
 */
export class BlueplateRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;

  private playerMeshes = new Map<number, PlayerVisual>();
  private projMeshes = new Map<number, THREE.Group>();
  private droneMeshes = new Map<number, THREE.Group>();
  private flagMeshes: [THREE.Group, THREE.Group];
  private explosions: ExplosionFx[] = [];

  // First-person viewmodel attached to camera
  private viewmodelGroup: THREE.Group;
  private vmDisc: THREE.Mesh;
  private vmBarrel: THREE.Mesh;
  private vmBarrelMat: THREE.MeshStandardMaterial;
  private vmRecoil = 0;

  thirdPerson = false;
  reducedMotion = false;
  private currentFov = 92;

  constructor(canvas: HTMLCanvasElement, map: MapDefinition) {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9bcce8);
    this.scene.fog = new THREE.FogExp2(0x9bcce8, 0.00095);

    this.camera = new THREE.PerspectiveCamera(
      92,
      window.innerWidth / window.innerHeight,
      0.25,
      1600,
    );
    this.scene.add(this.camera);

    this.setupLightingAndSky();
    this.buildTerrain(map);
    this.buildStructures(map);
    this.flagMeshes = [this.buildFlagMesh(0), this.buildFlagMesh(1)];
    this.scene.add(this.flagMeshes[0], this.flagMeshes[1]);

    // First-person Spinfusor viewmodel
    const vm = this.buildViewmodel();
    this.viewmodelGroup = vm.group;
    this.vmDisc = vm.disc;
    this.vmBarrel = vm.barrel;
    this.vmBarrelMat = vm.barrelMat;
    this.camera.add(this.viewmodelGroup);

    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private setupLightingAndSky(): void {
    const hemi = new THREE.HemisphereLight(0xdbf0ff, 0x3b5878, 1.35);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff9ec, 1.85);
    sun.position.set(220, 340, 160);
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x52dcff, 0.75);
    rim.position.set(-240, 140, -260);
    this.scene.add(rim);

    // Crisp sunlit alpine Katabatic sky dome with bright horizon & solar glow
    const skyGeo = new THREE.SphereGeometry(1350, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x16447c) },
        uMid: { value: new THREE.Color(0x478ec9) },
        uHorizon: { value: new THREE.Color(0xc2e5fb) },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, 0.35).normalize() },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.32, h));
          col = mix(col, uTop, smoothstep(0.28, 0.88, h));
          float sunDot = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.94, 0.78) * pow(sunDot, 42.0) * 0.95;
          col += vec3(0.4, 0.82, 1.0) * pow(sunDot, 6.0) * 0.2;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));
  }

  private buildTerrain(map: MapDefinition): void {
    const size = map.halfExtent * 2;
    const segs = 180;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const normals = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = map.heightAt(x, z);
      pos.setY(i, y);
      const n = map.normalAt(x, z);
      normals[i * 3] = n.x;
      normals[i * 3 + 1] = n.y;
      normals[i * 3 + 2] = n.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));

    // Custom stylized Katabatic alpine ski-bowl shader:
    // Crisp snow bowls, dark slate rock cliffs, subtle glowing elevation contours & speed-grid lines!
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.45, 0.72, 0.35).normalize() },
        uFogColor: { value: new THREE.Color(0x9bcce8) },
        uFogDensity: { value: 0.00095 },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vWorldPos;
        varying vec3 vNormal;

        void main() {
          vec3 n = normalize(vNormal);
          float slope = 1.0 - clamp(n.y, 0.0, 1.0);
          float h = vWorldPos.y;

          // Bright sunlit alpine snow + glacier blue bowls + weathered slate ridges
          vec3 valleyIce = vec3(0.66, 0.83, 0.94);
          vec3 brightSnow = vec3(0.92, 0.96, 1.0);
          vec3 rockCol = vec3(0.32, 0.42, 0.56);

          vec3 baseCol = mix(valleyIce, brightSnow, smoothstep(8.0, 56.0, h));
          baseCol = mix(baseCol, rockCol, smoothstep(0.18, 0.42, slope));

          // Subtle team-side territory tint near bases (+Z cyan, -Z crimson)
          float dsZone = smoothstep(230.0, 340.0, vWorldPos.z) * (1.0 - smoothstep(40.0, 140.0, abs(vWorldPos.x)));
          float beZone = smoothstep(230.0, 340.0, -vWorldPos.z) * (1.0 - smoothstep(40.0, 140.0, abs(vWorldPos.x)));
          baseCol = mix(baseCol, vec3(0.18, 0.78, 0.98), dsZone * 0.24);
          baseCol = mix(baseCol, vec3(0.95, 0.28, 0.42), beZone * 0.24);

          // Crisp topographic elevation contour lines (every 10m) so ski bowls read effortlessly!
          float contourPhase = abs(fract(h / 10.0 + 0.5) - 0.5);
          float contourLine = 1.0 - smoothstep(0.0, 0.04, contourPhase);
          baseCol = mix(baseCol, vec3(0.16, 0.72, 0.96), contourLine * 0.18);

          // Subtle 40m world-space ski speed grid
          vec2 g = abs(fract(vWorldPos.xz / 40.0 + 0.5) - 0.5);
          float gridLine = 1.0 - smoothstep(0.0, 0.02, min(g.x, g.y));
          baseCol = mix(baseCol, vec3(0.45, 0.78, 0.96), gridLine * 0.11);

          // Crisp sunlit directional + cool sky-ambient shading
          float ndl = dot(n, uSunDir);
          float cel = mix(0.62, 1.12, smoothstep(-0.2, 0.65, ndl));
          vec3 lit = baseCol * cel + vec3(0.1, 0.16, 0.24) * (1.0 - clamp(ndl, 0.0, 1.0));

          // Exponential distance fog matching scene fog
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
          vec3 finalCol = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(finalCol, 1.0);
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, mat);
    this.scene.add(mesh);
  }

  private buildStructures(map: MapDefinition): void {
    for (const s of map.structures) {
      const w = s.maxX - s.minX;
      const h = s.maxY - s.minY;
      const d = s.maxZ - s.minZ;
      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = new THREE.MeshStandardMaterial({
        color: s.colorHex,
        roughness: 0.48,
        metalness: 0.45,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((s.minX + s.maxX) * 0.5, (s.minY + s.maxY) * 0.5, (s.minZ + s.maxZ) * 0.5);
      this.scene.add(mesh);

      if (s.accentHex) {
        const trimGeo = new THREE.BoxGeometry(w + 0.3, 0.65, d + 0.3);
        const trimMat = new THREE.MeshBasicMaterial({ color: s.accentHex });
        const trim = new THREE.Mesh(trimGeo, trimMat);
        trim.position.set((s.minX + s.maxX) * 0.5, s.maxY - 0.5, (s.minZ + s.maxZ) * 0.5);
        this.scene.add(trim);
      }
    }
  }

  private buildFlagMesh(team: TeamId): THREE.Group {
    const g = new THREE.Group();
    const color = team === 0 ? 0x00e5ff : 0xff3b5c;

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.14, 6.2, 8),
      new THREE.MeshStandardMaterial({ color: 0xd9e8f5, metalness: 0.7, roughness: 0.25 }),
    );
    pole.position.y = 3.1;
    g.add(pole);

    const pennant = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 1.75),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    pennant.position.set(1.6, 5.1, 0);
    g.add(pennant);

    // Tall translucent vertical beacon so cappers can spot flags from 400m across the valley!
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 58, 8, 1, true),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    beacon.position.y = 29;
    g.add(beacon);
    return g;
  }

  private buildViewmodel(): {
    group: THREE.Group;
    disc: THREE.Mesh;
    barrel: THREE.Mesh;
    barrelMat: THREE.MeshStandardMaterial;
  } {
    const group = new THREE.Group();
    group.position.set(0.46, -0.26, -0.68);
    group.rotation.y = 0.08;

    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0x6e88a6,
      emissive: 0x102033,
      metalness: 0.28,
      roughness: 0.4,
    });
    const darkTrim = new THREE.MeshStandardMaterial({
      color: 0x2a3b4e,
      emissive: 0x0a1420,
      metalness: 0.3,
      roughness: 0.45,
    });

    // Sleek open-breech twin-fork Spinfusor silhouette so the glowing spinning disc shines!
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.11, 0.36), barrelMat);
    barrel.position.set(0, -0.02, 0.14);
    group.add(barrel);

    const forkL = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.085, 0.42), barrelMat);
    forkL.position.set(-0.09, 0.0, -0.18);
    const forkR = forkL.clone();
    forkR.position.x = 0.09;
    group.add(forkL, forkR);

    const shroud = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.04, 0.26), darkTrim);
    shroud.position.set(0, -0.06, -0.06);
    group.add(shroud);

    // Glowing plasma rails along the forks
    const railMat = new THREE.MeshBasicMaterial({ color: 0x38e8ff });
    const railL = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.022, 0.42), railMat);
    railL.position.set(-0.105, 0.03, -0.18);
    const railR = railL.clone();
    railR.position.x = 0.105;
    group.add(railL, railR);

    // Iconic luminous spinning Spinfusor disc hovering openly between the twin forks!
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 0.022, 20),
      new THREE.MeshBasicMaterial({ color: 0x6cfaff }),
    );
    disc.position.set(0, 0.012, -0.18);
    group.add(disc);

    return { group, disc, barrel, barrelMat };
  }

  private createPlayerVisual(p: PlayerState): PlayerVisual {
    const g = new THREE.Group();
    const teamColor = p.team === 0 ? 0x00d9ff : 0xff3b5c;
    const scale = p.armorClass === 'heavy' ? 1.24 : p.armorClass === 'medium' ? 1.06 : 0.92;

    const bodyMat = new THREE.MeshStandardMaterial({
      color: p.team === 0 ? 0x1e3c5c : 0x57202e,
      metalness: 0.5,
      roughness: 0.35,
    });
    const trimMat = new THREE.MeshBasicMaterial({ color: teamColor });

    // Torso armor
    const torso = new THREE.Mesh(
      new THREE.BoxGeometry(0.95 * scale, 1.05 * scale, 0.62 * scale),
      bodyMat,
    );
    torso.position.y = 1.25 * scale;
    g.add(torso);

    // Shoulder pauldrons
    const shoulder = new THREE.Mesh(
      new THREE.BoxGeometry(1.32 * scale, 0.34 * scale, 0.68 * scale),
      trimMat,
    );
    shoulder.position.y = 1.62 * scale;
    g.add(shoulder);

    // Helmet + glowing visor
    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.52 * scale, 0.48 * scale, 0.56 * scale),
      bodyMat,
    );
    head.position.y = 1.98 * scale;
    g.add(head);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.46 * scale, 0.18 * scale, 0.08), trimMat);
    visor.position.set(0, 1.98 * scale, -0.28 * scale);
    g.add(visor);

    // Jetpack unit on back
    const pack = new THREE.Mesh(
      new THREE.BoxGeometry(0.62 * scale, 0.72 * scale, 0.34 * scale),
      bodyMat,
    );
    pack.position.set(0, 1.32 * scale, 0.42 * scale);
    g.add(pack);

    // Legs & glowing hover-ski boots!
    const legGeo = new THREE.BoxGeometry(0.32 * scale, 0.8 * scale, 0.38 * scale);
    const legL = new THREE.Mesh(legGeo, bodyMat);
    legL.position.set(-0.26 * scale, 0.44 * scale, 0);
    const legR = legL.clone();
    legR.position.x = 0.26 * scale;
    g.add(legL, legR);

    const skiGlowMat = new THREE.MeshBasicMaterial({ color: 0x55f6ff });
    const skiGeo = new THREE.BoxGeometry(0.36 * scale, 0.12, 0.62 * scale);
    const skiGlowL = new THREE.Mesh(skiGeo, skiGlowMat);
    skiGlowL.position.set(-0.26 * scale, 0.08, -0.05);
    const skiGlowR = skiGlowL.clone();
    skiGlowR.position.x = 0.26 * scale;
    g.add(skiGlowL, skiGlowR);

    // Jetpack flame plume (points down from back pack)
    const jetFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.28 * scale, 1.6, 8),
      new THREE.MeshBasicMaterial({ color: 0x4df0ff, transparent: true, opacity: 0.85 }),
    );
    jetFlame.rotation.x = Math.PI;
    jetFlame.position.set(0, 0.4, 0.45 * scale);
    jetFlame.visible = false;
    g.add(jetFlame);

    // Downjet thruster flare (points UP from shoulders/pack when slamming down!)
    const downjetFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.34 * scale, 1.45, 8),
      new THREE.MeshBasicMaterial({ color: 0xffaa2b, transparent: true, opacity: 0.88 }),
    );
    downjetFlame.position.set(0, 2.35 * scale, 0.32 * scale);
    downjetFlame.visible = false;
    g.add(downjetFlame);

    // Energy Shield bubble
    const shieldShell = new THREE.Mesh(
      new THREE.SphereGeometry(1.38 * scale, 14, 12),
      new THREE.MeshBasicMaterial({
        color: 0x38e8ff,
        wireframe: true,
        transparent: true,
        opacity: 0.38,
      }),
    );
    shieldShell.position.y = 1.2 * scale;
    shieldShell.visible = false;
    g.add(shieldShell);

    this.scene.add(g);
    return {
      group: g,
      bodyMat,
      jetFlame,
      downjetFlame,
      shieldShell,
      skiGlowL,
      skiGlowR,
      armorClass: p.armorClass,
    };
  }

  private createProjectileMesh(proj: ProjectileState): THREE.Group {
    const g = new THREE.Group();
    if (proj.discShape) {
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.52, 0.52, 0.12, 16),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      const core = new THREE.Mesh(
        new THREE.CylinderGeometry(0.26, 0.26, 0.16, 12),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      g.add(disc, core);
    } else if (proj.weaponId === 'chaingun' || proj.weaponId === 'bxt_sniper') {
      const bolt = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.14, proj.weaponId === 'bxt_sniper' ? 3.2 : 1.4),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      g.add(bolt);
    } else {
      // Mortar / Bolt / Nitron / Frag glowing orb
      const r = proj.weaponId === 'fusion_mortar' ? 0.55 : 0.36;
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(r, 12, 10),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      g.add(orb);
    }
    this.scene.add(g);
    return g;
  }

  private createDroneMesh(dr: TargetDrone): THREE.Group {
    const g = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(dr.radius * 0.72, 1),
      new THREE.MeshStandardMaterial({
        color: 0xff6b35,
        emissive: 0xff4518,
        emissiveIntensity: 0.45,
        roughness: 0.25,
        metalness: 0.6,
      }),
    );
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(dr.radius * 0.96, 0.16, 8, 20),
      new THREE.MeshBasicMaterial({ color: 0xffe066 }),
    );
    ring.rotation.x = Math.PI / 2;
    g.add(core, ring);
    this.scene.add(g);
    return g;
  }

  ingestEvents(events: readonly SimEvent[], humanId: number): void {
    for (const ev of events) {
      if (ev.type === 'weapon_fire' && ev.actorId === humanId) {
        this.vmRecoil = 1.0;
      } else if (ev.type === 'explosion' && ev.pos) {
        const col = ev.colorHex ?? 0x4df0ff;
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(1, 14, 12),
          new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.78 }),
        );
        sphere.position.set(ev.pos.x, ev.pos.y, ev.pos.z);

        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.75, 1.0, 24),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.85,
          }),
        );
        ring.position.set(ev.pos.x, ev.pos.y, ev.pos.z);
        ring.rotation.x = -Math.PI / 2;

        this.scene.add(sphere, ring);
        this.explosions.push({
          mesh: sphere,
          ring,
          age: 0,
          maxAge: 0.36,
          maxRadius: ev.radius ?? 9,
        });
      }
    }
  }

  render(world: GameWorld, dt: number): void {
    const human = world.getHuman();
    const armor = ARMOR_CLASSES[human.armorClass];
    const speedKmh = len3(human.vel.x, human.vel.y, human.vel.z) * MS_TO_KMH;

    // 1. Dynamic speed-reactive FOV (respects prefers-reduced-motion)
    const targetFov = this.reducedMotion ? 92 : 90 + clamp((speedKmh - 60) / 14, 0, 18);
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * 8);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // 2. Position Camera (1st-person or 3rd-person jet-skating view!)
    const eyeX = human.pos.x;
    const eyeY = human.pos.y + armor.eyeHeight;
    const eyeZ = human.pos.z;

    if (this.thirdPerson || !human.alive) {
      const look = forwardFromYawPitch(human.yaw, human.pitch);
      const camDist = human.alive ? 6.2 : 10.5;
      const cx = eyeX - look.x * camDist;
      const cz = eyeZ - look.z * camDist;
      const minGround = world.map.heightAt(cx, cz) + 1.2;
      const cy = Math.max(minGround, eyeY + 1.4 - look.y * camDist);
      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(eyeX + look.x * 16, eyeY + look.y * 16, eyeZ + look.z * 16);
      this.viewmodelGroup.visible = false;
    } else {
      this.camera.position.set(eyeX, eyeY, eyeZ);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.y = human.yaw;
      this.camera.rotation.x = human.pitch;
      this.camera.rotation.z = 0;

      // Animate 1st-person Spinfusor viewmodel
      this.viewmodelGroup.visible = true;
      const activeSpec = WEAPONS[human.weapons[human.activeSlot]];
      this.vmDisc.visible = activeSpec.discShape;
      this.vmDisc.rotation.y += dt * 14;
      (this.vmDisc.material as THREE.MeshBasicMaterial).color.setHex(activeSpec.colorHex);
      this.vmBarrelMat.color.setHex(activeSpec.discShape ? 0x6e88a6 : 0x80728f);
      this.vmRecoil = Math.max(0, this.vmRecoil - dt * 5.2);
      const bob = human.grounded && !human.skiing ? Math.sin(world.timeSec * 10) * 0.012 : 0;
      this.viewmodelGroup.position.set(0.46, -0.26 + bob, -0.68 + this.vmRecoil * 0.14);
      this.vmBarrel.rotation.x = this.vmRecoil * 0.12;
    }

    // 3. Sync Player Meshes
    const activePlayerIds = new Set<number>();
    for (const p of world.players) {
      activePlayerIds.add(p.id);
      let vis = this.playerMeshes.get(p.id);
      if (!vis || vis.armorClass !== p.armorClass) {
        if (vis) this.scene.remove(vis.group);
        vis = this.createPlayerVisual(p);
        this.playerMeshes.set(p.id, vis);
      }

      const showMesh = p.alive && (!p.isHuman || this.thirdPerson);
      vis.group.visible = showMesh;
      if (showMesh) {
        vis.group.position.set(p.pos.x, p.pos.y, p.pos.z);
        vis.group.rotation.y = p.yaw;
        vis.jetFlame.visible = p.jetting;
        vis.downjetFlame.visible = p.downjetting;
        vis.shieldShell.visible = p.shieldActive;
        vis.skiGlowL.visible = p.skiing;
        vis.skiGlowR.visible = p.skiing;
        if (p.jetting) {
          vis.jetFlame.scale.y = 0.8 + Math.sin(world.timeSec * 45 + p.id) * 0.25;
        }
        if (p.downjetting) {
          vis.downjetFlame.scale.y = 0.85 + Math.cos(world.timeSec * 52 + p.id) * 0.25;
        }
      }
    }
    for (const [id, vis] of this.playerMeshes) {
      if (!activePlayerIds.has(id)) {
        this.scene.remove(vis.group);
        this.playerMeshes.delete(id);
      }
    }

    // 4. Sync Projectiles
    const activeProjIds = new Set<number>();
    for (const proj of world.projectiles) {
      activeProjIds.add(proj.id);
      let mesh = this.projMeshes.get(proj.id);
      if (!mesh) {
        mesh = this.createProjectileMesh(proj);
        this.projMeshes.set(proj.id, mesh);
      }
      mesh.position.set(proj.pos.x, proj.pos.y, proj.pos.z);
      if (proj.discShape) {
        mesh.rotation.y += dt * 22;
      } else {
        mesh.lookAt(proj.pos.x + proj.vel.x, proj.pos.y + proj.vel.y, proj.pos.z + proj.vel.z);
      }
    }
    for (const [id, mesh] of this.projMeshes) {
      if (!activeProjIds.has(id)) {
        this.scene.remove(mesh);
        this.projMeshes.delete(id);
      }
    }

    // 5. Sync Practice Drones
    const activeDroneIds = new Set<number>();
    for (const dr of world.drones) {
      activeDroneIds.add(dr.id);
      let mesh = this.droneMeshes.get(dr.id);
      if (!mesh) {
        mesh = this.createDroneMesh(dr);
        this.droneMeshes.set(dr.id, mesh);
      }
      mesh.visible = dr.hp > 0;
      if (dr.hp > 0) {
        mesh.position.set(dr.pos.x, dr.pos.y, dr.pos.z);
        mesh.rotation.y = world.timeSec * 1.8 + dr.phase;
      }
    }
    for (const [id, mesh] of this.droneMeshes) {
      if (!activeDroneIds.has(id)) {
        this.scene.remove(mesh);
        this.droneMeshes.delete(id);
      }
    }

    // 6. Sync CTF Flags
    for (let t = 0; t < 2; t++) {
      const f = world.flags[t as TeamId];
      const fm = this.flagMeshes[t as TeamId];
      fm.visible = world.config.mode === 'ctf';
      fm.position.set(f.pos.x, f.pos.y, f.pos.z);
      fm.rotation.y = world.timeSec * 0.9;
    }

    // 7. Update Explosions
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      if (ex.age >= ex.maxAge) {
        this.scene.remove(ex.mesh, ex.ring);
        this.explosions.splice(i, 1);
        continue;
      }
      const p = ex.age / ex.maxAge;
      const r = 0.8 + ex.maxRadius * p ** 0.55;
      ex.mesh.scale.setScalar(r * 0.65);
      (ex.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.72;
      ex.ring.scale.setScalar(r);
      (ex.ring.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.85;
    }

    this.renderer.render(this.scene, this.camera);
  }
}
