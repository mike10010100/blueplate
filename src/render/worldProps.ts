import * as THREE from 'three';
import { DetRng } from '../sim/detMath';
import type { MapDefinition, StaticBox } from '../sim/types';
import { getContactShadowTexture } from './models';
import { createFacetAlloyMaterial } from './shaders';

export interface AnimatedWorldProps {
  root: THREE.Group;
  radarDishes: THREE.Object3D[];
  holoRings: THREE.Object3D[];
  nonCasters: THREE.Object3D[];
}

/**
 * Build rich architectural sci-fi structures, biome-specific vegetation/monoliths,
 * instanced boulders, glowing ski-route slalom pylons, and a 360° distant mountain ring
 * inside a single disposable `THREE.Group` so live map switching is instant & leak-free!
 */
export function buildKatabaticWorldProps(
  scene: THREE.Scene,
  map: MapDefinition,
): AnimatedWorldProps {
  const root = new THREE.Group();
  const radarDishes: THREE.Object3D[] = [];
  const holoRings: THREE.Object3D[] = [];
  const nonCasters: THREE.Object3D[] = [];

  const alloyDark = createFacetAlloyMaterial({
    color: 0x354d69,
    metallic: 0.48,
    specStrength: 0.62,
    rimStrength: 0.42,
    panelScale: 0.22,
  });
  const alloyLight = createFacetAlloyMaterial({
    color: 0x9ab5d1,
    metallic: 0.42,
    specStrength: 0.68,
    rimStrength: 0.48,
    panelScale: 0.25,
  });
  const alloyMid = createFacetAlloyMaterial({
    color: 0x587394,
    metallic: 0.44,
    specStrength: 0.58,
    rimStrength: 0.4,
    panelScale: 0.24,
  });

  // 1. Sculpted Architectural Structures matching collision AABBs
  for (const s of map.structures) {
    buildSculptedStructure(root, s, alloyDark, alloyMid, alloyLight, radarDishes, holoRings);
  }

  // 2. Flanking Ski-Route Glowing Guide Pylons scaled to map extent
  const sc = map.halfExtent / 560;
  const pylonCoords: Array<[number, number, number]> = [
    [-168 * sc, 210 * sc, 0x38e8ff],
    [168 * sc, 210 * sc, 0x38e8ff],
    [-172 * sc, 105 * sc, 0x38e8ff],
    [172 * sc, 105 * sc, 0x38e8ff],
    [-172 * sc, 0, map.theme.contourHex],
    [172 * sc, 0, map.theme.contourHex],
    [-172 * sc, -105 * sc, 0xff4d6d],
    [172 * sc, -105 * sc, 0xff4d6d],
    [-168 * sc, -210 * sc, 0xff4d6d],
    [168 * sc, -210 * sc, 0xff4d6d],
    [-62 * sc, 175 * sc, 0x38e8ff],
    [62 * sc, 175 * sc, 0x38e8ff],
    [-62 * sc, -175 * sc, 0xff4d6d],
    [62 * sc, -175 * sc, 0xff4d6d],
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
    nonCasters.push(ring);

    root.add(grp);
  }

  // 3. Instanced Biome Foliage / Desert Hoodoos / Volcanic Spires
  const treeShadows = buildInstancedPines(root, map);
  nonCasters.push(treeShadows);

  // 4. Instanced Faceted Boulders
  buildInstancedRocks(root, map);

  // 5. Distant 360° Ring of Jagged Mountain Massifs tinted to map biome
  buildDistantMountainRing(root, map);

  scene.add(root);
  return { root, radarDishes, holoRings, nonCasters };
}

