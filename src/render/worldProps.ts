import * as THREE from 'three';
import { DetRng } from '../sim/detMath';
import type { MapDefinition, StaticBox } from '../sim/types';
import { createFacetAlloyMaterial } from './shaders';

export interface AnimatedWorldProps {
  radarDishes: THREE.Object3D[];
  holoRings: THREE.Object3D[];
}

/**
 * Build rich architectural sci-fi structures (Diamond Sword & Blood Eagle bases,
 * vaulted Katabatic Spire Arch, octagonal flag stands, radar towers),
 * PLUS instanced snow-dusted alpine pines, faceted glacier boulders, glowing
 * flanking ski-route slalom pylons, and a dramatic 360° mountain skyline ring!
 */
export function buildKatabaticWorldProps(
  scene: THREE.Scene,
  map: MapDefinition,
): AnimatedWorldProps {
  const radarDishes: THREE.Object3D[] = [];
  const holoRings: THREE.Object3D[] = [];

  const alloyDark = createFacetAlloyMaterial({
    color: 0x223347,
    metallic: 0.48,
    specStrength: 0.55,
  });
  const alloyLight = createFacetAlloyMaterial({
    color: 0x627c98,
    metallic: 0.38,
    specStrength: 0.52,
  });
  const alloyMid = createFacetAlloyMaterial({
    color: 0x354b66,
    metallic: 0.42,
    specStrength: 0.48,
  });

  // 1. Sculpted Architectural Structures matching collision AABBs
  for (const s of map.structures) {
    buildSculptedStructure(scene, s, alloyDark, alloyMid, alloyLight, radarDishes, holoRings);
  }

  // 2. Flanking Ski-Route Glowing Guide Pylons (visual landmarks for carving at 260+ km/h!)
  const pylonCoords: Array<[number, number, number]> = [
    [-168, 220, 0x38e8ff],
    [168, 220, 0x38e8ff],
    [-172, 110, 0x38e8ff],
    [172, 110, 0x38e8ff],
    [-172, 0, 0x62f7ff],
    [172, 0, 0x62f7ff],
    [-172, -110, 0xff4d6d],
    [172, -110, 0xff4d6d],
    [-168, -220, 0xff4d6d],
    [168, -220, 0xff4d6d],
    [-62, 185, 0x38e8ff],
    [62, 185, 0x38e8ff],
    [-62, -185, 0xff4d6d],
    [62, -185, 0xff4d6d],
  ];

  const pylonPostGeo = new THREE.CylinderGeometry(0.45, 0.9, 15, 6);
  const pylonHaloGeo = new THREE.TorusGeometry(2.0, 0.18, 6, 16);
  for (const [px, pz, col] of pylonCoords) {
    const py = map.heightAt(px, pz);
    const grp = new THREE.Group();
    grp.position.set(px, py, pz);

    const post = new THREE.Mesh(pylonPostGeo, alloyMid);
    post.position.y = 7.2;
    grp.add(post);

    const beaconMat = new THREE.MeshBasicMaterial({ color: col });
    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(1.15, 0), beaconMat);
    beacon.position.y = 15.8;
    grp.add(beacon);

    const ring = new THREE.Mesh(pylonHaloGeo, beaconMat);
    ring.position.y = 15.8;
    grp.add(ring);
    holoRings.push(ring);

    scene.add(grp);
  }

  // 3. Instanced Snow-Dusted Alpine Pine Trees (220 trees along ridges & flanks -> insane speed parallax!)
  buildInstancedPines(scene, map);

  // 4. Instanced Faceted Glacier Boulders & Ice Crystal Clusters (150 props)
  buildInstancedRocks(scene, map);

  // 5. Distant 360° Ring of Jagged Snow-Capped Alpine Mountain Peaks framing the horizon
  buildDistantMountainRing(scene, map.halfExtent);

  return { radarDishes, holoRings };
}

