// Road: the gravel ribbon with ruts, puddles and the splash.
// Placeholder: a ribbon with a wet gravel material and a water patch at the ford.

import * as THREE from 'three';
import { applyWetness } from '../lib/materials.js';
import { applyPlanarReflection, LAYER_NO_REFLECT } from '../lib/reflection.js';

const STEP = 2;
let water, waterMat;

export function build(ctx) {
  const st = ctx.stage;
  const cols = [-1.0, -0.55, 0, 0.55, 1.0];
  const pos = [], uv = [], idx = [];
  const p = {};
  let rows = 0;
  for (let s = st.sMin; s <= st.sMax; s += STEP) {
    st.sample(s, p);
    const hw = p.halfWidth + 0.6;
    for (let c = 0; c < cols.length; c++) {
      const d = cols[c] * hw;
      pos.push(p.x + p.rx * d, st.roadY(s, d) + 0.015, p.z + p.rz * d);
      uv.push(cols[c] * 0.5 + 0.5, s / 6);
    }
    rows++;
  }
  const nc = cols.length;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < nc - 1; c++) {
      const a = r * nc + c, b = a + 1, d = a + nc, e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x7a3a26,
    roughness: 0.9,
    metalness: 0,
    map: ctx.mats.tex.noise,
    normalMap: ctx.mats.tex.grit,
    normalScale: new THREE.Vector2(1.4, 1.4),
  });
  applyWetness(mat, { amount: 0.85, darken: 0.55, gloss: 0.14 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'road';
  ctx.scene.add(mesh);

  // water at the ford
  const f = st.features.splash;
  const wp = [], wi = [];
  let n = 0;
  for (let s = f.s - f.halfLen; s <= f.s + f.halfLen; s += 1) {
    st.sample(s, p);
    for (const d of [-p.halfWidth - 1.5, p.halfWidth + 1.5]) wp.push(p.x + p.rx * d, st.roadY(s, d) + 0.06, p.z + p.rz * d);
    n++;
  }
  for (let r = 0; r < n - 1; r++) {
    const a = r * 2;
    wi.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
  }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3));
  wg.setIndex(wi);
  wg.computeVertexNormals();
  waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x10161a,
    roughness: 0.05,
    metalness: 0,
    transparent: true,
    opacity: 0.86,
    normalMap: ctx.mats.tex.grit,
    normalScale: new THREE.Vector2(0.15, 0.15),
  });
  applyPlanarReflection(waterMat, ctx, { strength: 1, falloff: 0.5 });
  water = new THREE.Mesh(wg, waterMat);
  water.layers.set(LAYER_NO_REFLECT);
  water.renderOrder = 2;
  ctx.scene.add(water);

  ctx.road = { mesh, water };
  ctx.events.on('resize', () => {});
}

export function update(dt, ctx) {
  const car = ctx.car.pos;
  ctx.reflection.planeY = ctx.heightAt(car.x, car.z) + 0.02;
  if (waterMat.userData.reflPlaneY) waterMat.userData.reflPlaneY.value = ctx.reflection.planeY;
}
