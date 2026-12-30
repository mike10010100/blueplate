import * as THREE from 'three';
import { ARMOR_CLASSES, WEAPONS } from '../content/loadouts';
import { clamp, forwardFromYawPitch, horizontalBasis, len3, MS_TO_KMH } from '../sim/detMath';
import type { GhostSample } from '../sim/timeTrial';
import type {
  MapDefinition,
  MapId,
  ProjectileState,
  SimEvent,
  TargetDrone,
  TeamId,
  WeaponId,
} from '../sim/types';
import { VEHICLE_SPECS } from '../sim/vehicles';
import type { GameWorld } from '../sim/world';
import {
  animatePlayerRig,
  buildPlayerVisualRig,
  buildViewmodelRig,
  type PlayerVisualRig,
  syncViewmodelWeaponStyle,
  type ViewmodelRig,
} from './models';
import {
  type BaseObjectVisual,
  buildBaseObjectVisual,
  buildVehicleVisual,
  type VehicleVisual,
} from './sandboxMeshes';

export interface TacticalScreenMarker {
  id: string;
  entityId?: number; // Player ID (>0) or negative Drone/Base/Vehicle ID (<0)
  kind:
    | 'enemy'
    | 'ally'
    | 'drone'
    | 'flag-ds'
    | 'flag-be'
    | 'flag-rabbit'
    | 'ghost'
    | 'base'
    | 'vehicle';
  label: string;
  distM: number;
  hp: number;
  maxHp: number;
  hpRatio: number;
  carryingFlag: boolean;
  /** Screen coordinates in [0..1] viewport space (clamped to border when offscreen) */
  sx: number;
  sy: number;
  offscreen: boolean;
  edgeAngleRad: number;
}

import {
  ALPINE_FOG_COLOR,
  ALPINE_FOG_DENSITY,
  BIOME_ENV_UNIFORMS,
  createAlpineSkyMaterial,
  createAlpineTerrainMaterial,
  createBloomExtractMaterial,
  createCompositeMaterial,
  createFacetAlloyMaterial,
  createKawaseBlurMaterial,
  setActiveBiomeUniforms,
} from './shaders';
import { VfxEngine } from './vfx';
import { type AnimatedWorldProps, buildKatabaticWorldProps } from './worldProps';

function createResilientWebGLRenderer(canvas: HTMLCanvasElement): {
  renderer: THREE.WebGLRenderer;
  fallbackMode: boolean;
} {
  try {
    return {
      renderer: new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      }),
      fallbackMode: false,
    };
  } catch {
    return {
      renderer: new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        powerPreference: 'default',
        failIfMajorPerformanceCaveat: false,
        alpha: false,
      }),
      fallbackMode: true,
    };
  }
}

/**
 * Art-Directed Stylized High-Readability 3D FPS-Z Renderer:
 * - Multi-octave procedural alpine snow/ice/granite terrain shader + animated cloud/aurora sky dome
 * - Sculpted multi-part sci-fi bases, Katabatic Spire Arch, glowing slalom pylons, 220 alpine pines,
 *   150 boulders, and a 48-peak 360° distant mountain skyline
 * - Multi-part faceted Light/Medium/Heavy exo-suits with floating 3D IFF chevrons + HP bars
 * - Distinct sculpted first-person weapon viewmodels (Spinfusor, 4-barrel Chaingun, heavy Mortar)
 * - Instanced plasma projectile trails, ski snow-sparks, jet/Downjet exhaust, alpine wind particles
 * - WebGL2 MSAA RenderTarget + 3-pass Kawase Bloom + ACES Filmic + peripheral speedlines composite
 */