function buildSculptedStructure(
  scene: THREE.Scene,
  s: StaticBox,
  alloyDark: THREE.Material,
  alloyMid: THREE.Material,
  alloyLight: THREE.Material,
  radarDishes: THREE.Object3D[],
  holoRings: THREE.Object3D[],
): void {
  const cx = (s.minX + s.maxX) * 0.5;
  const cy = (s.minY + s.maxY) * 0.5;
  const cz = (s.minZ + s.maxZ) * 0.5;
  const w = s.maxX - s.minX;
  const h = s.maxY - s.minY;
  const d = s.maxZ - s.minZ;
  const accentCol = s.accentHex ?? 0x38e8ff;
  const glowMat = new THREE.MeshBasicMaterial({ color: accentCol });

  const grp = new THREE.Group();
  grp.position.set(cx, cy, cz);

  if (s.kind === 'stand') {
    // Octagonal sci-fi flag pedestal with pulsing energy rings & 4 corner beacons
    const base = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.52, w * 0.62, h, 8), alloyDark);
    grp.add(base);

    const deck = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.44, w * 0.46, 0.6, 8), alloyLight);
    deck.position.y = h * 0.5 + 0.1;
    grp.add(deck);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(w * 0.36, 0.22, 8, 24), glowMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = h * 0.5 + 0.45;
    grp.add(ring);
    holoRings.push(ring);

    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      const fin = new THREE.Mesh(new THREE.BoxGeometry(1.1, 3.2, 1.1), alloyMid);
      fin.position.set(Math.cos(ang) * w * 0.46, h * 0.5 + 1.1, Math.sin(ang) * w * 0.46);
      grp.add(fin);
      const tip = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.45, 1.25), glowMat);
      tip.position.set(fin.position.x, h * 0.5 + 2.7, fin.position.z);
      grp.add(tip);
    }
  } else if (s.kind === 'tower') {
    // Tapered sci-fi bastion radar tower with glowing conduits, roof crown & rotating radar dish!
    const core = new THREE.Mesh(new THREE.BoxGeometry(w * 0.88, h, d * 0.88), alloyDark);
    grp.add(core);

    const armorShell = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.46, w * 0.66, h * 0.92, 4),
      alloyMid,
    );
    armorShell.rotation.y = Math.PI / 4;
    grp.add(armorShell);

    // Vertical glowing plasma slits on all 4 faces
    const slitA = new THREE.Mesh(new THREE.BoxGeometry(w * 0.94, h * 0.62, 0.7), glowMat);
    const slitB = new THREE.Mesh(new THREE.BoxGeometry(0.7, h * 0.62, d * 0.94), glowMat);
    slitA.position.y = h * 0.08;
    slitB.position.y = h * 0.08;
    grp.add(slitA, slitB);

    const crown = new THREE.Mesh(new THREE.BoxGeometry(w * 1.08, 1.8, d * 1.08), alloyLight);
    crown.position.y = h * 0.5 - 0.6;
    grp.add(crown);

    // Rotating roof radar mast!
    const radarPivot = new THREE.Group();
    radarPivot.position.y = h * 0.5 + 3.2;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.75, 4.5, 6), alloyLight);
    mast.position.y = -1.2;
    const dish = new THREE.Mesh(new THREE.ConeGeometry(3.2, 1.4, 8, 1, true), alloyLight);
    dish.rotation.x = Math.PI * 0.35;
    dish.position.set(0, 1.2, 0.8);
    const dishCore = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 8), glowMat);
    dishCore.position.set(0, 1.2, 1.5);
    radarPivot.add(mast, dish, dishCore);
    grp.add(radarPivot);
    radarDishes.push(radarPivot);
  } else if (s.kind === 'spire') {
    // Monumental Katabatic Spire Pylon with angled fins & bright energy ribs
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(w * 0.9, h, d * 0.9), alloyMid);
    grp.add(shaft);

    const buttress = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.42, w * 0.95, h * 0.55, 4),
      alloyDark,
    );
    buttress.rotation.y = Math.PI / 4;
    buttress.position.y = -h * 0.24;
    grp.add(buttress);

    const rib = new THREE.Mesh(new THREE.BoxGeometry(w * 1.06, h * 0.86, 1.1), glowMat);
    grp.add(rib);

    const spireTip = new THREE.Mesh(new THREE.ConeGeometry(w * 0.52, 10, 4), alloyLight);
    spireTip.rotation.y = Math.PI / 4;
    spireTip.position.y = h * 0.5 + 5;
    grp.add(spireTip);
  } else if (s.kind === 'arch') {
    // Sculpted overhead truss bridge arch with illuminated under-guide & twin top fins
    const beam = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.82, d), alloyDark);
    grp.add(beam);
    const topPlate = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.94, h * 0.35, d * 1.15),
      alloyLight,
    );
    topPlate.position.y = h * 0.35;
    grp.add(topPlate);
    const underStrip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, 0.9, d * 0.35), glowMat);
    underStrip.position.y = -h * 0.42;
    grp.add(underStrip);
    const emblem = new THREE.Mesh(new THREE.OctahedronGeometry(3.8, 0), glowMat);
    emblem.position.y = h * 0.5 + 3.4;
    grp.add(emblem);
    holoRings.push(emblem);
  } else {
    // Rear Base Command Bunker with sloped roof, illuminated hangar portal & energy stripe
    const main = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), alloyDark);
    grp.add(main);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w * 0.84, 3.2, d * 0.84), alloyLight);
    roof.position.y = h * 0.5 + 1.4;
    grp.add(roof);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(w + 0.5, 1.1, d + 0.5), glowMat);
    stripe.position.y = h * 0.22;
    grp.add(stripe);
    const portal = new THREE.Mesh(new THREE.BoxGeometry(w * 0.38, h * 0.52, d + 0.6), glowMat);
    portal.position.y = -h * 0.16;
    grp.add(portal);
  }

  scene.add(grp);
}