function buildSculptedStructure(
  parent: THREE.Object3D,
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
    if (s.team === 0) {
      // Diamond Sword: sleek faceted glacier-crystal spire tower with swept upper fins
      const core = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.42, w * 0.62, h, 6), alloyDark);
      grp.add(core);
      const blade = new THREE.Mesh(
        new THREE.CylinderGeometry(w * 0.28, w * 0.56, h * 0.94, 4),
        alloyLight,
      );
      blade.rotation.y = Math.PI / 4;
      grp.add(blade);
      const slitA = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, h * 0.68, 0.55), glowMat);
      const slitB = new THREE.Mesh(new THREE.BoxGeometry(0.55, h * 0.68, d * 0.92), glowMat);
      slitA.position.y = h * 0.08;
      slitB.position.y = h * 0.08;
      grp.add(slitA, slitB);
      for (const ang of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.9, h * 0.45, 3.6), alloyLight);
        fin.position.set(Math.sin(ang) * w * 0.45, h * 0.24, Math.cos(ang) * d * 0.45);
        fin.rotation.y = ang;
        grp.add(fin);
      }
      const crown = new THREE.Mesh(new THREE.OctahedronGeometry(w * 0.36, 0), glowMat);
      crown.position.y = h * 0.5 + 1.2;
      grp.add(crown);
    } else {
      // Blood Eagle: rugged heavy industrial fortress bastion with horned parapet crown
      const core = new THREE.Mesh(new THREE.BoxGeometry(w * 0.96, h, d * 0.96), alloyDark);
      grp.add(core);
      const buttressA = new THREE.Mesh(
        new THREE.BoxGeometry(w * 1.08, h * 0.45, d * 0.42),
        alloyMid,
      );
      const buttressB = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.42, h * 0.45, d * 1.08),
        alloyMid,
      );
      buttressA.position.y = -h * 0.26;
      buttressB.position.y = -h * 0.26;
      grp.add(buttressA, buttressB);
      const band = new THREE.Mesh(new THREE.BoxGeometry(w * 1.04, 1.8, d * 1.04), glowMat);
      band.position.y = h * 0.24;
      grp.add(band);
      for (const cx2 of [-1, 1]) {
        for (const cz2 of [-1, 1]) {
          const horn = new THREE.Mesh(new THREE.BoxGeometry(2.2, 4.4, 2.2), alloyLight);
          horn.position.set(cx2 * w * 0.44, h * 0.5 + 1.4, cz2 * d * 0.44);
          grp.add(horn);
        }
      }
    }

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
  } else if (s.id.startsWith('ship-deck-')) {
    // Sleek Hovering Sky-Cruiser Flight Deck (100% flush walkable top surface + underside thruster pods!)
    const hull = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), alloyDark);
    grp.add(hull);
    const edgeGlow = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, 0.9, d + 0.6), glowMat);
    edgeGlow.position.y = h * 0.5 - 0.5;
    grp.add(edgeGlow);
    // Crisp dark runway inlay & glowing center launch strip flush with top deck
    const runway = new THREE.Mesh(new THREE.BoxGeometry(w * 0.34, 0.12, d * 0.96), alloyMid);
    runway.position.y = h * 0.5 + 0.02;
    grp.add(runway);
    const centerStrip = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.14, d * 0.94), glowMat);
    centerStrip.position.y = h * 0.5 + 0.04;
    grp.add(centerStrip);
    // Underside glowing grav-thruster rings
    for (const tx of [-w * 0.32, w * 0.32]) {
      for (const tz of [-d * 0.28, d * 0.28]) {
        const pod = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 2.6, 2.8, 8), alloyMid);
        pod.position.set(tx, -h * 0.5 - 1.2, tz);
        grp.add(pod);
        const thruster = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 0.5, 8), glowMat);
        thruster.position.set(tx, -h * 0.5 - 2.6, tz);
        grp.add(thruster);
      }
    }
  } else if (s.kind === 'ramp') {
    // Exact skiable wedge ramp matching physics AABB + rampDir with glowing edge rails!
    const hw = w * 0.5;
    const hh = h * 0.5;
    const hd = d * 0.5;
    const dir = s.rampDir ?? '+z';
    const yAt = (lx: number, lz: number): number => {
      if (dir === '+z') return -hh + ((lz + hd) / d) * h;
      if (dir === '-z') return -hh + ((hd - lz) / d) * h;
      if (dir === '+x') return -hh + ((lx + hw) / w) * h;
      return -hh + ((hw - lx) / w) * h;
    };
    const p000 = [-hw, -hh, -hd];
    const p100 = [hw, -hh, -hd];
    const p001 = [-hw, -hh, hd];
    const p101 = [hw, -hh, hd];
    const p010 = [-hw, yAt(-hw, -hd), -hd];
    const p110 = [hw, yAt(hw, -hd), -hd];
    const p011 = [-hw, yAt(-hw, hd), hd];
    const p111 = [hw, yAt(hw, hd), hd];
    const verts: number[] = [];
    const tri = (a: number[], b: number[], c: number[]) => {
      verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    };
    const quad = (a: number[], b: number[], c: number[], qd: number[]) => {
      tri(a, b, c);
      tri(a, c, qd);
    };
    // Top sloped ski surface
    quad(p010, p011, p111, p110);
    // Bottom face
    quad(p000, p100, p101, p001);
    // 4 sides (degenerate triangles on low lip are harmless)
    quad(p000, p001, p011, p010);
    quad(p101, p100, p110, p111);
    quad(p100, p000, p010, p110);
    quad(p001, p101, p111, p011);

    const wedgeGeo = new THREE.BufferGeometry();
    wedgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    wedgeGeo.computeVertexNormals();
    const wedgeMesh = new THREE.Mesh(wedgeGeo, alloyMid);
    grp.add(wedgeMesh);

    // Subtle glowing edge guide rails along the ski-ramp slope
    const railLen = dir === '+z' || dir === '-z' ? Math.hypot(d, h) : Math.hypot(w, h);
    const pitchAng = Math.atan2(h, dir === '+z' || dir === '-z' ? d : w);
    const railGeo =
      dir === '+z' || dir === '-z'
        ? new THREE.BoxGeometry(0.45, 0.45, railLen)
        : new THREE.BoxGeometry(railLen, 0.45, 0.45);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, glowMat);
      if (dir === '+z' || dir === '-z') {
        rail.position.set(side * (hw - 0.25), 0.15, 0);
        rail.rotation.x = dir === '+z' ? -pitchAng : pitchAng;
      } else {
        rail.position.set(0, 0.15, side * (hd - 0.25));
        rail.rotation.z = dir === '+x' ? pitchAng : -pitchAng;
      }
      grp.add(rail);
    }
  } else {
    // Flush modular Base Hangar Wall / Sniper Deck Slab (zero blocking doorway boxes!)
    const isRoof = s.id.startsWith('hangar-roof-') || s.id.startsWith('ship-eng-deck-');
    const main = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), isRoof ? alloyMid : alloyDark);
    grp.add(main);
    if (isRoof) {
      const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.4, 0.45, d + 0.4), glowMat);
      trim.position.y = h * 0.5 - 0.15;
      grp.add(trim);
    } else {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(w + 0.35, 0.75, d + 0.35), glowMat);
      stripe.position.y = h * 0.28;
      grp.add(stripe);
    }
  }

  parent.add(grp);
}

