import * as THREE from 'three';
import type { BaseObjectState, VehicleState } from '../sim/types';
import { getContactShadowTexture } from './models';
import { createFacetAlloyMaterial } from './shaders';

export interface BaseObjectVisual {
  group: THREE.Group;
  glowMat: THREE.MeshBasicMaterial;
  activeColor: number;
  turretHead?: THREE.Group;
  radarDish?: THREE.Group;
  coreMesh?: THREE.Mesh;
}

export interface VehicleVisual {
  group: THREE.Group;
  thrusterGlow: THREE.Group;
  turretHead?: THREE.Group;
  contactShadow: THREE.Mesh;
}

/**
 * Builds sculpted sci-fi 3D meshes for Tribes 2 Base Infrastructure:
 * - Generator (pulsing plasma power core inside armored containment cage)
 * - Automated Plasma Turret (yaw/pitch articulated dual-barrel head)
 * - Radar Sensor (sweeping elevated dish)
 * - Inventory Resupply Station (glowing holographic doorway arcs)
 * - Vehicle Launch Pad (wide chevron platform)
 */
export function buildBaseObjectVisual(obj: BaseObjectState): BaseObjectVisual {
  const g = new THREE.Group();
  const isDs = obj.team === 0;
  const activeColor = isDs ? 0x26ecff : 0xff365d;
  const darkMat = createFacetAlloyMaterial({
    color: isDs ? 0x2d4a6b : 0x3a2433,
    metallic: 0.52,
    specStrength: 0.64,
    panelScale: 0.55,
  });
  const lightMat = createFacetAlloyMaterial({
    color: isDs ? 0x8eb4d6 : 0xb55a6d,
    metallic: 0.44,
    specStrength: 0.7,
    panelScale: 0.6,
  });
  const glowMat = new THREE.MeshBasicMaterial({ color: activeColor });

  let turretHead: THREE.Group | undefined;
  let radarDish: THREE.Group | undefined;
  let coreMesh: THREE.Mesh | undefined;

  if (obj.kind === 'generator') {
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.8, 1.4, 8), darkMat);
    plinth.position.y = 0.7;
    g.add(plinth);

    coreMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.45, 5.2, 10), glowMat);
    coreMesh.position.y = 3.8;
    g.add(coreMesh);

    const cap = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.0, 1.2, 8), lightMat);
    cap.position.y = 6.8;
    g.add(cap);

    // 4 armored containment ribs
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.75, 5.8, 1.15), lightMat);
      rib.position.set(Math.cos(a) * 2.4, 3.8, Math.sin(a) * 2.4);
      rib.rotation.y = -a;
      g.add(rib);
    }

    const halo = new THREE.Mesh(new THREE.TorusGeometry(2.55, 0.16, 6, 20), glowMat);
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 4.0;
    g.add(halo);
  } else if (obj.kind === 'turret') {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.3, 2.4, 6), darkMat);
    base.position.y = 1.2;
    g.add(base);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.18, 6, 16), glowMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 2.35;
    g.add(collar);

    turretHead = new THREE.Group();
    turretHead.position.y = 3.2;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.35, 2.4), lightMat);
    turretHead.add(housing);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 0.25), glowMat);
    visor.position.set(0, 0.25, -1.22);
    turretHead.add(visor);
    for (const sx of [-0.6, 0.6]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 2.8, 8), darkMat);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(sx, -0.05, -2.0);
      turretHead.add(barrel);
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.35, 8), glowMat);
      tip.rotation.x = Math.PI / 2;
      tip.position.set(sx, -0.05, -3.35);
      turretHead.add(tip);
    }
    g.add(turretHead);
  } else if (obj.kind === 'sensor') {
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.4, 7.2, 6), darkMat);
    mast.position.y = 3.6;
    g.add(mast);

    radarDish = new THREE.Group();
    radarDish.position.y = 7.6;
    const dish = new THREE.Mesh(
      new THREE.ConeGeometry(3.4, 1.6, 10, 1, true),
      new THREE.MeshBasicMaterial({ color: isDs ? 0x9ed9ff : 0xff9eb0, side: THREE.DoubleSide }),
    );
    dish.rotation.x = Math.PI * 0.36;
    dish.position.z = 0.8;
    const emitter = new THREE.Mesh(new THREE.OctahedronGeometry(0.65, 0), glowMat);
    emitter.position.set(0, 0.4, 1.7);
    radarDish.add(dish, emitter);
    g.add(radarDish);
  } else if (obj.kind === 'inventory') {
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(3.0, 3.5, 0.55, 6), darkMat);
    pad.position.y = 0.28;
    g.add(pad);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.14, 6, 18), glowMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.62;
    g.add(ring);
    for (const sx of [-2.4, 2.4]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.55, 4.2, 0.9), lightMat);
      pillar.position.set(sx, 2.2, 0);
      g.add(pillar);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.25, 3.6, 0.35), glowMat);
      strip.position.set(sx * 0.86, 2.2, 0);
      g.add(strip);
    }
    const header = new THREE.Mesh(new THREE.BoxGeometry(5.5, 0.6, 1.0), darkMat);
    header.position.y = 4.4;
    g.add(header);
  } else {
    // Vehicle Launch Pad
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(6.8, 7.6, 0.7, 8), darkMat);
    deck.position.y = 0.35;
    g.add(deck);
    const trim = new THREE.Mesh(new THREE.TorusGeometry(6.3, 0.22, 6, 24), glowMat);
    trim.rotation.x = Math.PI / 2;
    trim.position.y = 0.75;
    g.add(trim);
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(2.2, 4.6, 3), glowMat);
    arrow.rotation.x = -Math.PI / 2;
    arrow.position.y = 0.82;
    g.add(arrow);
  }

  // Soft ground contact shadow grounding every base structure onto the terrain
  const shadowRad = obj.kind === 'vpad' ? 16.0 : obj.kind === 'generator' ? 9.5 : 6.8;
  const baseShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(shadowRad, shadowRad),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    }),
  );
  baseShadow.rotation.x = -Math.PI / 2;
  baseShadow.position.y = 0.08;
  g.add(baseShadow);

  return { group: g, glowMat, activeColor, turretHead, radarDish, coreMesh };
}

