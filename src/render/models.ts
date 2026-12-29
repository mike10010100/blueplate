import * as THREE from 'three';
import type { ArmorClassId, PlayerState, WeaponId } from '../sim/types';
import { createFacetAlloyMaterial } from './shaders';

let cachedShadowTex: THREE.CanvasTexture | null = null;

/**
 * Shared 64x64 soft feathered radial contact-shadow decal texture grounding players,
 * vehicles, trees, and base infrastructure cleanly onto slopes with zero shadow-map lag.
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
  jetFlame: THREE.Group;
  downjetFlame: THREE.Group;
  shieldShell: THREE.Mesh;
  skiGlowL: THREE.Mesh;
  skiGlowR: THREE.Mesh;
  contactShadow: THREE.Mesh;
  dropLine: THREE.Line;
  dropLineAttr: THREE.BufferAttribute;
  dropRing: THREE.Mesh;
}

export interface ViewmodelRig {
  root: THREE.Group;
  spinfusorGroup: THREE.Group;
  chaingunGroup: THREE.Group;
  heavyGroup: THREE.Group;
  spinDisc: THREE.Mesh;
  spinDiscHalo: THREE.Mesh;
  chargeBar: THREE.Mesh;
  chainBarrels: THREE.Group;
  muzzleFlash: THREE.Mesh;
  muzzleLight: THREE.PointLight;
}

/**
 * Sculpted Multi-Part Sci-Fi Exo-Suit Armor (Light Pathfinder / Medium Soldier / Heavy Juggernaut)
 * High-contrast silhouettes with custom team Fresnel rim glow so enemies pop cleanly off
 * alpine snow, canyon sandstone, ocean turquoise, and dark sky alike!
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

  // Tapered armored torso + angled V-carapace chest + glowing core
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5 * scale, 0.36 * scale, 0.98 * scale, 6),
    baseMat,
  );
  torso.position.y = 1.28 * scale;
  g.add(torso);

  const chest = new THREE.Mesh(
    new THREE.BoxGeometry(0.94 * scale, 0.62 * scale, 0.62 * scale),
    plateMat,
  );
  chest.position.set(0, 1.44 * scale, -0.08 * scale);
  g.add(chest);

  const coreLight = new THREE.Mesh(new THREE.OctahedronGeometry(0.24 * scale, 0), glowMat);
  coreLight.position.set(0, 1.46 * scale, -0.42 * scale);
  g.add(coreLight);

  // Bold angled shoulder pauldrons with bright luminous top beacons (unmistakable silhouette!)
  const pauldronGeo = new THREE.BoxGeometry(0.48 * scale, 0.4 * scale, 0.64 * scale);
  const pL = new THREE.Mesh(pauldronGeo, plateMat);
  pL.position.set(-0.68 * scale, 1.7 * scale, 0);
  pL.rotation.z = 0.28;
  const pR = pL.clone();
  pR.position.x = 0.68 * scale;
  pR.rotation.z = -0.28;
  g.add(pL, pR);

  const shoulderBeaconGeo = new THREE.BoxGeometry(0.5 * scale, 0.11 * scale, 0.68 * scale);
  const bL = new THREE.Mesh(shoulderBeaconGeo, glowMat);
  bL.position.set(-0.68 * scale, 1.91 * scale, 0);
  bL.rotation.z = 0.28;
  const bR = bL.clone();
  bR.position.x = 0.68 * scale;
  bR.rotation.z = -0.28;
  g.add(bL, bR);

  // Articulated arms + held Spinfusor weapon on right side so pilots read as armed warriors!
  const armGeo = new THREE.BoxGeometry(0.24 * scale, 0.66 * scale, 0.26 * scale);
  const armL = new THREE.Mesh(armGeo, baseMat);
  armL.position.set(-0.62 * scale, 1.24 * scale, -0.06 * scale);
  armL.rotation.x = 0.35;
  const armR = new THREE.Mesh(armGeo, baseMat);
  armR.position.set(0.62 * scale, 1.24 * scale, -0.18 * scale);
  armR.rotation.x = 0.95;
  g.add(armL, armR);

  const heldGun = new THREE.Mesh(
    new THREE.BoxGeometry(0.22 * scale, 0.22 * scale, 1.22 * scale),
    plateMat,
  );
  heldGun.position.set(0.58 * scale, 1.26 * scale, -0.78 * scale);
  const gunTip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14 * scale, 0.14 * scale, 0.08 * scale, 10),
    glowMat,
  );
  gunTip.position.set(0.58 * scale, 1.28 * scale, -1.28 * scale);
  g.add(heldGun, gunTip);

  // Sleek armored helmet + glowing wraparound visor
  const helm = new THREE.Mesh(new THREE.OctahedronGeometry(0.36 * scale, 1), plateMat);
  helm.position.set(0, 2.06 * scale, -0.02);
  g.add(helm);
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.5 * scale, 0.17 * scale, 0.2 * scale),
    glowMat,
  );
  visor.position.set(0, 2.06 * scale, -0.28 * scale);
  g.add(visor);

  // Sculpted winged jetpack with twin thruster nacelles
  const jetpack = new THREE.Mesh(
    new THREE.BoxGeometry(0.72 * scale, 0.84 * scale, 0.38 * scale),
    baseMat,
  );
  jetpack.position.set(0, 1.4 * scale, 0.42 * scale);
  g.add(jetpack);

  const nozzleGeo = new THREE.CylinderGeometry(0.14 * scale, 0.2 * scale, 0.32 * scale, 8);
  const nL = new THREE.Mesh(nozzleGeo, plateMat);
  nL.position.set(-0.22 * scale, 0.96 * scale, 0.48 * scale);
  const nR = nL.clone();
  nR.position.x = 0.22 * scale;
  g.add(nL, nR);

  const wingGeo = new THREE.BoxGeometry(0.84 * scale, 0.18 * scale, 0.32 * scale);
  const wL = new THREE.Mesh(wingGeo, plateMat);
  wL.position.set(-0.62 * scale, 1.6 * scale, 0.48 * scale);
  wL.rotation.z = 0.35;
  const wR = wL.clone();
  wR.position.x = 0.62 * scale;
  wR.rotation.z = -0.35;
  g.add(wL, wR);

  // Articulated legs + glowing hover-ski blades!
  const legGeo = new THREE.BoxGeometry(0.3 * scale, 0.86 * scale, 0.38 * scale);
  const legL = new THREE.Mesh(legGeo, baseMat);
  legL.position.set(-0.26 * scale, 0.48 * scale, 0);
  const legR = legL.clone();
  legR.position.x = 0.26 * scale;
  g.add(legL, legR);

  const skiMat = new THREE.MeshBasicMaterial({ color: isDs ? 0x6df8ff : 0xff4066 });
  const skiGeo = new THREE.BoxGeometry(0.3 * scale, 0.13, 1.06 * scale);
  const skiGlowL = new THREE.Mesh(skiGeo, skiMat);
  skiGlowL.position.set(-0.26 * scale, 0.08, -0.12);
  const skiGlowR = skiGlowL.clone();
  skiGlowR.position.x = 0.26 * scale;
  g.add(skiGlowL, skiGlowR);

  // Twin Jetpack exhaust cones (team-colored so flying enemies blaze orange-red!)
  const jetFlame = new THREE.Group();
  const coneGeo = new THREE.ConeGeometry(0.22 * scale, 2.1, 8);
  const jetMat = new THREE.MeshBasicMaterial({
    color: isDs ? 0x55f6ff : 0xff4d36,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const jL = new THREE.Mesh(coneGeo, jetMat);
  jL.rotation.x = Math.PI;
  jL.position.set(-0.22 * scale, 0.24, 0.48 * scale);
  const jR = jL.clone();
  jR.position.x = 0.22 * scale;
  jetFlame.add(jL, jR);
  jetFlame.visible = false;
  g.add(jetFlame);

  // Twin upward-pointing amber Downjet shoulder thrusters
  const downjetFlame = new THREE.Group();
  const djMat = new THREE.MeshBasicMaterial({
    color: 0xffa629,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const djL = new THREE.Mesh(new THREE.ConeGeometry(0.24 * scale, 1.7, 8), djMat);
  djL.position.set(-0.38 * scale, 2.45 * scale, 0.34 * scale);
  const djR = djL.clone();
  djR.position.x = 0.38 * scale;
  downjetFlame.add(djL, djR);
  downjetFlame.visible = false;
  g.add(downjetFlame);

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

  // Vertical altitude drop-tether + ground landing ring for airborne enemies (instant height-above-ground perception!)
  const dropLineAttr = new THREE.BufferAttribute(new Float32Array(6), 3);
  dropLineAttr.setUsage(THREE.DynamicDrawUsage);
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute('position', dropLineAttr);
  const dropLine = new THREE.Line(
    dropGeo,
    new THREE.LineBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  dropLine.frustumCulled = false;
  dropLine.visible = false;

  const dropRing = new THREE.Mesh(
    new THREE.RingGeometry(0.9, 1.0, 24),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  dropRing.visible = false;

  return {
    group: g,
    armorClass: p.armorClass,
    team: p.team,
    jetFlame,
    downjetFlame,
    shieldShell,
    skiGlowL,
    skiGlowR,
    contactShadow,
    dropLine,
    dropLineAttr,
    dropRing,
  };
}

/**
 * Sculpted High-Craft First-Person Weapon Viewmodels:
 * Brushed titanium panel seams, glowing holographic rear charge strip, open magnetic rail bay,
 * and crisp specular rim highlights sitting cleanly clear of all bottom HUD cards!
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
  const amberGlow = new THREE.MeshBasicMaterial({ color: 0xffc845 });
  const greenGlow = new THREE.MeshBasicMaterial({ color: 0x52ff7a });

  // 1. SPINFUSOR: Sculpted chamfered twin-prong plasma launcher with glowing spine gauge & reflex sight!
  const spinfusorGroup = new THREE.Group();

  const breechGeo = new THREE.CylinderGeometry(0.062, 0.078, 0.36, 6);
  breechGeo.rotateX(Math.PI / 2);
  const body = new THREE.Mesh(breechGeo, gunmetal);
  body.position.set(0, -0.014, 0.11);
  spinfusorGroup.add(body);

  // Angled top cowling shroud + diegetic rear charge bar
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

  // Holographic open reflex sight wings on top of receiver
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

  // Twin glowing energy core bands wrapping the receiver
  for (const zOff of [-0.02, 0.055]) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.007, 6, 14), cyanGlow);
    coil.position.set(0, -0.008, zOff);
    spinfusorGroup.add(coil);
  }

  // Tapered twin accelerator prongs + side cooling fins framing the magnetic disc bay
  const prongGeo = new THREE.BoxGeometry(0.024, 0.044, 0.32);
  const prongL = new THREE.Mesh(prongGeo, titanium);
  prongL.position.set(-0.079, 0.004, -0.175);
  prongL.rotation.z = 0.24;
  const prongR = new THREE.Mesh(prongGeo, titanium);
  prongR.position.set(0.079, 0.004, -0.175);
  prongR.rotation.z = -0.24;
  spinfusorGroup.add(prongL, prongR);

  // Glowing inner accelerator rails + front bumper tips
  const railGeo = new THREE.BoxGeometry(0.011, 0.014, 0.31);
  const railL = new THREE.Mesh(railGeo, cyanGlow);
  railL.position.set(-0.063, 0.016, -0.175);
  const railR = railL.clone();
  railR.position.x = 0.063;
  spinfusorGroup.add(railL, railR);

  const underBridge = new THREE.Mesh(new THREE.BoxGeometry(0.155, 0.016, 0.16), gunmetal);
  underBridge.position.set(0, -0.032, -0.14);
  spinfusorGroup.add(underBridge);

  // Tilted luminous spinning Spinfusor disc + crisp white plasma ring
  const spinDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.012, 24), cyanGlow);
  spinDisc.position.set(0, 0.016, -0.175);
  spinDisc.rotation.set(0.18, 0, 0.12);
  const spinDiscHalo = new THREE.Mesh(
    new THREE.TorusGeometry(0.08, 0.009, 8, 24),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
  );
  spinDiscHalo.rotation.set(Math.PI / 2 + 0.18, 0, 0.12);
  spinDiscHalo.position.copy(spinDisc.position);
  spinfusorGroup.add(spinDisc, spinDiscHalo);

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
  const barrelClamp = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.008, 6, 14), amberGlow);
  barrelClamp.position.z = -0.12;
  chainBarrels.add(barrelClamp);
  chaingunGroup.add(chainBarrels);
  chaingunGroup.visible = false;

  // 3. MORTAR / BOLT / SNIPER heavy launcher
  const heavyGroup = new THREE.Group();
  const hTube = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.08, 0.46, 8).rotateX(Math.PI / 2),
    titanium,
  );
  hTube.position.set(0, 0, -0.06);
  const hShroud = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.07, 0.24), gunmetal);
  hShroud.position.set(0, -0.03, 0.04);
  const hRing = new THREE.Mesh(new THREE.TorusGeometry(0.076, 0.012, 6, 14), greenGlow);
  hRing.position.set(0, 0, -0.25);
  heavyGroup.add(hTube, hShroud, hRing);
  heavyGroup.visible = false;

  // Crisp muzzle flash bloom orb + dynamic point light
  const muzzleFlash = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.11, 0),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
  );
  muzzleFlash.position.set(0, 0.01, -0.38);
  muzzleFlash.visible = false;

  const muzzleLight = new THREE.PointLight(0x5ff7ff, 0, 14);
  muzzleLight.position.set(0, 0.05, -0.42);

  root.add(spinfusorGroup, chaingunGroup, heavyGroup, muzzleFlash, muzzleLight);
  return {
    root,
    spinfusorGroup,
    chaingunGroup,
    heavyGroup,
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
  rig.spinfusorGroup.visible = isSpinfusor;
  rig.chaingunGroup.visible = isChain;
  rig.heavyGroup.visible = !isSpinfusor && !isChain;

  if (isSpinfusor) {
    rig.spinDisc.visible = !reloading;
    rig.spinDiscHalo.visible = !reloading;
    (rig.spinDisc.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
    const chargeFill = Math.max(0.12, 1 - cooldownRatio);
    rig.chargeBar.scale.z = chargeFill;
    (rig.chargeBar.material as THREE.MeshBasicMaterial).color.setHex(
      reloading ? 0xffb84d : colorHex,
    );
  }
}