function buildInstancedPines(scene: THREE.Scene, map: MapDefinition): void {
  const rng = new DetRng(4242);
  const positions: Array<{ x: number; y: number; z: number; scale: number; rot: number }> = [];

  for (let i = 0; i < 650 && positions.length < 220; i++) {
    const x = rng.range(-440, 440);
    const z = rng.range(-440, 440);
    // Keep main bases, center chute, and flanking speed bowls clear for clean skiing!
    if (Math.abs(x) < 58 && Math.abs(z) > 250) continue;
    if (Math.abs(x) < 34 && Math.abs(z) < 220) continue;
    if (Math.abs(Math.abs(x) - 170) < 36 && Math.abs(z) < 260) continue;
    const n = map.normalAt(x, z);
    if (n.y < 0.84) continue; // Don't put pines on vertical cliff faces
    const y = map.heightAt(x, z);
    if (y < 10 || y > 78) continue;

    positions.push({
      x,
      y,
      z,
      scale: rng.range(0.85, 1.65),
      rot: rng.range(0, Math.PI * 2),
    });
  }

  const trunkMat = createFacetAlloyMaterial({ color: 0x4b352a, metallic: 0, specStrength: 0.08 });
  const foliageMat = createFacetAlloyMaterial({
    color: 0x1c5947,
    metallic: 0.05,
    specStrength: 0.18,
  });
  const snowCapMat = createFacetAlloyMaterial({
    color: 0xdff2ff,
    metallic: 0.05,
    specStrength: 0.35,
  });

  const trunkGeo = new THREE.CylinderGeometry(0.45, 0.72, 3.8, 5);
  const tier1Geo = new THREE.ConeGeometry(3.6, 6.2, 6);
  const tier2Geo = new THREE.ConeGeometry(2.6, 5.4, 6);
  const capGeo = new THREE.ConeGeometry(1.7, 3.6, 6);

  const count = positions.length;
  const mTrunk = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
  const mTier1 = new THREE.InstancedMesh(tier1Geo, foliageMat, count);
  const mTier2 = new THREE.InstancedMesh(tier2Geo, foliageMat, count);
  const mCap = new THREE.InstancedMesh(capGeo, snowCapMat, count);

  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const p = positions[i];
    dummy.rotation.set(0, p.rot, 0);
    dummy.scale.setScalar(p.scale);

    dummy.position.set(p.x, p.y + 1.6 * p.scale, p.z);
    dummy.updateMatrix();
    mTrunk.setMatrixAt(i, dummy.matrix);

    dummy.position.set(p.x, p.y + 5.2 * p.scale, p.z);
    dummy.updateMatrix();
    mTier1.setMatrixAt(i, dummy.matrix);

    dummy.position.set(p.x, p.y + 8.6 * p.scale, p.z);
    dummy.updateMatrix();
    mTier2.setMatrixAt(i, dummy.matrix);

    dummy.position.set(p.x, p.y + 11.4 * p.scale, p.z);
    dummy.updateMatrix();
    mCap.setMatrixAt(i, dummy.matrix);
  }
  scene.add(mTrunk, mTier1, mTier2, mCap);
}