/**
 * Builds sculpted low-poly Tribes 2 Vehicles (Grav Cycle, Shrike VTOL, Beowulf Heavy Hover-Tank)!
 */
export function buildVehicleVisual(v: VehicleState): VehicleVisual {
  const g = new THREE.Group();
  const isDs = v.team === 0;
  const accent = isDs ? 0x26ecff : 0xff365d;
  const hullMat = createFacetAlloyMaterial({
    color: isDs ? 0x2b557d : 0x331f2d,
    metallic: 0.56,
    specStrength: 0.74,
    rimColor: isDs ? 0x52f2ff : 0xff4c66,
    rimStrength: 0.55,
    panelScale: 0.65,
  });
  const plateMat = createFacetAlloyMaterial({
    color: isDs ? 0xd0e8fc : 0xe33052,
    emissive: isDs ? 0x061c30 : 0x450816,
    metallic: 0.4,
    specStrength: 0.76,
    rimColor: isDs ? 0x52f2ff : 0xff4c66,
    rimStrength: 0.65,
    panelScale: 0.75,
  });
  const glowMat = new THREE.MeshBasicMaterial({ color: accent });
  const thrusterGlow = new THREE.Group();
  let turretHead: THREE.Group | undefined;

  if (v.kind === 'grav_cycle') {
    // Sleek aggressive Tribes hoverbike
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.75, 4.2), hullMat);
    g.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.75, 2.0, 4), plateMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.z = -3.0;
    g.add(nose);
    for (const sx of [-0.95, 0.95]) {
      const prong = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.45, 3.0), plateMat);
      prong.position.set(sx, -0.05, -1.1);
      g.add(prong);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 2.8), glowMat);
      strip.position.set(sx * 1.15, -0.05, -1.1);
      g.add(strip);
    }
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.42, 1.3), glowMat);
    canopy.position.set(0, 0.52, -0.5);
    g.add(canopy);
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.55, 2.2, 6),
      new THREE.MeshBasicMaterial({
        color: 0x52f8ff,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    flame.rotation.x = Math.PI / 2;
    flame.position.set(0, 0, 3.1);
    thrusterGlow.add(flame);
    g.add(thrusterGlow);
  } else if (v.kind === 'shrike') {
    // Iconic Tribes 2 Shrike swept-wing VTOL jet fighter!
    const fuselage = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.05, 6.4), hullMat);
    g.add(fuselage);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.1, 2.8, 4), plateMat);
    nose.rotation.x = -Math.PI / 2;
    nose.rotation.z = Math.PI / 4;
    nose.position.z = -4.5;
    g.add(nose);
    const canopy = new THREE.Mesh(new THREE.OctahedronGeometry(0.88, 1), glowMat);
    canopy.scale.set(0.95, 0.55, 1.7);
    canopy.position.set(0, 0.68, -1.1);
    g.add(canopy);

    // Swept delta wings + twin plasma cannon wingtip pods
    for (const sx of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.24, 2.4), plateMat);
      wing.position.set(sx * 2.7, -0.05, 0.35);
      wing.rotation.y = sx * -0.34;
      wing.rotation.z = sx * -0.08;
      g.add(wing);

      const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 3.0, 6), hullMat);
      pod.rotation.x = Math.PI / 2;
      pod.position.set(sx * 4.5, -0.15, -0.1);
      g.add(pod);

      const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.5, 6), glowMat);
      muzzle.rotation.x = Math.PI / 2;
      muzzle.position.set(sx * 4.5, -0.15, -1.7);
      g.add(muzzle);

      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.6, 1.8), plateMat);
      fin.position.set(sx * 1.15, 0.9, 2.3);
      fin.rotation.z = sx * 0.28;
      g.add(fin);

      const burn = new THREE.Mesh(
        new THREE.ConeGeometry(0.42, 2.0, 6),
        new THREE.MeshBasicMaterial({
          color: 0x52ffa0,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      burn.rotation.x = Math.PI / 2;
      burn.position.set(sx * 0.72, 0, 1.05);
      thrusterGlow.add(burn);
    }
    thrusterGlow.position.set(0, 0, 3.05);
    g.add(thrusterGlow);
  } else {
    // Heavy Armored Beowulf Hover-Tank!
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.5, 6.2), hullMat);
    g.add(chassis);
    const glacis = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.9, 2.0), plateMat);
    glacis.position.set(0, 0.2, -3.2);
    glacis.rotation.x = 0.25;
    g.add(glacis);

    for (const sx of [-2.35, 2.35]) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.85, 5.8), plateMat);
      skirt.position.set(sx, -0.3, 0);
      g.add(skirt);
      const glow = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, 5.4), glowMat);
      glow.position.set(sx, -0.78, 0);
      g.add(glow);
    }

    turretHead = new THREE.Group();
    turretHead.position.set(0, 1.25, 0.2);
    const cupola = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.1, 3.0), plateMat);
    turretHead.add(cupola);
    const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 4.8, 8), hullMat);
    cannon.rotation.x = Math.PI / 2;
    cannon.position.set(0, 0.1, -3.2);
    turretHead.add(cannon);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.55, 8), glowMat);
    tip.rotation.x = Math.PI / 2;
    tip.position.set(0, 0.1, -5.6);
    turretHead.add(tip);
    g.add(turretHead);

    const rearGlow = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, 0.55, 0.4),
      new THREE.MeshBasicMaterial({ color: 0xffb84d }),
    );
    rearGlow.position.set(0, 0, 3.2);
    thrusterGlow.add(rearGlow);
    g.add(thrusterGlow);
  }

  const shSize = v.kind === 'grav_cycle' ? 6.2 : v.kind === 'shrike' ? 10.5 : 9.8;
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(shSize, shSize),
    new THREE.MeshBasicMaterial({
      map: getContactShadowTexture(),
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;

  return { group: g, thrusterGlow, turretHead, contactShadow };
}