function buildInstancedPines(parent: THREE.Object3D, map: MapDefinition): THREE.Object3D {
  const rng = new DetRng(4242);
  const positions: Array<{ x: number; y: number; z: number; scale: number; rot: number }> = [];
  const lim = map.halfExtent * 0.78;

  for (let i = 0; i < 650 && positions.length < 200; i++) {
    const x = rng.range(-lim, lim);
    const z = rng.range(-lim, lim);
    if (Math.abs(x) < 58 && Math.abs(z) > lim * 0.55) continue;
    if (Math.abs(x) < 36 && Math.abs(z) < lim * 0.5) continue;
    if (Math.abs(Math.abs(x) - 165) < 36 && Math.abs(z) < lim * 0.6) continue;
    const n = map.normalAt(x, z);
    if (n.y < 0.84) continue;
    const y = map.heightAt(x, z);
    if (y < 10 || y > 82) continue;

    positions.push({
      x,
      y,
      z,
      scale: rng.range(0.85, 1.65),
      rot: rng.range(0, Math.PI * 2),
    });
  }

  const propType = map.theme.propType;
  const trunkHex = propType === 'mesa' ? 0x7d3a22 : propType === 'spire' ? 0x261c33 : 0x4b352a;
  const bodyHex =
    propType === 'mesa'
      ? 0xa84e2c
      : propType === 'pylon'
        ? 0x215c70
        : propType === 'cypress'
          ? 0x1a4f38
          : propType === 'spire'
            ? 0x382845
            : 0x1c5947;
  const capHex =
    propType === 'mesa'
      ? 0xe39b66
      : propType === 'pylon'
        ? 0x48f5df
        : propType === 'cypress'
          ? 0x4ea363
          : propType === 'spire'
            ? 0xff5a26
            : 0xdff2ff;

  const trunkMat = createFacetAlloyMaterial({
    color: trunkHex,
    metallic: 0.08,
    specStrength: 0.14,
  });
  const foliageMat = createFacetAlloyMaterial({
    color: bodyHex,
    metallic: 0.12,
    specStrength: 0.24,
  });
  const snowCapMat = createFacetAlloyMaterial({
    color: capHex,
    metallic: 0.12,
    specStrength: 0.38,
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
  const shadowGeo = new THREE.PlaneGeometry(8.8, 8.8);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getContactShadowTexture(),
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const mShadow = new THREE.InstancedMesh(shadowGeo, shadowMat, count);

  const dummy = new THREE.Object3D();
  const upVec = new THREE.Vector3(0, 1, 0);
  const tmpNorm = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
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

    const sn = map.normalAt(p.x, p.z);
    tmpNorm.set(sn.x, sn.y, sn.z).normalize();
    tmpQuat.setFromUnitVectors(upVec, tmpNorm);
    dummy.quaternion.copy(tmpQuat);
    dummy.position.set(p.x + sn.x * 0.16, p.y + sn.y * 0.16, p.z + sn.z * 0.16);
    dummy.scale.setScalar(p.scale);
    dummy.updateMatrix();
    mShadow.setMatrixAt(i, dummy.matrix);
  }
  parent.add(mShadow, mTrunk, mTier1, mTier2, mCap);
  return mShadow;
}

function buildInstancedRocks(parent: THREE.Object3D, map: MapDefinition): void {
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
  const lim = map.halfExtent * 0.82;

  for (let i = 0; i < 400 && rocks.length < 140; i++) {
    const x = rng.range(-lim, lim);
    const z = rng.range(-lim, lim);
    if (Math.abs(x) < 42 && Math.abs(z) < lim * 0.82) continue;
    if (Math.abs(Math.abs(x) - 170) < 42 && Math.abs(z) < lim * 0.62) continue;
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
  const rockMat = createFacetAlloyMaterial({
    color: map.theme.rockLightHex,
    metallic: 0.12,
    specStrength: 0.25,
  });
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
  parent.add(mesh);
}

function buildDistantMountainRing(parent: THREE.Object3D, map: MapDefinition): void {
  const halfExtent = map.halfExtent;
  const rng = new DetRng(1776);
  const clusters = 42;
  const subPeaksPerCluster = 3;
  const total = clusters * subPeaksPerCluster;

  // Subdivided multi-ridge massif geometry so distant peaks look carved & alpine (not origami pyramids!)
  const peakGeo = new THREE.ConeGeometry(1, 1, 14, 4);
  const pos = peakGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y < 0.48) {
      const ang = Math.atan2(z, x);
      const hFactor = 0.5 - y; // 0 near apex, 1 at base
      const ridge =
        1.0 +
        0.26 * Math.sin(ang * 3.0 + 0.7) +
        0.18 * Math.cos(ang * 5.0 - 0.4) +
        0.11 * Math.sin(ang * 7.0 + y * 5.0);
      const shoulder = 1.0 + 0.16 * Math.sin(hFactor * Math.PI) * Math.cos(ang * 4.0);
      pos.setX(i, x * ridge * shoulder);
      pos.setZ(i, z * ridge * shoulder);
    }
  }
  peakGeo.computeVertexNormals();

  const peakMat = createFacetAlloyMaterial({
    color: map.theme.mountainBaseHex,
    metallic: 0.04,
    specStrength: 0.18,
    rimStrength: 0.36,
    fogScale: 0.58,
  });
  const capMat = createFacetAlloyMaterial({
    color: map.theme.mountainCapHex,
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
  parent.add(peaks, caps);
}
