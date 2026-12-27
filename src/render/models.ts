import * as THREE from 'three';
import type { ArmorClassId, PlayerState, WeaponId } from '../sim/types';
import { createFacetAlloyMaterial } from './shaders';

export interface PlayerVisualRig {
  group: THREE.Group;
  armorClass: ArmorClassId;
  jetFlame: THREE.Group;
  downjetFlame: THREE.Group;
  shieldShell: THREE.Mesh;
  skiGlowL: THREE.Mesh;
  skiGlowR: THREE.Mesh;
  iffSprite: THREE.Sprite;
  iffCanvas: HTMLCanvasElement;
  iffTex: THREE.CanvasTexture;
  lastHpRatio: number;
  lastCarrying: boolean;
}

export interface ViewmodelRig {
  root: THREE.Group;
  spinfusorGroup: THREE.Group;
  chaingunGroup: THREE.Group;
  heavyGroup: THREE.Group;
  spinDisc: THREE.Mesh;
  spinDiscHalo: THREE.Mesh;
  chainBarrels: THREE.Group;
  muzzleFlash: THREE.Mesh;
  muzzleLight: THREE.PointLight;
}

function drawIffBadge(
  canvas: HTMLCanvasElement,
  handle: string,
  team: 0 | 1,
  hpRatio: number,
  carryingFlag: boolean,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const color = team === 0 ? '#38e8ff' : '#ff4066';
  // Crisp directional diamond IFF chevron
  ctx.fillStyle = carryingFlag ? '#44ff99' : color;
  ctx.beginPath();
  ctx.moveTo(128, 56);
  ctx.lineTo(142, 42);
  ctx.lineTo(128, 28);
  ctx.lineTo(114, 42);
  ctx.closePath();
  ctx.fill();

  // Nameplate + HP bar
  ctx.font = 'bold 18px monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#04101d';
  ctx.fillText(handle.slice(0, 14), 129, 21);
  ctx.fillStyle = carryingFlag ? '#7dffb3' : '#eef8ff';
  ctx.fillText(handle.slice(0, 14), 128, 20);

  ctx.fillStyle = 'rgba(4, 16, 29, 0.8)';
  ctx.fillRect(78, 60, 100, 8);
  ctx.fillStyle = hpRatio < 0.3 ? '#ff4066' : color;
  ctx.fillRect(79, 61, Math.round(98 * Math.max(0, Math.min(1, hpRatio))), 6);
}

/**
 * Sculpted Multi-Part Sci-Fi Exo-Suit Armor (Light Pathfinder / Medium Soldier / Heavy Juggernaut)
 * with faceted alloy plating, glowing visors, winged jetpacks, Downjet shoulder thrusters,
 * illuminated hover-ski blades, and crisp 3D IFF chevron + health bars readable at 300m!
 */
