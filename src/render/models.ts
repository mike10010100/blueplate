import * as THREE from 'three';
import { clamp, horizontalBasis, len2 } from '../sim/detMath';
import type { ArmorClassId, PlayerState, WeaponId } from '../sim/types';
import { createFacetAlloyMaterial } from './shaders';

let cachedShadowTex: THREE.CanvasTexture | null = null;

/**
 * Shared 64x64 soft feathered radial contact-shadow decal texture grounding players,
 * vehicles, trees, and base infrastructure cleanly onto slopes.
 */
export function getContactShadowTexture(): THREE.CanvasTexture {
  if (cachedShadowTex) return cachedShadowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
    g.addColorStop(0, 'rgba(6, 14, 28, 0.72)');
    g.addColorStop(0.48, 'rgba(8, 18, 36, 0.42)');
    g.addColorStop(0.78, 'rgba(8, 18, 36, 0.14)');
    g.addColorStop(1, 'rgba(8, 18, 36, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  cachedShadowTex = new THREE.CanvasTexture(c);
  return cachedShadowTex;
}

export interface PlayerVisualRig {
  group: THREE.Group;
  armorClass: ArmorClassId;
  team: number;
  bodyPivot: THREE.Group;
  torsoPivot: THREE.Group;
  headPivot: THREE.Group;
  armLPivot: THREE.Group;
  armRPivot: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  legLPivot: THREE.Group;
  legRPivot: THREE.Group;
  shinLPivot: THREE.Group;
  shinRPivot: THREE.Group;
  jetFlame: THREE.Group;
  downjetFlame: THREE.Group;
  shieldShell: THREE.Mesh;
  skiGlowL: THREE.Mesh;
  skiGlowR: THREE.Mesh;
  contactShadow: THREE.Mesh;
  stridePhase: number;
}

export interface ViewmodelRig {
  root: THREE.Group;
  spinfusorGroup: THREE.Group;
  discSlideGroup: THREE.Group;
  chaingunGroup: THREE.Group;
  boltGroup: THREE.Group;
  boltOrb: THREE.Mesh;
  mortarGroup: THREE.Group;
  mortarCore: THREE.Mesh;
  railGroup: THREE.Group;
  railCoils: THREE.Mesh[];
  spinDisc: THREE.Mesh;
  spinDiscHalo: THREE.Mesh;
  chargeBar: THREE.Mesh;
  chainBarrels: THREE.Group;
  muzzleFlash: THREE.Mesh;
  muzzleLight: THREE.PointLight;
}

/**
 * Articulated Multi-Part Sci-Fi Exo-Suit Armor (Light Pathfinder / Medium Soldier / Heavy Juggernaut)
 * Hinged hips, knees, ankles/skis, torso aim pitch, arms, and flaring jetpack wings.
 */
export function buildPlayerVisualRig(p: PlayerState): PlayerVisualRig {
  const g = new THREE.Group();
  const isDs = p.team === 0;
  const accentHex = isDs ? 0x24eeff : 0xff264c;
  const primaryHex = isDs ? 0x1e446b : 0x201924;
  const plateHex = isDs ? 0xd4eafc : 0xe6294a;
  const rimHex = isDs ? 0x4df4ff : 0xff4c5b;
  const scale = (p.armorClass === 'heavy' ? 1.34 : p.armorClass === 'medium' ? 1.15 : 1.04) * 1.12;

  const baseMat = createFacetAlloyMaterial({
    color: primaryHex,
    metallic: 0.48,
    specStrength: 0.58,
    rimColor: rimHex,
    rimStrength: isDs ? 0.55 : 0.92,
    panelScale: 2.2,
  });
  const plateMat = createFacetAlloyMaterial({
    color: plateHex,
    emissive: isDs ? 0x082238 : 0x520816,
    metallic: 0.36,
    specStrength: 0.72,
    rimColor: rimHex,
    rimStrength: isDs ? 0.62 : 1.05,
    panelScale: 2.4,
  });
  const glowMat = new THREE.MeshBasicMaterial({ color: accentHex });

  // Root lean/bank/crouch pivot at hip height
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.96 * scale;
  g.add(bodyPivot);

  // Pelvis / belt block
  const pelvis = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4 * scale, 0.34 * scale, 0.28 * scale, 6),
    baseMat,
  );
  bodyPivot.add(pelvis);

  // Articulated upper torso pivot (tracks player aim pitch!)
  const torsoPivot = new THREE.Group();
  torsoPivot.position.y = 0.14 * scale;
  bodyPivot.add(torsoPivot);

  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5 * scale, 0.38 * scale, 0.76 * scale, 6),
    baseMat,
  );
  torso.position.y = 0.34 * scale;
  torsoPivot.add(torso);

  const chest = new THREE.Mesh(
    new THREE.BoxGeometry(0.94 * scale, 0.58 * scale, 0.62 * scale),
    plateMat,
  );
  chest.position.set(0, 0.36 * scale, -0.06 * scale);
  torsoPivot.add(chest);

  const coreLight = new THREE.Mesh(new THREE.OctahedronGeometry(0.22 * scale, 0), glowMat);
  coreLight.position.set(0, 0.38 * scale, -0.4 * scale);
  torsoPivot.add(coreLight);

  // Angled shoulder pauldrons with luminous beacons
  const pauldronGeo = new THREE.BoxGeometry(0.46 * scale, 0.38 * scale, 0.62 * scale);
  const pL = new THREE.Mesh(pauldronGeo, plateMat);
  pL.position.set(-0.66 * scale, 0.58 * scale, 0);
  pL.rotation.z = 0.28;
  const pR = pL.clone();
  pR.position.x = 0.66 * scale;
  pR.rotation.z = -0.28;
  torsoPivot.add(pL, pR);

  const shoulderBeaconGeo = new THREE.BoxGeometry(0.48 * scale, 0.1 * scale, 0.66 * scale);
  const bL = new THREE.Mesh(shoulderBeaconGeo, glowMat);
  bL.position.set(-0.66 * scale, 0.78 * scale, 0);
  bL.rotation.z = 0.28;
  const bR = bL.clone();
  bR.position.x = 0.66 * scale;
  bR.rotation.z = -0.28;
  torsoPivot.add(bL, bR);

  // Articulated arms hinged at shoulders
  const armLPivot = new THREE.Group();
  armLPivot.position.set(-0.62 * scale, 0.52 * scale, 0);
  const armGeo = new THREE.BoxGeometry(0.24 * scale, 0.64 * scale, 0.26 * scale);
  const armLMesh = new THREE.Mesh(armGeo, baseMat);
  armLMesh.position.set(0, -0.28 * scale, 0);
  armLPivot.add(armLMesh);
  torsoPivot.add(armLPivot);

  const armRPivot = new THREE.Group();
  armRPivot.position.set(0.62 * scale, 0.52 * scale, 0);
  const armRMesh = new THREE.Mesh(armGeo, baseMat);
  armRMesh.position.set(0, -0.28 * scale, 0);
  const heldGun = new THREE.Mesh(
    new THREE.BoxGeometry(0.22 * scale, 0.22 * scale, 1.18 * scale),
    plateMat,
  );
  heldGun.position.set(0, -0.46 * scale, -0.46 * scale);
  const gunTip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14 * scale, 0.14 * scale, 0.08 * scale, 10),
    glowMat,
  );
  gunTip.position.set(0, -0.44 * scale, -1.04 * scale);
  armRPivot.add(armRMesh, heldGun, gunTip);
  armRPivot.rotation.x = 0.95;
  torsoPivot.add(armRPivot);

  // Articulated head pivot with helmet + wraparound visor
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.88 * scale, -0.02);
  const helm = new THREE.Mesh(new THREE.OctahedronGeometry(0.35 * scale, 1), plateMat);
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.48 * scale, 0.16 * scale, 0.19 * scale),
    glowMat,
  );
  visor.position.set(0, 0.01 * scale, -0.26 * scale);
  headPivot.add(helm, visor);
  torsoPivot.add(headPivot);

  // Sculpted winged jetpack with flaring wings
  const jetpack = new THREE.Mesh(
    new THREE.BoxGeometry(0.7 * scale, 0.8 * scale, 0.36 * scale),
    baseMat,
  );
  jetpack.position.set(0, 0.34 * scale, 0.42 * scale);
  torsoPivot.add(jetpack);

  const nozzleGeo = new THREE.CylinderGeometry(0.13 * scale, 0.19 * scale, 0.3 * scale, 8);
  const nL = new THREE.Mesh(nozzleGeo, plateMat);
  nL.position.set(-0.22 * scale, -0.08 * scale, 0.48 * scale);
  const nR = nL.clone();
  nR.position.x = 0.22 * scale;
  torsoPivot.add(nL, nR);

  const wingGeo = new THREE.BoxGeometry(0.84 * scale, 0.18 * scale, 0.32 * scale);
  const wingL = new THREE.Mesh(wingGeo, plateMat);
  wingL.position.set(-0.62 * scale, 0.54 * scale, 0.48 * scale);
  wingL.rotation.z = 0.35;
  const wingR = new THREE.Mesh(wingGeo, plateMat);
  wingR.position.set(0.62 * scale, 0.54 * scale, 0.48 * scale);
  wingR.rotation.z = -0.35;
  torsoPivot.add(wingL, wingR);

  // Twin Jetpack exhaust cones attached to torsoPivot so flames follow crouch/lean!
  const jetFlame = new THREE.Group();
  const coneGeo = new THREE.ConeGeometry(0.22 * scale, 2.0, 8);
  const jetMat = new THREE.MeshBasicMaterial({
    color: isDs ? 0x55f6ff : 0xff4d36,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const jL = new THREE.Mesh(coneGeo, jetMat);
  jL.rotation.x = Math.PI;
  jL.position.set(-0.22 * scale, -0.95 * scale, 0.48 * scale);
  const jR = jL.clone();
  jR.position.x = 0.22 * scale;
  jetFlame.add(jL, jR);
  jetFlame.visible = false;
  torsoPivot.add(jetFlame);

  // Twin upward-pointing amber Downjet shoulder thrusters
  const downjetFlame = new THREE.Group();
  const djMat = new THREE.MeshBasicMaterial({
    color: 0xffa629,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const djL = new THREE.Mesh(new THREE.ConeGeometry(0.23 * scale, 1.65, 8), djMat);
  djL.position.set(-0.38 * scale, 1.32 * scale, 0.34 * scale);
  const djR = djL.clone();
  djR.position.x = 0.38 * scale;
  downjetFlame.add(djL, djR);
  downjetFlame.visible = false;
  torsoPivot.add(downjetFlame);

  // Articulated legs: hip pivot -> thigh -> knee pivot -> shin + glowing hover-ski blade!
  const thighGeo = new THREE.BoxGeometry(0.28 * scale, 0.46 * scale, 0.32 * scale);
  const shinGeo = new THREE.BoxGeometry(0.24 * scale, 0.44 * scale, 0.28 * scale);
  const skiMat = new THREE.MeshBasicMaterial({ color: isDs ? 0x6df8ff : 0xff4066 });
  const skiGeo = new THREE.BoxGeometry(0.3 * scale, 0.12, 1.06 * scale);

  const buildLeg = (xOff: number) => {
    const legPivot = new THREE.Group();
    legPivot.position.set(xOff * scale, -0.06 * scale, 0);
    const thigh = new THREE.Mesh(thighGeo, baseMat);
    thigh.position.set(0, -0.22 * scale, 0);
    legPivot.add(thigh);

    const shinPivot = new THREE.Group();
    shinPivot.position.set(0, -0.44 * scale, 0);
    const shin = new THREE.Mesh(shinGeo, plateMat);
    shin.position.set(0, -0.22 * scale, 0);
    const skiGlow = new THREE.Mesh(skiGeo, skiMat);
    skiGlow.position.set(0, -0.44 * scale, -0.1);
    shinPivot.add(shin, skiGlow);
    legPivot.add(shinPivot);
    bodyPivot.add(legPivot);
    return { legPivot, shinPivot, skiGlow };
  };

  const legL = buildLeg(-0.26);
  const legR = buildLeg(0.26);

  // Hexagonal Energy Shield shell
  const shieldShell = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.52 * scale, 1),
    new THREE.MeshBasicMaterial({
      color: isDs ? 0x4df0ff : 0xff4066,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
    }),
  );
  shieldShell.position.y = 1.22 * scale;
  shieldShell.visible = false;
  g.add(shieldShell);

  // Soft ground contact shadow disc (positioned in world space directly on terrain under player!)
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(3.2 * scale, 3.2 * scale),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;

  return {
    group: g,
    armorClass: p.armorClass,
    team: p.team,
    bodyPivot,
    torsoPivot,
    headPivot,
    armLPivot,
    armRPivot,
    wingL,
    wingR,
    legLPivot: legL.legPivot,
    legRPivot: legR.legPivot,
    shinLPivot: legL.shinPivot,
    shinRPivot: legR.shinPivot,
    jetFlame,
    downjetFlame,
    shieldShell,
    skiGlowL: legL.skiGlow,
    skiGlowR: legR.skiGlow,
    contactShadow,
    stridePhase: p.id * 1.1,
  };
}

/**
 * Procedural animation blending for skiing crouch tuck, carve banking, foot stride cycle,
 * airborne wing flare, and pitch aim tracking.
 */
export function animatePlayerRig(
  rig: PlayerVisualRig,
  p: PlayerState,
  dt: number,
  timeSec: number,
): void {
  const scale = (p.armorClass === 'heavy' ? 1.34 : p.armorClass === 'medium' ? 1.15 : 1.04) * 1.12;
  const basis = horizontalBasis(p.yaw);
  const fwdSpeed = p.vel.x * basis.fwdX + p.vel.z * basis.fwdZ;
  const latSpeed = p.vel.x * basis.rightX + p.vel.z * basis.rightZ;
  const hSpeed = len2(p.vel.x, p.vel.z);

  let targetBodyY = 0.96 * scale;
  let targetBodyX = 0;
  let targetBodyZ = 0;
  let targetLegLX = 0;
  let targetLegRX = 0;
  let targetShinLX = 0;
  let targetShinRX = 0;
  let targetArmLX = 0.35;
  let targetWingSpread = 0.35;

  if (!p.grounded) {
    // Aerodynamic flight pose: swept-back legs, lean into flight, flaring jetpack wings
    const thrust = p.jetting || p.downjetting ? 1.0 : 0.25;
    targetBodyX = clamp(-fwdSpeed * 0.008, -0.34, 0.16);
    targetBodyZ = clamp(-latSpeed * 0.011, -0.3, 0.3);
    targetLegLX = 0.32 + Math.sin(timeSec * 5 + p.id) * 0.05;
    targetLegRX = 0.26 - Math.sin(timeSec * 5 + p.id) * 0.05;
    targetShinLX = 0.42;
    targetShinRX = 0.46;
    targetArmLX = 0.55;
    targetWingSpread = 0.35 + thrust * 0.35;
  } else if (p.skiing) {
    // Athletic crouched Tribes ski-tuck leaning forward into the slope & banking into carves!
    targetBodyY = 0.78 * scale;
    targetBodyX = -0.24;
    targetBodyZ = clamp(-latSpeed * 0.012, -0.32, 0.32);
    targetLegLX = -0.52;
    targetLegRX = -0.46;
    targetShinLX = 0.72;
    targetShinRX = 0.68;
    targetArmLX = 0.72;
    targetWingSpread = 0.25;
  } else if (hSpeed > 1.2) {
    // Ground running stride cycle scaled smoothly to foot speed
    rig.stridePhase += dt * Math.min(16, 4.5 + hSpeed * 0.62);
    const s = Math.sin(rig.stridePhase);
    const amp = clamp(hSpeed / 12, 0.2, 1.0) * 0.55;
    targetBodyY = (0.96 + Math.abs(Math.cos(rig.stridePhase)) * 0.03) * scale;
    targetBodyX = -0.06;
    targetLegLX = s * amp;
    targetLegRX = -s * amp;
    targetShinLX = Math.max(0, -s * amp * 0.9);
    targetShinRX = Math.max(0, s * amp * 0.9);
    targetArmLX = 0.3 - s * amp * 0.65;
  } else {
    targetBodyY = (0.96 + Math.sin(timeSec * 2.5 + p.id) * 0.014) * scale;
  }

  const blend = Math.min(1, dt * 11);
  rig.bodyPivot.position.y += (targetBodyY - rig.bodyPivot.position.y) * blend;
  rig.bodyPivot.rotation.x += (targetBodyX - rig.bodyPivot.rotation.x) * blend;
  rig.bodyPivot.rotation.z += (targetBodyZ - rig.bodyPivot.rotation.z) * blend;

  rig.legLPivot.rotation.x += (targetLegLX - rig.legLPivot.rotation.x) * blend;
  rig.legRPivot.rotation.x += (targetLegRX - rig.legRPivot.rotation.x) * blend;
  rig.shinLPivot.rotation.x += (targetShinLX - rig.shinLPivot.rotation.x) * blend;
  rig.shinRPivot.rotation.x += (targetShinRX - rig.shinRPivot.rotation.x) * blend;

  rig.armLPivot.rotation.x += (targetArmLX - rig.armLPivot.rotation.x) * blend;
  const targetTorsoPitch = clamp(p.pitch * 0.42, -0.55, 0.55);
  rig.torsoPivot.rotation.x += (targetTorsoPitch - rig.torsoPivot.rotation.x) * blend;
  rig.headPivot.rotation.x += (clamp(p.pitch * 0.45, -0.6, 0.6) - rig.headPivot.rotation.x) * blend;
  rig.armRPivot.rotation.x +=
    (0.95 + clamp(p.pitch * 0.5, -0.65, 0.65) - rig.armRPivot.rotation.x) * blend;

  rig.wingL.rotation.z += (targetWingSpread - rig.wingL.rotation.z) * blend;
  rig.wingR.rotation.z += (-targetWingSpread - rig.wingR.rotation.z) * blend;

  if (p.jetting) {
    rig.jetFlame.scale.y = 0.8 + Math.sin(timeSec * 48 + p.id) * 0.25;
  }
  if (p.downjetting) {
    rig.downjetFlame.scale.y = 0.85 + Math.cos(timeSec * 52 + p.id) * 0.25;
  }
}

/**
 * 5 Distinct Sculpted First-Person Weapon Viewmodels:
 * Spinfusor (with sliding disc chamber reload!), 4-barrel Chaingun, curved twin-fork Bolt Launcher,
 * underslung Fusion Mortar drum cannon, and elongated Phase Rail Rifle!
 */
export function buildViewmodelRig(): ViewmodelRig {
  const root = new THREE.Group();
  root.position.set(0.36, -0.17, -0.52);
  root.rotation.set(0.05, 0.14, -0.12);

  const titanium = createFacetAlloyMaterial({
    color: 0xc2d8ec,
    metallic: 0.48,
    specStrength: 0.86,
    rimColor: 0x9ee8ff,
    rimStrength: 0.62,
    fogScale: 0,
    panelScale: 10.5,
  });
  const gunmetal = createFacetAlloyMaterial({
    color: 0x46607d,
    metallic: 0.56,
    specStrength: 0.68,
    rimColor: 0x72cfff,
    rimStrength: 0.42,
    fogScale: 0,
    panelScale: 8.5,
  });
  const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x5ff7ff });
  const amberGlow = new THREE.MeshBasicMaterial({ color: 0xff9a3d });
  const greenGlow = new THREE.MeshBasicMaterial({ color: 0x52ff7a });
  const violetGlow = new THREE.MeshBasicMaterial({ color: 0xd97aff });

  // 1. SPINFUSOR: Chamfered twin-prong plasma launcher + sliding chamber disc + glowing spine gauge
  const spinfusorGroup = new THREE.Group();

  const breechGeo = new THREE.CylinderGeometry(0.062, 0.078, 0.36, 6);
  breechGeo.rotateX(Math.PI / 2);
  const body = new THREE.Mesh(breechGeo, gunmetal);
  body.position.set(0, -0.014, 0.11);
  spinfusorGroup.add(body);

  const topCowling = new THREE.Mesh(
    new THREE.CylinderGeometry(0.036, 0.054, 0.2, 4).rotateX(Math.PI / 2),
    titanium,
  );
  topCowling.position.set(0, 0.048, 0.02);
  topCowling.rotation.z = Math.PI / 4;
  spinfusorGroup.add(topCowling);

  const chargeBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.018, 0.008, 0.14),
    new THREE.MeshBasicMaterial({ color: 0x5ff7ff }),
  );
  chargeBar.position.set(0, 0.078, 0.03);
  spinfusorGroup.add(chargeBar);

  // Open holographic reflex sight
  const sightPostGeo = new THREE.BoxGeometry(0.007, 0.028, 0.016);
  const spL = new THREE.Mesh(sightPostGeo, titanium);
  spL.position.set(-0.026, 0.078, -0.055);
  spL.rotation.z = 0.22;
  const spR = spL.clone();
  spR.position.x = 0.026;
  spR.rotation.z = -0.22;
  const sightBar = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.004, 0.004), cyanGlow);
  sightBar.position.set(0, 0.088, -0.055);
  spinfusorGroup.add(spL, spR, sightBar);

  for (const zOff of [-0.02, 0.055]) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.007, 6, 14), cyanGlow);
    coil.position.set(0, -0.008, zOff);
    spinfusorGroup.add(coil);
  }

  const prongGeo = new THREE.BoxGeometry(0.024, 0.044, 0.32);
  const prongL = new THREE.Mesh(prongGeo, titanium);
  prongL.position.set(-0.079, 0.004, -0.175);
  prongL.rotation.z = 0.24;
  const prongR = new THREE.Mesh(prongGeo, titanium);
  prongR.position.set(0.079, 0.004, -0.175);
  prongR.rotation.z = -0.24;
  spinfusorGroup.add(prongL, prongR);

  const railGeo = new THREE.BoxGeometry(0.011, 0.014, 0.31);
  const railL = new THREE.Mesh(railGeo, cyanGlow);
  railL.position.set(-0.063, 0.016, -0.175);
  const railR = railL.clone();
  railR.position.x = 0.063;
  spinfusorGroup.add(railL, railR);

  const underBridge = new THREE.Mesh(new THREE.BoxGeometry(0.155, 0.016, 0.16), gunmetal);
  underBridge.position.set(0, -0.032, -0.14);
  spinfusorGroup.add(underBridge);

  // Sliding disc chamber group (slides forward smoothly from breech as reload completes!)
  const discSlideGroup = new THREE.Group();
  discSlideGroup.position.set(0, 0.016, -0.175);
  const spinDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.012, 24), cyanGlow);
  spinDisc.rotation.set(0.18, 0, 0.12);
  const spinDiscHalo = new THREE.Mesh(
    new THREE.TorusGeometry(0.08, 0.009, 8, 24),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
  );
  spinDiscHalo.rotation.set(Math.PI / 2 + 0.18, 0, 0.12);
  discSlideGroup.add(spinDisc, spinDiscHalo);
  spinfusorGroup.add(discSlideGroup);

  // 2. CHAINGUN: Spinning 4-barrel gatling cluster + side ammo drum
  const chaingunGroup = new THREE.Group();
  const cgReceiver = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.11, 0.26), gunmetal);
  cgReceiver.position.set(0, -0.02, 0.08);
  const cgDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.09, 10), titanium);
  cgDrum.rotation.z = Math.PI / 2;
  cgDrum.position.set(-0.08, -0.04, 0.02);
  chaingunGroup.add(cgReceiver, cgDrum);

  const chainBarrels = new THREE.Group();
  chainBarrels.position.set(0, -0.01, -0.16);
  const barrelTube = new THREE.CylinderGeometry(0.014, 0.014, 0.36, 8);
  barrelTube.rotateX(Math.PI / 2);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const b = new THREE.Mesh(barrelTube, titanium);
    b.position.set(Math.cos(a) * 0.034, Math.sin(a) * 0.034, 0);
    chainBarrels.add(b);
  }
  const barrelClamp = new THREE.Mesh(
    new THREE.TorusGeometry(0.044, 0.008, 6, 14),
    new THREE.MeshBasicMaterial({ color: 0xffc845 }),
  );
  barrelClamp.position.z = -0.12;
  chainBarrels.add(barrelClamp);
  chaingunGroup.add(chainBarrels);
  chaingunGroup.visible = false;

  // 3. BOLT LAUNCHER: Aggressive twin curved plasma forks cradling an amber-white energy orb
  const boltGroup = new THREE.Group();
  const boltBody = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.1, 0.28), gunmetal);
  boltBody.position.set(0, -0.018, 0.06);
  boltGroup.add(boltBody);
  for (const sx of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.036, 0.28), titanium);
    arm.position.set(sx * 0.072, 0.008, -0.15);
    arm.rotation.y = sx * -0.18;
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.02, 0.14), amberGlow);
    tip.position.set(sx * 0.056, 0.02, -0.24);
    tip.rotation.y = sx * 0.26;
    boltGroup.add(arm, tip);
  }
  const boltOrb = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.042, 1),
    new THREE.MeshBasicMaterial({ color: 0xffaa44 }),
  );
  boltOrb.position.set(0, 0.016, -0.19);
  boltGroup.add(boltOrb);
  boltGroup.visible = false;

  // 4. FUSION MORTAR: Heavy underslung Juggernaut cannon + glowing green drum + recoil pistons
  const mortarGroup = new THREE.Group();
  const mBarrel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.078, 0.092, 0.44, 10).rotateX(Math.PI / 2),
    gunmetal,
  );
  mBarrel.position.set(0, 0.01, -0.06);
  const mCrown = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.016, 8, 16), titanium);
  mCrown.position.set(0, 0.01, -0.26);
  const mRing = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.011, 6, 16), greenGlow);
  mRing.position.set(0, 0.01, -0.19);
  const mortarCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.056, 0.056, 0.16, 10).rotateZ(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x52ff7a }),
  );
  mortarCore.position.set(-0.02, -0.065, -0.02);
  for (const sx of [-0.085, 0.085]) {
    const piston = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.016, 0.28, 6).rotateX(Math.PI / 2),
      titanium,
    );
    piston.position.set(sx, 0.01, -0.12);
    mortarGroup.add(piston);
  }
  mortarGroup.add(mBarrel, mCrown, mRing, mortarCore);
  mortarGroup.visible = false;

  // 5. PHASE RAIL RIFLE: Sleek long precision railgun with 3 floating violet accelerator coils & optic
  const railGroup = new THREE.Group();
  const rStock = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.09, 0.24), gunmetal);
  rStock.position.set(0, -0.015, 0.12);
  const rBarrel = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.044, 0.56), titanium);
  rBarrel.position.set(0, 0.008, -0.19);
  const rStrip = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.052, 0.48), violetGlow);
  rStrip.position.set(0, 0.01, -0.19);
  const rOptic = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.024, 0.16, 10).rotateX(Math.PI / 2),
    gunmetal,
  );
  rOptic.position.set(0, 0.066, 0.02);
  const railCoils: THREE.Mesh[] = [];
  for (const cz of [-0.08, -0.22, -0.36]) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.007, 6, 12), violetGlow);
    coil.position.set(0, 0.008, cz);
    railCoils.push(coil);
    railGroup.add(coil);
  }
  railGroup.add(rStock, rBarrel, rStrip, rOptic);
  railGroup.visible = false;

  // Crisp muzzle flash bloom orb + dynamic point light
  const muzzleFlash = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.11, 0),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
  );
  muzzleFlash.position.set(0, 0.01, -0.38);
  muzzleFlash.visible = false;

  const muzzleLight = new THREE.PointLight(0x5ff7ff, 0, 14);
  muzzleLight.position.set(0, 0.05, -0.42);

  root.add(
    spinfusorGroup,
    chaingunGroup,
    boltGroup,
    mortarGroup,
    railGroup,
    muzzleFlash,
    muzzleLight,
  );
  return {
    root,
    spinfusorGroup,
    discSlideGroup,
    chaingunGroup,
    boltGroup,
    boltOrb,
    mortarGroup,
    mortarCore,
    railGroup,
    railCoils,
    spinDisc,
    spinDiscHalo,
    chargeBar,
    chainBarrels,
    muzzleFlash,
    muzzleLight,
  };
}