function buildInstancedRocks(scene: THREE.Scene, map: MapDefinition): void {
  const rng = new DetRng(9090);
  const rocks: Array<{
    x: number;
    y: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    rx: number;
    ry: number;
  }> = [];

  for (let i = 0; i < 400 && rocks.length < 150; i++) {
    const x = rng.range(-460, 460);
    const z = rng.range(-460, 460);
    if (Math.abs(x) < 42 && Math.abs(z) < 360) continue;
    if (Math.abs(Math.abs(x) - 170) < 42 && Math.abs(z) < 270) continue;
    const y = map.heightAt(x, z);
    rocks.push({
      x,
      y: y - 0.6,
      z,
      sx: rng.range(2.2, 6.8),
      sy: rng.range(1.6, 5.2),
      sz: rng.range(2.2, 6.4),
      rx: rng.range(0, Math.PI),
      ry: rng.range(0, Math.PI * 2),
    });
  }

  const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
  const rockMat = createFacetAlloyMaterial({ color: 0x3b4d66, metallic: 0.12, specStrength: 0.25 });
  const mesh = new THREE.InstancedMesh(rockGeo, rockMat, rocks.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    dummy.position.set(r.x, r.y, r.z);
    dummy.rotation.set(r.rx, r.ry, 0);
    dummy.scale.set(r.sx, r.sy, r.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  scene.add(mesh);
}

function buildDistantMountainRing(scene: THREE.Scene, halfExtent: number): void {
  const rng = new DetRng(1776);
  const clusters = 42;
  const subPeaksPerCluster = 3;
  const total = clusters * subPeaksPerCluster;

  // Multi-faceted asymmetric jagged alpine rock geometry (not uniform cones!)
  const peakGeo = new THREE.ConeGeometry(1, 1, 7);
  const pos = peakGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y < 0.45) {
      const ang = Math.atan2(z, x);
      const ridge = 1.0 + 0.24 * Math.sin(ang * 3.0 + 0.7) + 0.14 * Math.cos(ang * 5.0);
      pos.setX(i, x * ridge);
      pos.setZ(i, z * ridge);
    }
  }
  peakGeo.computeVertexNormals();

  const peakMat = createFacetAlloyMaterial({
    color: 0x2d486b,
    metallic: 0.04,
    specStrength: 0.18,
    rimStrength: 0.36,
    fogScale: 0.58,
  });
  const capMat = createFacetAlloyMaterial({
    color: 0xd9eeff,
    metallic: 0.04,
    specStrength: 0.28,
    fogScale: 0.58,
  });

  const peaks = new THREE.InstancedMesh(peakGeo, peakMat, total);
  const caps = new THREE.InstancedMesh(peakGeo, capMat, total);
  const dummy = new THREE.Object3D();

  let idx = 0;
  for (let c = 0; c < clusters; c++) {
    const baseAng = (c / clusters) * Math.PI * 2 + rng.range(-0.03, 0.03);
    const baseDist = halfExtent + rng.range(190, 320);
    const mainHeight = rng.range(160, 330);

    for (let s = 0; s < subPeaksPerCluster; s++) {
      const angOff = (s - 1) * rng.range(0.028, 0.055);
      const dist = baseDist + (s === 1 ? 0 : rng.range(-45, 55));
      const hScale = s === 1 ? 1.0 : rng.range(0.55, 0.84);
      const height = mainHeight * hScale;
      const radiusX = rng.range(135, 240) * (0.72 + hScale * 0.35);
      const radiusZ = radiusX * rng.range(0.65, 1.25);
      const x = Math.cos(baseAng + angOff) * dist;
      const z = Math.sin(baseAng + angOff) * dist;
      const rotY = rng.range(0, Math.PI * 2);

      dummy.rotation.set(0, rotY, 0);
      dummy.scale.set(radiusX, height, radiusZ);
      dummy.position.set(x, height * 0.34, z);
      dummy.updateMatrix();
      peaks.setMatrixAt(idx, dummy.matrix);

      // Concentric snow-cap hugging the top 46% of the jagged peak (zero floating overhang!)
      const capFrac = 0.46;
      const peakTopY = height * 0.34 + height * 0.5;
      const capH = height * capFrac;
      dummy.scale.set(radiusX * (capFrac + 0.012), capH, radiusZ * (capFrac + 0.012));
      dummy.position.set(x, peakTopY - capH * 0.5 + 0.6, z);
      dummy.updateMatrix();
      caps.setMatrixAt(idx, dummy.matrix);
      idx++;
    }
  }
  scene.add(peaks, caps);
}