export function buildPlayerVisualRig(p: PlayerState): PlayerVisualRig {
  const g = new THREE.Group();
  const isDs = p.team === 0;
  const accentHex = isDs ? 0x00e8ff : 0xff365d;
  const primaryHex = isDs ? 0x1d4368 : 0x6b2033;
  const plateHex = isDs ? 0xb4d5ec : 0xdec2c8;
  const scale = p.armorClass === 'heavy' ? 1.28 : p.armorClass === 'medium' ? 1.08 : 0.94;

  const baseMat = createFacetAlloyMaterial({
    color: primaryHex,
    metallic: 0.45,
    specStrength: 0.55,
  });
  const plateMat = createFacetAlloyMaterial({
    color: plateHex,
    metallic: 0.35,
    specStrength: 0.65,
  });
  const glowMat = new THREE.MeshBasicMaterial({ color: accentHex });

  // Tapered armored torso + chest V-plate
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(0.48 * scale, 0.36 * scale, 0.96 * scale, 6),
    baseMat,
  );
  torso.position.y = 1.28 * scale;
  g.add(torso);

  const chest = new THREE.Mesh(
    new THREE.BoxGeometry(0.86 * scale, 0.56 * scale, 0.56 * scale),
    plateMat,
  );
  chest.position.set(0, 1.44 * scale, -0.08 * scale);
  g.add(chest);

  const coreLight = new THREE.Mesh(new THREE.OctahedronGeometry(0.16 * scale, 0), glowMat);
  coreLight.position.set(0, 1.46 * scale, -0.37 * scale);
  g.add(coreLight);

  // Angled shoulder pauldrons
  const pauldronGeo = new THREE.BoxGeometry(0.42 * scale, 0.34 * scale, 0.58 * scale);
  const pL = new THREE.Mesh(pauldronGeo, plateMat);
  pL.position.set(-0.62 * scale, 1.66 * scale, 0);
  pL.rotation.z = 0.28;
  const pR = pL.clone();
  pR.position.x = 0.62 * scale;
  pR.rotation.z = -0.28;
  g.add(pL, pR);

  // Sleek visor helmet
  const helm = new THREE.Mesh(new THREE.OctahedronGeometry(0.32 * scale, 1), plateMat);
  helm.position.set(0, 2.02 * scale, -0.02);
  g.add(helm);
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.42 * scale, 0.14 * scale, 0.16 * scale),
    glowMat,
  );
  visor.position.set(0, 2.02 * scale, -0.24 * scale);
  g.add(visor);

  // Sculpted winged jetpack
  const jetpack = new THREE.Mesh(
    new THREE.BoxGeometry(0.66 * scale, 0.78 * scale, 0.34 * scale),
    baseMat,
  );
  jetpack.position.set(0, 1.38 * scale, 0.38 * scale);
  g.add(jetpack);

  const wingGeo = new THREE.BoxGeometry(0.72 * scale, 0.16 * scale, 0.28 * scale);
  const wL = new THREE.Mesh(wingGeo, plateMat);
  wL.position.set(-0.56 * scale, 1.56 * scale, 0.44 * scale);
  wL.rotation.z = 0.35;
  const wR = wL.clone();
  wR.position.x = 0.56 * scale;
  wR.rotation.z = -0.35;
  g.add(wL, wR);

  // Articulated legs + glowing hover-ski blades!
  const legGeo = new THREE.BoxGeometry(0.28 * scale, 0.82 * scale, 0.34 * scale);
  const legL = new THREE.Mesh(legGeo, baseMat);
  legL.position.set(-0.24 * scale, 0.46 * scale, 0);
  const legR = legL.clone();
  legR.position.x = 0.24 * scale;
  g.add(legL, legR);

  const skiMat = new THREE.MeshBasicMaterial({ color: 0x6df8ff });
  const skiGeo = new THREE.BoxGeometry(0.26 * scale, 0.1, 0.92 * scale);
  const skiGlowL = new THREE.Mesh(skiGeo, skiMat);
  skiGlowL.position.set(-0.24 * scale, 0.06, -0.1);
  const skiGlowR = skiGlowL.clone();
  skiGlowR.position.x = 0.24 * scale;
  g.add(skiGlowL, skiGlowR);

  // Twin Jetpack exhaust cones
  const jetFlame = new THREE.Group();
  const coneGeo = new THREE.ConeGeometry(0.18 * scale, 1.75, 8);
  const jetMat = new THREE.MeshBasicMaterial({ color: 0x55f6ff, transparent: true, opacity: 0.9 });
  const jL = new THREE.Mesh(coneGeo, jetMat);
  jL.rotation.x = Math.PI;
  jL.position.set(-0.22 * scale, 0.32, 0.44 * scale);
  const jR = jL.clone();
  jR.position.x = 0.22 * scale;
  jetFlame.add(jL, jR);
  jetFlame.visible = false;
  g.add(jetFlame);

  // Twin upward-pointing orange Downjet shoulder thrusters!
  const downjetFlame = new THREE.Group();
  const djMat = new THREE.MeshBasicMaterial({ color: 0xffa629, transparent: true, opacity: 0.92 });
  const djL = new THREE.Mesh(new THREE.ConeGeometry(0.2 * scale, 1.5, 8), djMat);
  djL.position.set(-0.34 * scale, 2.38 * scale, 0.3 * scale);
  const djR = djL.clone();
  djR.position.x = 0.34 * scale;
  downjetFlame.add(djL, djR);
  downjetFlame.visible = false;
  g.add(downjetFlame);

  // Hexagonal Energy Shield shell
  const shieldShell = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.42 * scale, 1),
    new THREE.MeshBasicMaterial({
      color: 0x4df0ff,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
    }),
  );
  shieldShell.position.y = 1.2 * scale;
  shieldShell.visible = false;
  g.add(shieldShell);

  // Floating 3D IFF chevron & HP bar sprite readable across the valley!
  const iffCanvas = document.createElement('canvas');
  iffCanvas.width = 256;
  iffCanvas.height = 80;
  drawIffBadge(iffCanvas, p.handle, p.team, p.hp / p.maxHp, p.carryingFlagTeam !== null);
  const iffTex = new THREE.CanvasTexture(iffCanvas);
  const iffSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: iffTex, transparent: true, depthTest: false }),
  );
  iffSprite.position.set(0, 3.1 * scale, 0);
  iffSprite.scale.set(4.8, 1.5, 1);
  g.add(iffSprite);

  return {
    group: g,
    armorClass: p.armorClass,
    jetFlame,
    downjetFlame,
    shieldShell,
    skiGlowL,
    skiGlowR,
    iffSprite,
    iffCanvas,
    iffTex,
    lastHpRatio: p.hp / p.maxHp,
    lastCarrying: p.carryingFlagTeam !== null,
  };
}