export class BlueplateRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly fallbackWebglMode: boolean;

  private contextLost = false;
  private currentMapId: MapId;
  private vfx: VfxEngine;
  private worldProps!: AnimatedWorldProps;
  private skyMat!: THREE.ShaderMaterial;
  private skyMesh!: THREE.Mesh;
  private terrainMat!: THREE.ShaderMaterial;
  private terrainMesh!: THREE.Mesh;
  private sunLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private rimLight!: THREE.DirectionalLight;

  // Post-processing targets & passes (WebGL2 MSAA + 3-pass Kawase Bloom + ACES + Speedlines)
  private sceneTarget: THREE.WebGLRenderTarget;
  private bloomTargetA: THREE.WebGLRenderTarget;
  private bloomTargetB: THREE.WebGLRenderTarget;
  private bloomTargetC: THREE.WebGLRenderTarget;
  private bloomScene = new THREE.Scene();
  private postScene = new THREE.Scene();
  private postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private bloomExtractMat: THREE.ShaderMaterial;
  private kawaseBlurMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;
  private bloomQuad: THREE.Mesh;

  // Real-time texel-snapped directional shadow map pass (RGBADepthPacking -> works on WebGL2/1 + InstancedMesh!)
  private shadowTarget: THREE.WebGLRenderTarget;
  private shadowCamera = new THREE.OrthographicCamera(-88, 88, 88, -88, 10, 520);
  private shadowDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private shadowCenter = new THREE.Vector3();
  private shadowLightRight = new THREE.Vector3();
  private shadowLightUp = new THREE.Vector3();
  private shadowLightFwd = new THREE.Vector3();

  private playerRigs = new Map<number, PlayerVisualRig>();
  private projMeshes = new Map<number, THREE.Group>();
  private droneMeshes = new Map<number, THREE.Group>();
  private nuggetMeshes = new Map<number, THREE.Group>();
  private baseObjMeshes = new Map<number, BaseObjectVisual>();
  private vehicleMeshes = new Map<number, VehicleVisual>();
  private flagMeshes: [THREE.Group, THREE.Group];
  private rabbitFlagMesh: THREE.Group;
  private rabbitAuraMesh: THREE.Mesh;
  private ghostRig: THREE.Group;
  private ghostHaloRing: THREE.Mesh;
  private ghostJetFlame: THREE.Mesh;
  private ghostDownjetFlame: THREE.Mesh;

  private viewmodel: ViewmodelRig;
  private vmRecoil = 0;
  private vmSwapAnim = 0;
  private lastWeaponId: WeaponId | null = null;
  private muzzleFlashTimer = 0;
  private trailEmitAccum = 0;
  private currentFov = 92;
  private cameraRoll = 0;
  private downjetTint = 0;
  private wasHumanGrounded = true;
  private prevHumanVelY = 0;
  private camLandingDip = 0;
  private camLandingDipVel = 0;
  private camTrauma = 0;
  private killCamPos = new THREE.Vector3();
  private killCamActive = false;
  private elapsedSec = 0;
  private tmpProj = new THREE.Vector3();
  private tmpCamFwd = new THREE.Vector3();
  private tmpToTarget = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly tmpSurfNorm = new THREE.Vector3();
  private readonly flatGroundQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    -Math.PI / 2,
  );
  private readonly tmpAlignQuat = new THREE.Quaternion();

  thirdPerson = false;
  reducedMotion = false;

  constructor(canvas: HTMLCanvasElement, map: MapDefinition) {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const created = createResilientWebGLRenderer(canvas);
    this.renderer = created.renderer;
    this.fallbackWebglMode = created.fallbackMode;

    const pr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(pr);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping; // Handled cleanly in ACES composite pass

    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);

    const pxW = Math.max(1, Math.floor(w * pr));
    const pxH = Math.max(1, Math.floor(h * pr));
    const msaaSamples = !this.fallbackWebglMode && this.renderer.capabilities.isWebGL2 ? 4 : 0;

    this.sceneTarget = new THREE.WebGLRenderTarget(pxW, pxH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      samples: msaaSamples,
    });

    const bloomOpts: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      samples: 0,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.bloomTargetA = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(pxW / 4)),
      Math.max(1, Math.floor(pxH / 4)),
      bloomOpts,
    );
    this.bloomTargetB = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(pxW / 8)),
      Math.max(1, Math.floor(pxH / 8)),
      bloomOpts,
    );
    this.bloomTargetC = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(pxW / 4)),
      Math.max(1, Math.floor(pxH / 4)),
      bloomOpts,
    );

    // NearestFilter is critical with RGBADepthPacking so packed depth bytes are never blended linearly
    this.shadowTarget = new THREE.WebGLRenderTarget(1024, 1024, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.UnsignedByteType,
      samples: 0,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.shadowTarget.texture.generateMipmaps = false;

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    this.bloomExtractMat = createBloomExtractMaterial();
    this.kawaseBlurMat = createKawaseBlurMaterial();
    this.bloomQuad = new THREE.Mesh(quadGeo, this.bloomExtractMat);
    this.bloomScene.add(this.bloomQuad);

    this.compositeMat = createCompositeMaterial();
    this.compositeMat.uniforms.uReducedMotion.value = this.reducedMotion ? 1.0 : 0.0;
    this.postScene.add(new THREE.Mesh(quadGeo, this.compositeMat));

    this.currentMapId = map.id;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(map.theme.fogHex ?? ALPINE_FOG_COLOR.getHex());
    this.scene.fog = new THREE.FogExp2(
      map.theme.fogHex ?? ALPINE_FOG_COLOR.getHex(),
      map.theme.fogDensity ?? ALPINE_FOG_DENSITY,
    );

    this.camera = new THREE.PerspectiveCamera(92, w / h, 0.08, 2200);
    this.scene.add(this.camera);

    this.setupLightingAndSky(map);
    this.buildTerrain(map);
    this.worldProps = buildKatabaticWorldProps(this.scene, map);
    this.vfx = new VfxEngine(this.scene);

    this.flagMeshes = [this.buildFlagMesh(0), this.buildFlagMesh(1)];
    this.rabbitFlagMesh = this.buildRabbitFlagMesh();
    this.rabbitFlagMesh.visible = false;
    this.rabbitAuraMesh = new THREE.Mesh(
      new THREE.TorusGeometry(1.4, 0.14, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffd23f,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.rabbitAuraMesh.rotation.x = Math.PI / 2;
    this.rabbitAuraMesh.visible = false;

    const ghostBuilt = this.buildGhostRig();
    this.ghostRig = ghostBuilt.root;
    this.ghostHaloRing = ghostBuilt.haloRing;
    this.ghostJetFlame = ghostBuilt.jetFlame;
    this.ghostDownjetFlame = ghostBuilt.downjetFlame;
    this.ghostRig.visible = false;

    this.scene.add(
      this.flagMeshes[0],
      this.flagMeshes[1],
      this.rabbitFlagMesh,
      this.rabbitAuraMesh,
      this.ghostRig,
    );

    // First-person sculpted weapon viewmodels attached cleanly clear of bottom-right HUD
    this.viewmodel = buildViewmodelRig();
    this.viewmodel.root.position.set(0.4, -0.2, -0.58);
    this.camera.add(this.viewmodel.root);

    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.resize();
    });

    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const pr = Math.min(window.devicePixelRatio || 1, 2);
    const pxW = Math.max(1, Math.floor(w * pr));
    const pxH = Math.max(1, Math.floor(h * pr));

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);

    this.sceneTarget.setSize(pxW, pxH);
    this.bloomTargetA.setSize(Math.max(1, Math.floor(pxW / 4)), Math.max(1, Math.floor(pxH / 4)));
    this.bloomTargetB.setSize(Math.max(1, Math.floor(pxW / 8)), Math.max(1, Math.floor(pxH / 8)));
    this.bloomTargetC.setSize(Math.max(1, Math.floor(pxW / 4)), Math.max(1, Math.floor(pxH / 4)));
  }

  private disposeObjectTree(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) m.dispose();
        } else {
          mesh.material?.dispose();
        }
      }
    });
  }

  /**
   * Live biome & geometry swap for the 5-map pack + custom Map Forge maps — cleanly disposes previous map assets!
   */
  loadMap(map: MapDefinition, forceReload = false): void {
    if (!forceReload && this.currentMapId === map.id && map.id !== 'custom') return;
    this.currentMapId = map.id;

    // Dispose old sky, terrain & architectural world props
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.disposeObjectTree(this.terrainMesh);
    }
    if (this.skyMesh) {
      this.scene.remove(this.skyMesh);
      this.disposeObjectTree(this.skyMesh);
    }
    if (this.worldProps?.root) {
      this.scene.remove(this.worldProps.root);
      this.disposeObjectTree(this.worldProps.root);
    }

    // Update shared biome shader uniforms, fog, background, sun & sky to match new map!
    setActiveBiomeUniforms(map.theme);
    this.scene.background = new THREE.Color(map.theme.fogHex);
    this.scene.fog = new THREE.FogExp2(map.theme.fogHex, map.theme.fogDensity);
    this.sunLight.position.set(
      map.theme.sunDir[0] * 460,
      map.theme.sunDir[1] * 460,
      map.theme.sunDir[2] * 460,
    );
    this.hemiLight.color.setHex(map.theme.skyHorizonHex);
    this.hemiLight.groundColor.setHex(map.theme.rockDarkHex);
    this.rimLight.color.setHex(map.theme.contourHex);

    const skyGeo = new THREE.SphereGeometry(1850, 36, 22);
    this.skyMat = createAlpineSkyMaterial(map.theme);
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.scene.add(this.skyMesh);

    this.buildTerrain(map);
    this.worldProps = buildKatabaticWorldProps(this.scene, map);
  }

  private setupLightingAndSky(map: MapDefinition): void {
    setActiveBiomeUniforms(map.theme);
    this.hemiLight = new THREE.HemisphereLight(map.theme.skyHorizonHex, map.theme.rockDarkHex, 1.3);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff7e6, 1.85);
    this.sunLight.position.set(
      map.theme.sunDir[0] * 460,
      map.theme.sunDir[1] * 460,
      map.theme.sunDir[2] * 460,
    );
    this.scene.add(this.sunLight);

    this.rimLight = new THREE.DirectionalLight(map.theme.contourHex, 0.72);
    this.rimLight.position.set(-240, 160, -260);
    this.scene.add(this.rimLight);

    const skyGeo = new THREE.SphereGeometry(1850, 36, 22);
    this.skyMat = createAlpineSkyMaterial(map.theme);
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.scene.add(this.skyMesh);
  }

  private buildTerrain(map: MapDefinition): void {
    const size = map.halfExtent * 2;
    const segs = 200;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const normals = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, map.heightAt(x, z));
      const n = map.normalAt(x, z);
      normals[i * 3] = n.x;
      normals[i * 3 + 1] = n.y;
      normals[i * 3 + 2] = n.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));

    this.terrainMat = createAlpineTerrainMaterial(map.theme);
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.scene.add(this.terrainMesh);
  }

  private buildRabbitFlagMesh(): THREE.Group {
    const g = new THREE.Group();
    const gold = 0xffcf33;

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.19, 7.6, 8),
      createFacetAlloyMaterial({ color: 0xffe999, metallic: 0.78, specStrength: 0.85 }),
    );
    pole.position.y = 3.8;
    g.add(pole);

    const crown = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.68, 0),
      new THREE.MeshBasicMaterial({ color: gold }),
    );
    crown.position.y = 8.0;
    g.add(crown);

    const pennant = new THREE.Mesh(
      new THREE.PlaneGeometry(4.2, 2.2),
      new THREE.MeshBasicMaterial({ color: gold, side: THREE.DoubleSide }),
    );
    pennant.position.set(2.1, 6.1, 0);
    g.add(pennant);

    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.38, 0.72, 110, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: gold,
        transparent: true,
        opacity: 0.3,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    beacon.position.y = 55;
    g.add(beacon);

    return g;
  }

  private buildGhostRig(): {
    root: THREE.Group;
    haloRing: THREE.Mesh;
    jetFlame: THREE.Mesh;
    downjetFlame: THREE.Mesh;
  } {
    const root = new THREE.Group();
    const holoMat = new THREE.MeshBasicMaterial({
      color: 0x4df8ff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const wireMat = new THREE.MeshBasicMaterial({
      color: 0xffdf6b,
      wireframe: true,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.4, 1.15, 6), holoMat);
    torso.position.y = 1.45;
    const torsoWire = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.44, 1.18, 6), wireMat);
    torsoWire.position.y = 1.45;

    const helm = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 1), wireMat);
    helm.position.y = 2.32;

    const wings = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.24, 0.45), holoMat);
    wings.position.set(0, 1.72, 0.38);

    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.22, 1.0, 6), holoMat);
    legs.position.y = 0.52;

    const haloRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.1, 0.08, 6, 20),
      new THREE.MeshBasicMaterial({
        color: 0x4df8ff,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    haloRing.rotation.x = Math.PI / 2;
    haloRing.position.y = 0.22;

    const jetFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.36, 1.5, 6),
      new THREE.MeshBasicMaterial({
        color: 0x52ffa0,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    jetFlame.rotation.x = Math.PI;
    jetFlame.position.set(0, 0.45, 0.48);
    jetFlame.visible = false;

    const downjetFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.4, 1.6, 6),
      new THREE.MeshBasicMaterial({
        color: 0xffb84d,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    downjetFlame.position.set(0, 2.75, 0.38);
    downjetFlame.visible = false;

    root.add(torso, torsoWire, helm, wings, legs, haloRing, jetFlame, downjetFlame);
    return { root, haloRing, jetFlame, downjetFlame };
  }

  syncGhost(sample: GhostSample | null): void {
    if (!sample) {
      this.ghostRig.visible = false;
      return;
    }
    this.ghostRig.visible = true;
    this.ghostRig.position.set(sample.x, sample.y, sample.z);
    this.ghostRig.rotation.y = sample.yaw;
    this.ghostHaloRing.rotation.z = this.elapsedSec * 3.2;
    this.ghostJetFlame.visible = (sample.flags & 2) !== 0;
    this.ghostDownjetFlame.visible = (sample.flags & 4) !== 0;
  }

  private buildFlagMesh(team: TeamId): THREE.Group {
    const g = new THREE.Group();
    const color = team === 0 ? 0x26ecff : 0xff365d;

    const poleMat = createFacetAlloyMaterial({
      color: 0xcfe4f5,
      metallic: 0.65,
      specStrength: 0.7,
    });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 6.8, 8), poleMat);
    pole.position.y = 3.4;
    g.add(pole);

    const finial = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.45, 0),
      new THREE.MeshBasicMaterial({ color }),
    );
    finial.position.y = 7.1;
    g.add(finial);

    const pennant = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 1.9),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    pennant.position.set(1.85, 5.5, 0);
    g.add(pennant);

    // Tall crisp energy beacon column so flag location reads across 500m of valley
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.52, 74, 8, 1, true),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    beacon.position.y = 37;
    g.add(beacon);
    return g;
  }

  private createProjectileMesh(proj: ProjectileState): THREE.Group {
    const g = new THREE.Group();
    if (proj.discShape) {
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.58, 0.58, 0.12, 18),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      const core = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.3, 0.17, 14),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(0.68, 0.08, 6, 18),
        new THREE.MeshBasicMaterial({
          color: proj.colorHex,
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      halo.rotation.x = Math.PI / 2;
      g.add(disc, core, halo);
    } else if (proj.weaponId === 'chaingun' || proj.weaponId === 'bxt_sniper') {
      const bolt = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.16, proj.weaponId === 'bxt_sniper' ? 3.8 : 1.7),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      const core = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, proj.weaponId === 'bxt_sniper' ? 3.9 : 1.8),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      g.add(bolt, core);
    } else {
      const r = proj.weaponId === 'fusion_mortar' ? 0.62 : 0.4;
      const orb = new THREE.Mesh(
        new THREE.IcosahedronGeometry(r, 1),
        new THREE.MeshBasicMaterial({ color: proj.colorHex }),
      );
      const inner = new THREE.Mesh(
        new THREE.IcosahedronGeometry(r * 0.55, 0),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      );
      g.add(orb, inner);
    }
    this.scene.add(g);
    return g;
  }

  private createDroneMesh(dr: TargetDrone): THREE.Group {
    const g = new THREE.Group();
    const coreMat = createFacetAlloyMaterial({
      color: 0xff6229,
      emissive: 0x6b1804,
      metallic: 0.5,
      specStrength: 0.75,
    });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(dr.radius * 0.74, 1), coreMat);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(dr.radius * 1.0, 0.18, 8, 22),
      new THREE.MeshBasicMaterial({ color: 0xffe46b }),
    );
    ring.rotation.x = Math.PI / 2;
    g.add(core, ring);
    this.scene.add(g);
    return g;
  }

  ingestEvents(
    events: readonly SimEvent[],
    humanId: number,
    humanPos?: { x: number; y: number; z: number },
  ): void {
    this.vfx.ingestEvents(events);
    for (const ev of events) {
      if (ev.type === 'weapon_fire' && ev.actorId === humanId) {
        this.vmRecoil = 1.0;
        this.muzzleFlashTimer = 0.065;
        if (ev.weaponId === 'fusion_mortar' || ev.weaponId === 'heavy_spinfusor') {
          this.camTrauma = Math.min(1, this.camTrauma + 0.16);
        } else if (ev.weaponId?.includes('spinfusor') || ev.weaponId === 'bolt_launcher') {
          this.camTrauma = Math.min(1, this.camTrauma + 0.09);
        }
        if (ev.weaponId && ev.weaponId in WEAPONS) {
          const spec = WEAPONS[ev.weaponId as WeaponId];
          this.viewmodel.muzzleLight.color.setHex(spec.colorHex);
          (this.viewmodel.muzzleFlash.material as THREE.MeshBasicMaterial).color.setHex(
            spec.colorHex,
          );
        }
      } else if (ev.type === 'explosion' && ev.pos && humanPos) {
        const dx = ev.pos.x - humanPos.x;
        const dy = ev.pos.y - humanPos.y;
        const dz = ev.pos.z - humanPos.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < 45) {
          const amt = clamp((1 - d / 45) * 0.55, 0, 0.55);
          this.camTrauma = Math.min(1, this.camTrauma + amt);
        }
      } else if (ev.type === 'hit' && ev.targetId === humanId && ev.actorId !== humanId) {
        this.camTrauma = Math.min(1, this.camTrauma + 0.28);
      }
    }
  }

  private renderShadowPass(): void {
    if (this.fallbackWebglMode) {
      BIOME_ENV_UNIFORMS.uShadowEnabled.value = 0.0;
      return;
    }

    // Anchor orthographic shadow box 44m ahead of the camera and snap in light-space to texel grid
    this.camera.getWorldDirection(this.tmpCamFwd);
    this.shadowCenter.set(
      this.camera.position.x + this.tmpCamFwd.x * 44,
      this.camera.position.y,
      this.camera.position.z + this.tmpCamFwd.z * 44,
    );

    this.shadowLightFwd.copy(BIOME_ENV_UNIFORMS.uSunDir.value).normalize();
    this.shadowLightRight.crossVectors(this.upVec, this.shadowLightFwd);
    if (this.shadowLightRight.lengthSq() < 1e-4) {
      this.shadowLightRight.set(1, 0, 0);
    } else {
      this.shadowLightRight.normalize();
    }
    this.shadowLightUp.crossVectors(this.shadowLightFwd, this.shadowLightRight).normalize();

    const texelWorld = 176 / 1024;
    const rx = Math.round(this.shadowCenter.dot(this.shadowLightRight) / texelWorld) * texelWorld;
    const uy = Math.round(this.shadowCenter.dot(this.shadowLightUp) / texelWorld) * texelWorld;
    const fz = this.shadowCenter.dot(this.shadowLightFwd);

    this.shadowCenter
      .set(0, 0, 0)
      .addScaledVector(this.shadowLightRight, rx)
      .addScaledVector(this.shadowLightUp, uy)
      .addScaledVector(this.shadowLightFwd, fz);

    this.shadowCamera.position.copy(this.shadowCenter).addScaledVector(this.shadowLightFwd, 240);
    this.shadowCamera.lookAt(this.shadowCenter);
    this.shadowCamera.updateMatrixWorld();
    this.shadowCamera.updateProjectionMatrix();

    BIOME_ENV_UNIFORMS.uShadowMatrix.value.multiplyMatrices(
      this.shadowCamera.projectionMatrix,
      this.shadowCamera.matrixWorldInverse,
    );

    // Hide non-solid / decal / additive / viewmodel objects during depth pass
    const savedSky = this.skyMesh.visible;
    const savedVm = this.viewmodel.root.visible;
    const savedRabbitAura = this.rabbitAuraMesh.visible;
    const savedGhost = this.ghostRig.visible;
    this.skyMesh.visible = false;
    this.viewmodel.root.visible = false;
    this.rabbitAuraMesh.visible = false;
    this.ghostRig.visible = false;
    this.vfx.setShadowPassHidden(true);

    const savedNonCasters: boolean[] = [];
    for (let i = 0; i < this.worldProps.nonCasters.length; i++) {
      const obj = this.worldProps.nonCasters[i];
      savedNonCasters.push(obj.visible);
      obj.visible = false;
    }

    const savedPlayerShadows: boolean[] = [];
    const savedPlayerShields: boolean[] = [];
    const savedPlayerJets: boolean[] = [];
    const savedPlayerDj: boolean[] = [];
    const playerList = Array.from(this.playerRigs.values());
    for (let i = 0; i < playerList.length; i++) {
      const rig = playerList[i];
      savedPlayerShadows.push(rig.contactShadow.visible);
      savedPlayerShields.push(rig.shieldShell.visible);
      savedPlayerJets.push(rig.jetFlame.visible);
      savedPlayerDj.push(rig.downjetFlame.visible);
      rig.contactShadow.visible = false;
      rig.shieldShell.visible = false;
      rig.jetFlame.visible = false;
      rig.downjetFlame.visible = false;
    }

    const savedVehShadows: boolean[] = [];
    const savedVehThrust: boolean[] = [];
    const vehList = Array.from(this.vehicleMeshes.values());
    for (let i = 0; i < vehList.length; i++) {
      savedVehShadows.push(vehList[i].contactShadow.visible);
      savedVehThrust.push(vehList[i].thrusterGlow.visible);
      vehList[i].contactShadow.visible = false;
      vehList[i].thrusterGlow.visible = false;
    }

    const savedFlags: boolean[] = [this.flagMeshes[0].visible, this.flagMeshes[1].visible];
    const savedRabbitFlag = this.rabbitFlagMesh.visible;
    this.flagMeshes[0].visible = false;
    this.flagMeshes[1].visible = false;
    this.rabbitFlagMesh.visible = false;
    const savedNuggets: boolean[] = [];
    const nuggetList = Array.from(this.nuggetMeshes.values());
    for (let i = 0; i < nuggetList.length; i++) {
      savedNuggets.push(nuggetList[i].visible);
      nuggetList[i].visible = false;
    }

    const prevOverride = this.scene.overrideMaterial;
    const prevAutoClear = this.renderer.autoClear;
    this.scene.overrideMaterial = this.shadowDepthMat;
    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.shadowTarget);
    this.renderer.clear();
    this.renderer.render(this.scene, this.shadowCamera);
    this.scene.overrideMaterial = prevOverride;
    this.renderer.autoClear = prevAutoClear;

    // Restore visibility cleanly
    this.skyMesh.visible = savedSky;
    this.viewmodel.root.visible = savedVm;
    this.rabbitAuraMesh.visible = savedRabbitAura;
    this.ghostRig.visible = savedGhost;
    this.vfx.setShadowPassHidden(false);
    for (let i = 0; i < this.worldProps.nonCasters.length; i++) {
      this.worldProps.nonCasters[i].visible = savedNonCasters[i];
    }
    for (let i = 0; i < playerList.length; i++) {
      const rig = playerList[i];
      rig.contactShadow.visible = savedPlayerShadows[i];
      rig.shieldShell.visible = savedPlayerShields[i];
      rig.jetFlame.visible = savedPlayerJets[i];
      rig.downjetFlame.visible = savedPlayerDj[i];
    }
    for (let i = 0; i < vehList.length; i++) {
      vehList[i].contactShadow.visible = savedVehShadows[i];
      vehList[i].thrusterGlow.visible = savedVehThrust[i];
    }
    this.flagMeshes[0].visible = savedFlags[0];
    this.flagMeshes[1].visible = savedFlags[1];
    this.rabbitFlagMesh.visible = savedRabbitFlag;
    for (let i = 0; i < nuggetList.length; i++) {
      nuggetList[i].visible = savedNuggets[i];
    }

    BIOME_ENV_UNIFORMS.uShadowMap.value = this.shadowTarget.texture;
    BIOME_ENV_UNIFORMS.uShadowEnabled.value = 1.0;
  }

  private runBloomAndComposite(speedKmh: number, downjetting: boolean): void {
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setScissorTest(false);

    // Pass 1: Extract glowing highlights (sceneTarget -> bloomTargetA @ 1/4 res)
    this.bloomExtractMat.uniforms.tDiffuse.value = this.sceneTarget.texture;
    this.bloomQuad.material = this.bloomExtractMat;
    this.renderer.setRenderTarget(this.bloomTargetA);
    this.renderer.render(this.bloomScene, this.postCamera);

    // Pass 2: Kawase blur downsample (bloomTargetA -> bloomTargetB @ 1/8 res)
    this.kawaseBlurMat.uniforms.tDiffuse.value = this.bloomTargetA.texture;
    this.kawaseBlurMat.uniforms.uTexelSize.value.set(
      1 / Math.max(1, this.bloomTargetA.width),
      1 / Math.max(1, this.bloomTargetA.height),
    );
    this.kawaseBlurMat.uniforms.uOffset.value = 1.5;
    this.bloomQuad.material = this.kawaseBlurMat;
    this.renderer.setRenderTarget(this.bloomTargetB);
    this.renderer.render(this.bloomScene, this.postCamera);

    // Pass 3: Kawase blur upsample (bloomTargetB -> bloomTargetC @ 1/4 res)
    this.kawaseBlurMat.uniforms.tDiffuse.value = this.bloomTargetB.texture;
    this.kawaseBlurMat.uniforms.uTexelSize.value.set(
      1 / Math.max(1, this.bloomTargetB.width),
      1 / Math.max(1, this.bloomTargetB.height),
    );
    this.kawaseBlurMat.uniforms.uOffset.value = 2.5;
    this.bloomQuad.material = this.kawaseBlurMat;
    this.renderer.setRenderTarget(this.bloomTargetC);
    this.renderer.render(this.bloomScene, this.postCamera);

    // Final screen composite: Scene + Bloom + Speedlines + ACES Filmic
    const u = this.compositeMat.uniforms;
    u.tScene.value = this.sceneTarget.texture;
    u.tBloom.value = this.bloomTargetC.texture;
    u.uSpeedIntensity.value = clamp((speedKmh - 140) / 140, 0, 1);
    u.uTime.value = this.elapsedSec;
    u.uDownjetTint.value = downjetting ? Math.max(this.downjetTint, 0.65) : this.downjetTint;

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
    this.renderer.autoClear = prevAutoClear;
  }

  render(
    world: GameWorld,
    dt: number,
    smoothOffset?: { x: number; y: number; z: number },
    zoomLevel: 1 | 2 | 4 = 1,
  ): void {
    if (this.contextLost) return;
    this.elapsedSec += dt;
    this.skyMat.uniforms.uTime.value = this.elapsedSec;
    this.terrainMat.uniforms.uTime.value = this.elapsedSec;

    // Animate architectural props (rotating base radar dishes & glowing slalom/pedestal holo rings)
    for (let i = 0; i < this.worldProps.radarDishes.length; i++) {
      this.worldProps.radarDishes[i].rotation.y += dt * (0.55 + (i % 2) * 0.25);
    }
    for (let i = 0; i < this.worldProps.holoRings.length; i++) {
      this.worldProps.holoRings[i].rotation.y += dt * 1.15;
    }

    const human = world.getHuman();
    const armor = ARMOR_CLASSES[human.armorClass];
    const speedKmh = len3(human.vel.x, human.vel.y, human.vel.z) * MS_TO_KMH;
    this.downjetTint += ((human.downjetting ? 1 : 0) - this.downjetTint) * Math.min(1, dt * 8);

    // Physical landing compression spring + trauma shake decay
    if (!this.wasHumanGrounded && human.grounded && this.prevHumanVelY < -7.5) {
      const impact = clamp((-this.prevHumanVelY - 7.5) / 36, 0.15, 1.0);
      this.camLandingDipVel -= impact * 2.4;
      this.camTrauma = Math.min(1, this.camTrauma + impact * 0.14);
    }
    this.wasHumanGrounded = human.grounded;
    this.prevHumanVelY = human.vel.y;

    const springK = 140;
    const damp = 18;
    this.camLandingDipVel += (-springK * this.camLandingDip - damp * this.camLandingDipVel) * dt;
    this.camLandingDip = clamp(this.camLandingDip + this.camLandingDipVel * dt, -0.24, 0.04);
    this.camTrauma = Math.max(0, this.camTrauma - dt * 1.65);

    // 1. Speed-reactive FOV & 2x/4x optical zoom (respects prefers-reduced-motion)
    const baseFov = this.reducedMotion ? 92 : 90 + clamp((speedKmh - 55) / 12.5, 0, 20);
    const activeZoom: 1 | 2 | 4 =
      this.thirdPerson || !human.alive || human.vehicleId != null ? 1 : zoomLevel;
    const targetFov = activeZoom === 4 ? 24 : activeZoom === 2 ? 46 : baseFov;
    const fovRate = activeZoom > 1 ? 16 : 8;
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * fovRate);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // 2. Camera positioning: Vehicle Chase Flight Cam OR 3rd-Person OR 1st-Person Ski-Carve Cam!
    const dipY = this.reducedMotion ? 0 : this.camLandingDip;
    const eyeX = human.pos.x + (smoothOffset?.x ?? 0);
    const eyeY = human.pos.y + armor.eyeHeight + (smoothOffset?.y ?? 0) + dipY;
    const eyeZ = human.pos.z + (smoothOffset?.z ?? 0);
    const drivenVehicle =
      human.vehicleId != null
        ? world.vehicles.find((vh) => vh.id === human.vehicleId && vh.alive)
        : undefined;

    const shakeMag = this.reducedMotion ? 0 : this.camTrauma * this.camTrauma * 0.018;
    const shakePitch = shakeMag * Math.sin(this.elapsedSec * 51.3);
    const shakeYaw = shakeMag * Math.cos(this.elapsedSec * 43.7);
    const shakeRoll = shakeMag * 0.65 * Math.sin(this.elapsedSec * 61.1);

    if (drivenVehicle) {
      this.killCamActive = false;
      const look = forwardFromYawPitch(drivenVehicle.yaw, drivenVehicle.pitch);
      const camDist = drivenVehicle.kind === 'grav_cycle' ? 9.5 : 13.5;
      const liftY = drivenVehicle.kind === 'shrike' ? 3.2 : 4.2;
      const cx = drivenVehicle.pos.x - look.x * camDist;
      const cz = drivenVehicle.pos.z - look.z * camDist;
      const minGround = world.map.heightAt(cx, cz) + 1.8;
      const cy = Math.max(minGround, drivenVehicle.pos.y + liftY - look.y * camDist * 0.65);
      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(
        drivenVehicle.pos.x + look.x * 26,
        drivenVehicle.pos.y + 1.0 + look.y * 26,
        drivenVehicle.pos.z + look.z * 26,
      );
      this.viewmodel.root.visible = false;
    } else if (!human.alive) {
      // Smooth 3-second Killer Follow-Cam orbiting behind attacker (or pulling back around corpse)
      const killer =
        human.lastKilledBy != null && human.lastKilledBy !== human.id
          ? world.getPlayerById(human.lastKilledBy)
          : undefined;
      const focusTarget = killer?.alive ? killer : human;
      const lookYaw = killer?.alive ? killer.yaw : this.elapsedSec * 0.45 + human.yaw;
      const backX = Math.sin(lookYaw) * 9.5;
      const backZ = Math.cos(lookYaw) * 9.5;
      const desiredX = focusTarget.pos.x + backX;
      const desiredZ = focusTarget.pos.z + backZ;
      const desiredY = Math.max(
        world.map.heightAt(desiredX, desiredZ) + 2.4,
        focusTarget.pos.y + 4.4,
      );
      if (!this.killCamActive) {
        this.killCamPos.set(desiredX, desiredY, desiredZ);
        this.killCamActive = true;
      } else {
        const kLerp = Math.min(1, dt * 5.2);
        this.killCamPos.x += (desiredX - this.killCamPos.x) * kLerp;
        this.killCamPos.y += (desiredY - this.killCamPos.y) * kLerp;
        this.killCamPos.z += (desiredZ - this.killCamPos.z) * kLerp;
      }
      this.camera.position.copy(this.killCamPos);
      this.camera.lookAt(focusTarget.pos.x, focusTarget.pos.y + 1.5, focusTarget.pos.z);
      this.viewmodel.root.visible = false;
    } else if (this.thirdPerson) {
      this.killCamActive = false;
      const look = forwardFromYawPitch(human.yaw, human.pitch);
      const camDist = 6.6;
      const cx = eyeX - look.x * camDist;
      const cz = eyeZ - look.z * camDist;
      const minGround = world.map.heightAt(cx, cz) + 1.3;
      const cy = Math.max(minGround, eyeY + 1.5 - look.y * camDist);
      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(eyeX + look.x * 18, eyeY + look.y * 18, eyeZ + look.z * 18);
      this.viewmodel.root.visible = false;
    } else {
      this.killCamActive = false;
      const basis = horizontalBasis(human.yaw);
      const latSpeed = human.vel.x * basis.rightX + human.vel.z * basis.rightZ;
      const targetRoll =
        this.reducedMotion || !human.skiing ? 0 : clamp(-latSpeed * 0.0016, -0.075, 0.075);
      this.cameraRoll += (targetRoll - this.cameraRoll) * Math.min(1, dt * 7);

      this.camera.position.set(eyeX, eyeY, eyeZ);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.y = human.yaw + shakeYaw;
      this.camera.rotation.x = human.pitch + shakePitch;
      this.camera.rotation.z = this.cameraRoll + shakeRoll;

      // Animate distinct sculpted first-person weapon viewmodel (hidden cleanly at 4x optical zoom!)
      this.viewmodel.root.visible = activeZoom < 4;
      const activeId = human.weapons[human.activeSlot];
      if (activeId !== this.lastWeaponId) {
        if (this.lastWeaponId !== null) this.vmSwapAnim = 1.0;
        this.lastWeaponId = activeId;
      }
      this.vmSwapAnim = Math.max(0, this.vmSwapAnim - dt * 4.6);

      const activeSpec = WEAPONS[activeId];
      syncViewmodelWeaponStyle(
        this.viewmodel,
        activeId,
        activeSpec.colorHex,
        human.fireCooldown > 0.08 && activeSpec.discShape,
        activeSpec.fireIntervalSec > 0
          ? clamp(human.fireCooldown / activeSpec.fireIntervalSec, 0, 1)
          : 0,
      );

      this.viewmodel.spinDisc.rotation.y += dt * 16;
      this.viewmodel.spinDiscHalo.rotation.z -= dt * 8;
      if (activeId === 'chaingun' && human.fireCooldown > 0) {
        this.viewmodel.chainBarrels.rotation.z += dt * 32;
      }

      this.vmRecoil = Math.max(0, this.vmRecoil - dt * 5.6);
      this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);
      this.viewmodel.muzzleFlash.visible = this.muzzleFlashTimer > 0 && activeZoom < 4;
      if (this.muzzleFlashTimer > 0) {
        const s = 0.7 + (this.muzzleFlashTimer / 0.065) * 0.9;
        this.viewmodel.muzzleFlash.scale.setScalar(s);
        this.viewmodel.muzzleFlash.rotation.z += dt * 30;
        this.viewmodel.muzzleLight.intensity = (this.muzzleFlashTimer / 0.065) * 3.8;
      } else {
        this.viewmodel.muzzleLight.intensity = 0;
      }

      const bob = human.grounded && !human.skiing ? Math.sin(world.timeSec * 10) * 0.011 : 0;
      const swayX = clamp(-latSpeed * 0.0012, -0.032, 0.032);
      const swayY = clamp(-human.vel.y * 0.0014, -0.028, 0.028);
      const zoomShift = activeZoom === 2 ? -0.1 : 0;
      this.viewmodel.root.position.set(
        0.38 + swayX + zoomShift,
        -0.18 + bob + swayY - this.vmSwapAnim * 0.14 + dipY * 0.25,
        -0.46 + this.vmRecoil * 0.06,
      );
      this.viewmodel.root.rotation.set(
        0.05 + this.vmRecoil * 0.11 - this.vmSwapAnim * 0.32,
        0.14,
        -0.12 - this.cameraRoll * 0.5,
      );
    }

    // 3. Sync Articulated Exo-Suit Player Rigs & Natural Ground Contact Shadows
    const activePlayerIds = new Set<number>();
    for (const p of world.players) {
      activePlayerIds.add(p.id);
      let rig = this.playerRigs.get(p.id);
      if (!rig || rig.armorClass !== p.armorClass || rig.team !== p.team) {
        if (rig) {
          this.scene.remove(rig.group, rig.contactShadow);
        }
        rig = buildPlayerVisualRig(p);
        this.scene.add(rig.group, rig.contactShadow);
        this.playerRigs.set(p.id, rig);
      }

      const showMesh = p.alive && p.vehicleId == null && (p.id !== human.id || this.thirdPerson);
      rig.group.visible = showMesh;
      if (showMesh) {
        rig.group.position.set(p.pos.x, p.pos.y, p.pos.z);
        rig.group.rotation.y = p.yaw;
        rig.jetFlame.visible = p.jetting;
        rig.downjetFlame.visible = p.downjetting;
        rig.shieldShell.visible = p.shieldActive;
        rig.skiGlowL.visible = p.skiing;
        rig.skiGlowR.visible = p.skiing;
        animatePlayerRig(rig, p, dt, world.timeSec);

        // Ground contact shadow snapped flush to slope normal directly beneath the player
        const gY = world.map.heightAt(p.pos.x, p.pos.z);
        const alt = Math.max(0, p.pos.y - gY);
        const gNorm = world.map.normalAt(p.pos.x, p.pos.z);
        this.tmpSurfNorm.set(gNorm.x, gNorm.y, gNorm.z).normalize();
        this.tmpAlignQuat.setFromUnitVectors(this.upVec, this.tmpSurfNorm);

        rig.contactShadow.visible = alt < 48;
        if (rig.contactShadow.visible) {
          rig.contactShadow.position.set(
            p.pos.x + gNorm.x * 0.14,
            gY + gNorm.y * 0.14,
            p.pos.z + gNorm.z * 0.14,
          );
          rig.contactShadow.quaternion.copy(this.tmpAlignQuat).multiply(this.flatGroundQuat);
          const shScale = clamp(1.0 + alt * 0.04, 1.0, 2.4);
          rig.contactShadow.scale.setScalar(shScale);
          (rig.contactShadow.material as THREE.MeshBasicMaterial).opacity = clamp(
            0.84 - alt * 0.016,
            0.14,
            0.84,
          );
        }
      } else {
        rig.contactShadow.visible = false;
      }
    }
    for (const [id, rig] of this.playerRigs) {
      if (!activePlayerIds.has(id)) {
        this.scene.remove(rig.group, rig.contactShadow);
        this.playerRigs.delete(id);
      }
    }

    // 4. Sync Luminous Projectiles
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
        mesh.rotation.y += dt * 24;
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
        mesh.rotation.y = world.timeSec * 1.9 + dr.phase;
      }
    }
    for (const [id, mesh] of this.droneMeshes) {
      if (!activeDroneIds.has(id)) {
        this.scene.remove(mesh);
        this.droneMeshes.delete(id);
      }
    }

    // 5.2 Sync Collectible Ammo/Health Nuggets (spinning emerald-gold octahedron + halo ring!)
    const activeNuggetIds = new Set<number>();
    for (let i = 0; i < world.nuggets.length; i++) {
      const n = world.nuggets[i];
      activeNuggetIds.add(n.id);
      let g = this.nuggetMeshes.get(n.id);
      if (!g) {
        g = new THREE.Group();
        const core = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.62, 0),
          new THREE.MeshBasicMaterial({ color: 0x4dff9b }),
        );
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.95, 0.08, 6, 16),
          new THREE.MeshBasicMaterial({
            color: 0xffd147,
            transparent: true,
            opacity: 0.85,
          }),
        );
        ring.rotation.x = Math.PI / 2;
        g.add(core, ring);
        this.scene.add(g);
        this.nuggetMeshes.set(n.id, g);
      }
      g.position.set(n.pos.x, n.pos.y + Math.sin(world.timeSec * 5 + n.id) * 0.22, n.pos.z);
      g.rotation.y = world.timeSec * 2.6 + n.id;
    }
    for (const [id, g] of this.nuggetMeshes) {
      if (!activeNuggetIds.has(id)) {
        this.scene.remove(g);
        this.disposeObjectTree(g);
        this.nuggetMeshes.delete(id);
      }
    }

    // 5.5 Sync Sculpted Tribes 2 Base Infrastructure (Generators, Turrets, Sensors, Inventory & Vehicle Pads)
    const activeBaseIds = new Set<number>();
    for (const obj of world.baseObjects) {
      activeBaseIds.add(obj.id);
      let vis = this.baseObjMeshes.get(obj.id);
      if (!vis) {
        vis = buildBaseObjectVisual(obj);
        this.scene.add(vis.group);
        this.baseObjMeshes.set(obj.id, vis);
      }
      vis.group.position.set(obj.pos.x, obj.pos.y, obj.pos.z);
      vis.glowMat.color.setHex(obj.powered ? vis.activeColor : 0x33161c);
      if (vis.coreMesh) {
        const pulse = obj.powered ? 0.92 + Math.sin(world.timeSec * 5 + obj.id) * 0.08 : 0.35;
        vis.coreMesh.scale.set(pulse, 1, pulse);
      }
      if (vis.turretHead) {
        vis.turretHead.rotation.y = obj.yaw;
        vis.turretHead.rotation.x = obj.pitch;
      }
      if (vis.radarDish) {
        vis.radarDish.rotation.y = obj.yaw;
      }
    }
    for (const [id, vis] of this.baseObjMeshes) {
      if (!activeBaseIds.has(id)) {
        this.scene.remove(vis.group);
        this.disposeObjectTree(vis.group);
        this.baseObjMeshes.delete(id);
      }
    }

    // 5.6 Sync Sculpted Tribes 2 Vehicles (Grav Cycle, Shrike VTOL, Beowulf Tank) + Ground Shadows
    const activeVehIds = new Set<number>();
    for (const v of world.vehicles) {
      activeVehIds.add(v.id);
      let vis = this.vehicleMeshes.get(v.id);
      if (!vis) {
        vis = buildVehicleVisual(v);
        this.scene.add(vis.group, vis.contactShadow);
        this.vehicleMeshes.set(v.id, vis);
      }
      vis.group.visible = v.alive;
      if (v.alive) {
        vis.group.position.set(v.pos.x, v.pos.y, v.pos.z);
        vis.group.rotation.order = 'YXZ';
        vis.group.rotation.y = v.yaw;
        vis.group.rotation.x = v.kind === 'shrike' ? v.pitch * 0.65 : 0;
        vis.group.rotation.z = v.roll;
        const vSpd = len3(v.vel.x, v.vel.y, v.vel.z);
        vis.thrusterGlow.visible = v.driverId !== null;
        if (v.driverId !== null) {
          const thrustScale = 0.75 + clamp(vSpd / 55, 0, 1.2) + Math.sin(world.timeSec * 40) * 0.12;
          vis.thrusterGlow.scale.set(1, 1, thrustScale);
        }
        if (vis.turretHead) {
          vis.turretHead.rotation.x = clamp(v.pitch, -0.35, 0.75);
        }

        const vgY = world.map.heightAt(v.pos.x, v.pos.z);
        const vAlt = Math.max(0, v.pos.y - vgY);
        vis.contactShadow.visible = vAlt < 85;
        if (vis.contactShadow.visible) {
          const gn = world.map.normalAt(v.pos.x, v.pos.z);
          this.tmpSurfNorm.set(gn.x, gn.y, gn.z).normalize();
          this.tmpAlignQuat.setFromUnitVectors(this.upVec, this.tmpSurfNorm);
          vis.contactShadow.position.set(
            v.pos.x + gn.x * 0.16,
            vgY + gn.y * 0.16,
            v.pos.z + gn.z * 0.16,
          );
          vis.contactShadow.quaternion.copy(this.tmpAlignQuat).multiply(this.flatGroundQuat);
          vis.contactShadow.scale.setScalar(clamp(1.0 + vAlt * 0.03, 1.0, 2.8));
          (vis.contactShadow.material as THREE.MeshBasicMaterial).opacity = clamp(
            0.8 - vAlt * 0.0085,
            0.12,
            0.8,
          );
        }
      } else {
        vis.contactShadow.visible = false;
      }
    }
    for (const [id, vis] of this.vehicleMeshes) {
      if (!activeVehIds.has(id)) {
        this.scene.remove(vis.group, vis.contactShadow);
        this.disposeObjectTree(vis.group);
        vis.contactShadow.geometry.dispose();
        (vis.contactShadow.material as THREE.Material).dispose();
        this.vehicleMeshes.delete(id);
      }
    }

    // 6. Sync CTF / Time Trial Flags + Golden Rabbit Flag & Carrier Halo
    const showTeamFlags = world.config.mode === 'ctf' || world.config.mode === 'timetrial';
    for (let t = 0; t < 2; t++) {
      const f = world.flags[t as TeamId];
      const fm = this.flagMeshes[t as TeamId];
      fm.visible = showTeamFlags;
      fm.position.set(f.pos.x, f.pos.y, f.pos.z);
      fm.rotation.y = world.timeSec * 0.9;
    }

    if (world.config.mode === 'rabbit') {
      const rf = world.flags[1];
      this.rabbitFlagMesh.visible = true;
      this.rabbitFlagMesh.position.set(rf.pos.x, rf.pos.y, rf.pos.z);
      this.rabbitFlagMesh.rotation.y = world.timeSec * 1.8;

      const holder =
        world.rabbitHolderId !== null
          ? world.players.find((pl) => pl.id === world.rabbitHolderId && pl.alive)
          : undefined;
      if (holder && (holder.id !== human.id || this.thirdPerson)) {
        this.rabbitAuraMesh.visible = true;
        this.rabbitAuraMesh.position.set(holder.pos.x, holder.pos.y + 3.2, holder.pos.z);
        this.rabbitAuraMesh.rotation.z = world.timeSec * 2.4;
      } else {
        this.rabbitAuraMesh.visible = false;
      }
    } else {
      this.rabbitFlagMesh.visible = false;
      this.rabbitAuraMesh.visible = false;
    }

    // 7. Emit & update instanced VFX trails, ski sparks, explosions & alpine wind streaks
    this.trailEmitAccum += dt;
    if (this.trailEmitAccum >= 1 / 60) {
      this.trailEmitAccum = Math.min(this.trailEmitAccum - 1 / 60, 0.05);
      this.vfx.emitTrails(world.projectiles, world.players, human.id, this.thirdPerson);
    }
    this.vfx.update(dt, this.camera.position);

    // 8. Directional shadow depth pass -> MSAA scene pass -> 3-pass Kawase Bloom + ACES + Speedlines!
    if (this.fallbackWebglMode) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    } else {
      this.renderShadowPass();
      this.renderer.setRenderTarget(this.sceneTarget);
      this.renderer.render(this.scene, this.camera);
      this.runBloomAndComposite(speedKmh, human.downjetting);
    }
  }

  /**
   * Project an arbitrary 3D world point (e.g. floating Tribes: Ascend damage number) to screen [0..1].
   */
  projectWorldPoint(
    wx: number,
    wy: number,
    wz: number,
  ): { sx: number; sy: number; visible: boolean } {
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this.tmpCamFwd);
    this.tmpToTarget.set(
      wx - this.camera.position.x,
      wy - this.camera.position.y,
      wz - this.camera.position.z,
    );
    if (this.tmpToTarget.dot(this.tmpCamFwd) <= 0.2) {
      return { sx: 0.5, sy: 0.5, visible: false };
    }
    this.tmpProj.set(wx, wy, wz).project(this.camera);
    const visible = Math.abs(this.tmpProj.x) <= 1.05 && Math.abs(this.tmpProj.y) <= 1.05;
    return {
      sx: (this.tmpProj.x + 1) * 0.5,
      sy: (1 - this.tmpProj.y) * 0.5,
      visible,
    };
  }

  /**
   * Project all live enemies, teammates, practice drones, CTF flags, and an optional
   * Spinfusor/projectile ballistic lead pip into crisp 2D screen-space HUD coordinates!
   */
  computeTacticalMarkers(
    world: GameWorld,
    ghostSample?: GhostSample | null,
    ghostLabel?: string | null,
  ): TacticalScreenMarker[] {
    const out: TacticalScreenMarker[] = [];
    const human = world.getHuman();
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this.tmpCamFwd);

    const projectPoint = (
      wx: number,
      wy: number,
      wz: number,
    ): { sx: number; sy: number; offscreen: boolean; edgeAngleRad: number; distM: number } => {
      this.tmpToTarget.set(
        wx - this.camera.position.x,
        wy - this.camera.position.y,
        wz - this.camera.position.z,
      );
      const distM = this.tmpToTarget.length();
      const inFront = this.tmpToTarget.dot(this.tmpCamFwd) > 0.2;

      this.tmpProj.set(wx, wy, wz).project(this.camera);
      let nx = this.tmpProj.x;
      let ny = this.tmpProj.y;

      if (!inFront) {
        nx = -nx;
        ny = -ny;
      }

      const offscreen = !inFront || Math.abs(nx) > 0.94 || Math.abs(ny) > 0.86;
      let cx = nx;
      let cy = ny;
      if (offscreen) {
        const marginX = 0.88;
        const marginY = 0.72;
        if (!inFront) {
          // Point is BEHIND camera -> clamp cleanly to bottom / side edges (never the top scoreboard/accolade area!)
          const sideX =
            Math.abs(nx) < 0.08 ? 0 : Math.sign(nx) * Math.min(marginX, Math.abs(nx) * 1.4);
          cx = sideX;
          cy = -marginY;
        } else {
          const scale = Math.min(
            marginX / Math.max(0.001, Math.abs(nx)),
            marginY / Math.max(0.001, Math.abs(ny)),
          );
          cx = nx * Math.min(1, scale);
          cy = ny * Math.min(1, scale);
        }
      }

      const sx = clamp((cx + 1) * 0.5, 0.08, 0.92);
      const sy = clamp((1 - cy) * 0.5, 0.14, 0.77);
      const edgeAngleRad = Math.atan2(-cy, cx);
      return { sx, sy, offscreen, edgeAngleRad, distM };
    };

    // 1. Players (Enemies = bold red diamonds + offscreen arrows for close threats/carriers; Allies = subtle cyan)
    for (let i = 0; i < world.players.length; i++) {
      const p = world.players[i];
      if (!p.alive || p.id === human.id) continue;
      const isEnemy = world.config.mode === 'rabbit' ? true : p.team !== human.team;
      const isRabbit = world.config.mode === 'rabbit' && p.carryingFlagTeam !== null;
      const proj = projectPoint(p.pos.x, p.pos.y + 3.0, p.pos.z);

      // Show offscreen edge pointer for enemies within 220m OR carrying flag/Rabbit; skip offscreen allies
      const showOffscreen = isEnemy && (p.carryingFlagTeam !== null || proj.distM < 220);
      if (proj.offscreen && !showOffscreen) continue;
      if (!isEnemy && proj.distM > 360) continue;

      out.push({
        id: `p-${p.id}`,
        entityId: p.id,
        kind: isEnemy ? 'enemy' : 'ally',
        label: isRabbit
          ? `★ RABBIT · ${p.handle}`
          : p.carryingFlagTeam !== null
            ? `FLAG · ${p.handle}`
            : p.handle,
        distM: Math.round(proj.distM),
        hp: Math.ceil(p.hp),
        maxHp: p.maxHp,
        hpRatio: clamp(p.hp / Math.max(1, p.maxHp), 0, 1),
        carryingFlag: p.carryingFlagTeam !== null,
        sx: proj.sx,
        sy: proj.sy,
        offscreen: proj.offscreen,
        edgeAngleRad: proj.edgeAngleRad,
      });
    }

    // 2. Practice Drones (Solo Drones mode)
    for (let i = 0; i < world.drones.length; i++) {
      const dr = world.drones[i];
      if (dr.hp <= 0) continue;
      const proj = projectPoint(dr.pos.x, dr.pos.y + dr.radius + 1.2, dr.pos.z);
      if (proj.offscreen && proj.distM > 200) continue;
      out.push({
        id: `dr-${dr.id}`,
        entityId: -dr.id,
        kind: 'drone',
        label: 'DRONE',
        distM: Math.round(proj.distM),
        hp: Math.ceil(dr.hp),
        maxHp: dr.maxHp,
        hpRatio: clamp(dr.hp / Math.max(1, dr.maxHp), 0, 1),
        carryingFlag: false,
        sx: proj.sx,
        sy: proj.sy,
        offscreen: proj.offscreen,
        edgeAngleRad: proj.edgeAngleRad,
      });
    }

    // 2.5 Base Infrastructure & Vehicle Waypoints (Enemy Gen/Turrets + nearby Mountable Vehicles!)
    for (let i = 0; i < world.baseObjects.length; i++) {
      const obj = world.baseObjects[i];
      if (obj.kind === 'vpad') continue;
      const proj = projectPoint(obj.pos.x, obj.pos.y + 5.2, obj.pos.z);
      if (proj.offscreen) continue;
      const isEnemy = obj.team !== human.team;
      if (!isEnemy && obj.kind === 'inventory' && proj.distM < 52) {
        out.push({
          id: `base-${obj.id}`,
          entityId: -(1000 + obj.id),
          kind: 'base',
          label: obj.powered ? 'INVENTORY' : 'INV (OFFLINE)',
          distM: Math.round(proj.distM),
          hp: obj.hp,
          maxHp: obj.maxHp,
          hpRatio: 1,
          carryingFlag: false,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: false,
          edgeAngleRad: 0,
        });
      } else if (obj.kind === 'generator' && (isEnemy ? proj.distM < 190 : proj.distM < 65)) {
        out.push({
          id: `base-${obj.id}`,
          entityId: -(1000 + obj.id),
          kind: isEnemy ? 'enemy' : 'base',
          label: obj.hp > 0 ? obj.label : `${obj.label} [DOWN]`,
          distM: Math.round(proj.distM),
          hp: Math.ceil(obj.hp),
          maxHp: obj.maxHp,
          hpRatio: clamp(obj.hp / Math.max(1, obj.maxHp), 0, 1),
          carryingFlag: false,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: false,
          edgeAngleRad: 0,
        });
      } else if (isEnemy && obj.kind === 'turret' && obj.hp > 0 && proj.distM < 150) {
        out.push({
          id: `base-${obj.id}`,
          entityId: -(1000 + obj.id),
          kind: 'enemy',
          label: obj.label,
          distM: Math.round(proj.distM),
          hp: Math.ceil(obj.hp),
          maxHp: obj.maxHp,
          hpRatio: clamp(obj.hp / Math.max(1, obj.maxHp), 0, 1),
          carryingFlag: false,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: false,
          edgeAngleRad: 0,
        });
      }
    }

    for (let i = 0; i < world.vehicles.length; i++) {
      const v = world.vehicles[i];
      if (!v.alive || v.driverId === human.id) continue;
      const proj = projectPoint(v.pos.x, v.pos.y + 3.2, v.pos.z);
      if (proj.offscreen) continue;
      const isOccupiedEnemy = v.driverId !== null && v.team !== human.team;
      if (isOccupiedEnemy && proj.distM < 260) {
        out.push({
          id: `veh-${v.id}`,
          entityId: -(2000 + v.id),
          kind: 'enemy',
          label: VEHICLE_SPECS[v.kind].name.toUpperCase(),
          distM: Math.round(proj.distM),
          hp: Math.ceil(v.hp),
          maxHp: v.maxHp,
          hpRatio: clamp(v.hp / Math.max(1, v.maxHp), 0, 1),
          carryingFlag: false,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: false,
          edgeAngleRad: 0,
        });
      } else if (v.driverId === null && proj.distM < 46) {
        out.push({
          id: `veh-${v.id}`,
          entityId: -(2000 + v.id),
          kind: 'vehicle',
          label: `[E] ${VEHICLE_SPECS[v.kind].name.toUpperCase()}`,
          distM: Math.round(proj.distM),
          hp: Math.ceil(v.hp),
          maxHp: v.maxHp,
          hpRatio: clamp(v.hp / Math.max(1, v.maxHp), 0, 1),
          carryingFlag: false,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: false,
          edgeAngleRad: 0,
        });
      }
    }

    // 3. CTF / Time Trial / Golden Rabbit Flag Waypoints (team-aware for both DS & BE human peers!)
    if (world.config.mode === 'ctf') {
      for (let t = 0; t < 2; t++) {
        const f = world.flags[t as TeamId];
        const isFriendlyFlag = t === human.team;
        const proj = projectPoint(f.pos.x, f.pos.y + 7.5, f.pos.z);
        out.push({
          id: `flag-${t}`,
          kind: isFriendlyFlag ? 'flag-ds' : 'flag-be',
          label: isFriendlyFlag
            ? f.atHome
              ? 'DEFEND'
              : 'OUR FLAG'
            : f.atHome
              ? 'ENEMY FLAG'
              : 'CARRIER FLAG',
          distM: Math.round(proj.distM),
          hp: 1,
          maxHp: 1,
          hpRatio: 1,
          carryingFlag: f.carrierId !== null,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: proj.offscreen,
          edgeAngleRad: proj.edgeAngleRad,
        });
      }
    } else if (world.config.mode === 'timetrial') {
      const targetIdx: TeamId = human.carryingFlagTeam !== null ? 0 : 1;
      const f = world.flags[targetIdx];
      const proj = projectPoint(f.pos.x, f.pos.y + 8.0, f.pos.z);
      out.push({
        id: `flag-tt-${targetIdx}`,
        kind: targetIdx === 0 ? 'flag-ds' : 'flag-be',
        label: targetIdx === 1 ? 'GRAB ENEMY FLAG' : 'RETURN HOME TO CAP!',
        distM: Math.round(proj.distM),
        hp: 1,
        maxHp: 1,
        hpRatio: 1,
        carryingFlag: targetIdx === 0,
        sx: proj.sx,
        sy: proj.sy,
        offscreen: proj.offscreen,
        edgeAngleRad: proj.edgeAngleRad,
      });

      if (ghostSample) {
        const gp = projectPoint(ghostSample.x, ghostSample.y + 3.0, ghostSample.z);
        if (!gp.offscreen && gp.distM > 5) {
          out.push({
            id: 'tt-ghost',
            kind: 'ghost',
            label: ghostLabel ? `GHOST · ${ghostLabel}` : 'PB GHOST',
            distM: Math.round(gp.distM),
            hp: 1,
            maxHp: 1,
            hpRatio: 1,
            carryingFlag: (ghostSample.flags & 8) !== 0,
            sx: gp.sx,
            sy: gp.sy,
            offscreen: false,
            edgeAngleRad: 0,
          });
        }
      }
    } else if (world.config.mode === 'rabbit') {
      const rf = world.flags[1];
      if (rf.carrierId !== human.id) {
        const proj = projectPoint(rf.pos.x, rf.pos.y + 8.0, rf.pos.z);
        out.push({
          id: 'flag-rabbit',
          kind: 'flag-rabbit',
          label: rf.carrierId !== null ? 'HUNT THE RABBIT' : 'GRAB RABBIT FLAG',
          distM: Math.round(proj.distM),
          hp: 1,
          maxHp: 1,
          hpRatio: 1,
          carryingFlag: rf.carrierId !== null,
          sx: proj.sx,
          sy: proj.sy,
          offscreen: proj.offscreen,
          edgeAngleRad: proj.edgeAngleRad,
        });
      }
    }

    return out;
  }
}
