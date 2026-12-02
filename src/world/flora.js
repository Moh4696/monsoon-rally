// Flora: tea, silver oaks, ferns, banks and the distant hills.
// Placeholder: trees with trunk colliders (including the impact test tree),
// tea bushes as instanced blobs in the terrace zone, and a few ridge strips.

import * as THREE from 'three';
import { makeRng } from '../lib/rng.js';
import { applyWetness } from '../lib/materials.js';

export function build(ctx) {
  const st = ctx.stage;
  const rng = makeRng(4242);
  const scene = ctx.scene;
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3b3028, roughness: 0.9 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x24361f, roughness: 0.8 });
  applyWetness(trunkMat, { amount: 0.5 });
  applyWetness(leafMat, { amount: 0.6, gloss: 0.25 });
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 7, 10);
  trunkGeo.translate(0, 3.5, 0);
  const crownGeo = new THREE.SphereGeometry(2.6, 10, 8);
  crownGeo.scale(1, 0.55, 1);
  crownGeo.translate(0, 7.4, 0);

  const spots = [];
  const p = {};
  // the impact test tree: on the ridge straight, 4.5 m right of the centreline
  st.sample(560, p);
  spots.push({ x: p.x + p.rx * 4.5, z: p.z + p.rz * 4.5, r: 0.34, name: 'impact_tree' });
  for (let s = st.sMin + 20; s < st.sMax - 20; s += 26) {
    st.sample(s, p);
    for (const side of [-1, 1]) {
      if (rng.chance(0.45)) continue;
      const d = side * (p.halfWidth + 3.5 + rng.range(0, 9));
      spots.push({ x: p.x + p.rx * d, z: p.z + p.rz * d, r: 0.24 + rng.range(0, 0.14), name: null });
    }
  }
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
  const crowns = new THREE.InstancedMesh(crownGeo, leafMat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
  spots.forEach((t, i) => {
    const y = ctx.heightAt(t.x, t.z) - 0.2;
    const k = 0.8 + rng.next() * 0.6;
    ps.set(t.x, y, t.z);
    sc.set(t.r / 0.28, k, t.r / 0.28);
    m.compose(ps, q, sc);
    trunks.setMatrixAt(i, m);
    sc.set(k, k, k);
    m.compose(ps, q, sc);
    crowns.setMatrixAt(i, m);
    ctx.colliders.add({ type: 'capsule', x: t.x, z: t.z, r: t.r, y0: y - 1, y1: y + 7, name: t.name });
  });
  trunks.castShadow = crowns.castShadow = true;
  trunks.receiveShadow = crowns.receiveShadow = true;
  scene.add(trunks, crowns);

  // tea bushes in the terrace zone
  const teaGeo = new THREE.SphereGeometry(0.55, 8, 6);
  teaGeo.scale(1.15, 0.8, 1.15);
  teaGeo.translate(0, 0.42, 0);
  const teaMat = new THREE.MeshStandardMaterial({ color: 0x1f3d1c, roughness: 0.7 });
  applyWetness(teaMat, { amount: 0.7, gloss: 0.22 });
  const tea = [];
  const f = st.features.terraces;
  for (let s = f.s0; s < f.s1; s += 1.6) {
    st.sample(s, p);
    for (const side of [-1, 1]) {
      for (let d = p.halfWidth + 3; d < 46; d += 1.5) {
        const x = p.x + p.rx * side * d + rng.range(-0.15, 0.15);
        const z = p.z + p.rz * side * d + rng.range(-0.15, 0.15);
        if (st.nearest(x, z, p).dist < p.halfWidth + 2.6) continue;
        tea.push([x, ctx.heightAt(x, z), z, 0.85 + rng.next() * 0.4]);
      }
    }
  }
  const teaMesh = new THREE.InstancedMesh(teaGeo, teaMat, tea.length);
  tea.forEach((t, i) => {
    ps.set(t[0], t[1], t[2]);
    sc.set(t[3], t[3], t[3]);
    m.compose(ps, q, sc);
    teaMesh.setMatrixAt(i, m);
  });
  teaMesh.castShadow = true;
  teaMesh.receiveShadow = true;
  scene.add(teaMesh);
  ctx.flora = { trunks, crowns, teaMesh, treeCount: spots.length, teaCount: tea.length };
}

export function update(dt, ctx) {}