export function updatePlayerIffIfNeeded(rig: PlayerVisualRig, p: PlayerState): void {
  const ratio = p.maxHp > 0 ? Math.round((p.hp / p.maxHp) * 20) / 20 : 0;
  const carrying = p.carryingFlagTeam !== null;
  if (ratio !== rig.lastHpRatio || carrying !== rig.lastCarrying) {
    rig.lastHpRatio = ratio;
    rig.lastCarrying = carrying;
    drawIffBadge(rig.iffCanvas, p.handle, p.team, ratio, carrying);
    rig.iffTex.needsUpdate = true;
  }
}

/**
 * Sculpted First-Person Weapon Viewmodels — angled so the glowing spinning Spinfusor disc
 * & magnetic energy rails shine clearly while sitting 100% above all bottom HUD cards!
 */
export function buildViewmodelRig(): ViewmodelRig {
  const root = new THREE.Group();
  root.position.set(0.36, -0.17, -0.52);
  root.rotation.set(0.05, 0.14, -0.12);

  const titanium = createFacetAlloyMaterial({
    color: 0xa4bed8,
    metallic: 0.42,
    specStrength: 0.78,
    rimStrength: 0.52,
    fogScale: 0,
  });
  const gunmetal = createFacetAlloyMaterial({
    color: 0x3b536e,
    metallic: 0.52,
    specStrength: 0.62,
    rimStrength: 0.38,
    fogScale: 0,
  });
  const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x5ff7ff });
  const amberGlow = new THREE.MeshBasicMaterial({ color: 0xffc845 });
  const greenGlow = new THREE.MeshBasicMaterial({ color: 0x52ff7a });

  // 1. SPINFUSOR: Sculpted chamfered twin-prong plasma launcher with angled glowing spinning disc!
  const spinfusorGroup = new THREE.Group();

  // Chamfered hexagonal breech receiver extending cleanly off bottom-right frame (never clips near plane!)
  const breechGeo = new THREE.CylinderGeometry(0.062, 0.076, 0.34, 6);
  breechGeo.rotateX(Math.PI / 2);
  const body = new THREE.Mesh(breechGeo, gunmetal);
  body.position.set(0, -0.014, 0.11);
  spinfusorGroup.add(body);

  // Angled top cowling shroud + side cooling fins
  const topCowling = new THREE.Mesh(
    new THREE.CylinderGeometry(0.036, 0.052, 0.18, 4).rotateX(Math.PI / 2),
    titanium,
  );
  topCowling.position.set(0, 0.046, 0.02);
  topCowling.rotation.z = Math.PI / 4;
  spinfusorGroup.add(topCowling);

  // Twin glowing energy core bands wrapping the receiver
  for (const zOff of [-0.02, 0.05]) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.007, 6, 12), cyanGlow);
    coil.position.set(0, -0.008, zOff);
    spinfusorGroup.add(coil);
  }

  // Tapered twin accelerator prongs framing the open magnetic bay
  const prongGeo = new THREE.BoxGeometry(0.024, 0.044, 0.31);
  const prongL = new THREE.Mesh(prongGeo, titanium);
  prongL.position.set(-0.078, 0.004, -0.17);
  prongL.rotation.z = 0.24;
  const prongR = new THREE.Mesh(prongGeo, titanium);
  prongR.position.set(0.078, 0.004, -0.17);
  prongR.rotation.z = -0.24;
  spinfusorGroup.add(prongL, prongR);

  // Glowing accelerator rail strips + nose bridge arch
  const railGeo = new THREE.BoxGeometry(0.011, 0.014, 0.3);
  const railL = new THREE.Mesh(railGeo, cyanGlow);
  railL.position.set(-0.062, 0.016, -0.17);
  const railR = railL.clone();
  railR.position.x = 0.062;
  spinfusorGroup.add(railL, railR);

  const underBridge = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.016, 0.14), gunmetal);
  underBridge.position.set(0, -0.032, -0.14);
  spinfusorGroup.add(underBridge);

  // Tilted luminous spinning Spinfusor disc + bright white plasma ring so you SEE it spinning!
  const spinDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.074, 0.074, 0.012, 22), cyanGlow);
  spinDisc.position.set(0, 0.016, -0.175);
  spinDisc.rotation.set(0.18, 0, 0.12);
  const spinDiscHalo = new THREE.Mesh(
    new THREE.TorusGeometry(0.079, 0.009, 8, 22),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }),
  );
  spinDiscHalo.rotation.set(Math.PI / 2 + 0.18, 0, 0.12);
  spinDiscHalo.position.copy(spinDisc.position);
  spinfusorGroup.add(spinDisc, spinDiscHalo);

  // 2. CHAINGUN: Spinning 4-barrel gatling cluster!
  const chaingunGroup = new THREE.Group();
  const cgReceiver = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.24), gunmetal);
  cgReceiver.position.set(0, -0.02, 0.08);
  chaingunGroup.add(cgReceiver);

  const chainBarrels = new THREE.Group();
  chainBarrels.position.set(0, -0.01, -0.16);
  const barrelTube = new THREE.CylinderGeometry(0.014, 0.014, 0.34, 6);
  barrelTube.rotateX(Math.PI / 2);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const b = new THREE.Mesh(barrelTube, titanium);
    b.position.set(Math.cos(a) * 0.034, Math.sin(a) * 0.034, 0);
    chainBarrels.add(b);
  }
  const barrelClamp = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.008, 6, 12), amberGlow);
  barrelClamp.position.z = -0.12;
  chainBarrels.add(barrelClamp);
  chaingunGroup.add(chainBarrels);
  chaingunGroup.visible = false;

  // 3. MORTAR / BOLT / SNIPER heavy cannon
  const heavyGroup = new THREE.Group();
  const hTube = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.078, 0.44, 8).rotateX(Math.PI / 2),
    titanium,
  );
  hTube.position.set(0, 0, -0.06);
  const hRing = new THREE.Mesh(new THREE.TorusGeometry(0.076, 0.012, 6, 12), greenGlow);
  hRing.position.set(0, 0, -0.24);
  heavyGroup.add(hTube, hRing);
  heavyGroup.visible = false;

  // Crisp muzzle flash bloom orb + point light
  const muzzleFlash = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.12, 0),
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
  }
}