export function syncViewmodelWeaponStyle(
  rig: ViewmodelRig,
  weaponId: WeaponId,
  colorHex: number,
  reloading: boolean,
  cooldownRatio = 0,
): void {
  const isSpinfusor = weaponId.includes('spinfusor');
  const isChain = weaponId === 'chaingun';
  const isBolt = weaponId === 'bolt_launcher';
  const isMortar = weaponId === 'fusion_mortar';
  const isRail = weaponId === 'bxt_sniper';

  rig.spinfusorGroup.visible = isSpinfusor;
  rig.chaingunGroup.visible = isChain;
  rig.boltGroup.visible = isBolt;
  rig.mortarGroup.visible = isMortar;
  rig.railGroup.visible = isRail;

  const chargeFill = Math.max(0.05, 1 - cooldownRatio);

  if (isSpinfusor) {
    // Animate the next spinning disc sliding forward from breech (-0.02) -> muzzle (-0.175)!
    const slideT = reloading ? Math.min(1, chargeFill * 1.15) : 1;
    rig.discSlideGroup.position.z = -0.02 + (-0.175 - -0.02) * slideT;
    rig.discSlideGroup.scale.setScalar(0.55 + slideT * 0.45);
    rig.discSlideGroup.visible = slideT > 0.14;
    (rig.spinDisc.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
    rig.chargeBar.scale.z = chargeFill;
    (rig.chargeBar.material as THREE.MeshBasicMaterial).color.setHex(
      reloading ? 0xffb84d : colorHex,
    );
  } else if (isBolt) {
    rig.boltOrb.scale.setScalar(0.35 + chargeFill * 0.65);
  } else if (isMortar) {
    const pulse = 0.65 + chargeFill * 0.4;
    rig.mortarCore.scale.set(1, pulse, pulse);
  } else if (isRail) {
    for (let i = 0; i < rig.railCoils.length; i++) {
      rig.railCoils[i].scale.setScalar(0.85 + chargeFill * 0.2);
    }
  }
}
