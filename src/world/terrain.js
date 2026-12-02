// Terrain: the hillside around the road, plus the ground queries physics uses.
// Placeholder: a regular grid over the stage bounds with noise detail that
// fades in away from the road corridor.

import * as THREE from 'three';
import { fbm2, smoothstep } from '../lib/noise.js';
import { applyWetness } from '../lib/materials.js';

const CELL = 6;
let detail, gx0, gz0, gw, gh, st, mesh;

function detailAt(x, z) {
  const fx = Math.min(gw - 1.001, Math.max(0, (x - gx0) / CELL));
  const fz = Math.min(gh - 1.001, Math.max(0, (z - gz0) / CELL));
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz;
  const o = iz * gw + ix;
  return (detail[o] * (1 - tx) + detail[o + 1] * tx) * (1 - tz) + (detail[o + gw] * (1 - tx) + detail[o + gw + 1] * tx) * tz;
}

const info = {};
function heightAt(x, z) {
  const base = st.baseHeight(x, z, info);
  const edge = info.halfWidth + 0.4;
  const k = smoothstep(edge, edge + 14, Math.abs(info.d));
  return base + detailAt(x, z) * k;
}

export function build(ctx) {
  st = ctx.stage;
  const b = st.bounds;
  gx0 = b.minX - b.margin;
  gz0 = b.minZ - b.margin;
  gw = Math.ceil((b.maxX + b.margin - gx0) / CELL) + 1;
  gh = Math.ceil((b.maxZ + b.margin - gz0) / CELL) + 1;
  detail = new Float32Array(gw * gh);
  for (let iz = 0; iz < gh; iz++) {
    for (let ix = 0; ix < gw; ix++) {
      const x = gx0 + ix * CELL, z = gz0 + iz * CELL;
      const far = smoothstep(20, 120, st.nearest(x, z, info).dist);
      detail[iz * gw + ix] = fbm2(x / 9, z / 9, 3) * 0.3 + fbm2(x / 45, z / 45, 4) * 1.5 * far + 0.2 * far;
    }
  }

  const pos = new Float32Array(gw * gh * 3);
  const uv = new Float32Array(gw * gh * 2);
  for (let iz = 0; iz < gh; iz++) {
    for (let ix = 0; ix < gw; ix++) {
      const x = gx0 + ix * CELL, z = gz0 + iz * CELL;
      let y = heightAt(x, z);
      // sink the ground under the road ribbon so the road always covers it
      st.nearest(x, z, info);
      if (Math.abs(info.d) < info.halfWidth + 0.4) y -= 0.14;
      const o = (iz * gw + ix) * 3;
      pos[o] = x;
      pos[o + 1] = y;
      pos[o + 2] = z;
      uv[(iz * gw + ix) * 2] = x / 8;
      uv[(iz * gw + ix) * 2 + 1] = z / 8;
    }
  }
  const idx = new Uint32Array((gw - 1) * (gh - 1) * 6);
  let k = 0;
  for (let iz = 0; iz < gh - 1; iz++) {
    for (let ix = 0; ix < gw - 1; ix++) {
      const a = iz * gw + ix, b2 = a + 1, c = a + gw, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b2;
      idx[k++] = b2; idx[k++] = c; idx[k++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x384a2c,
    roughness: 0.95,
    metalness: 0,
    map: ctx.mats.tex.noise,
    normalMap: ctx.mats.tex.grit,
  });
  applyWetness(mat, { amount: 0.5, darken: 0.7, gloss: 0.3 });
  mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  ctx.scene.add(mesh);

  ctx.heightAt = heightAt;
  ctx.surfaceAt = (x, z, out = {}) => {
    st.surfaceAt(x, z, out);
    out.y = heightAt(x, z);
    const f = st.features;
    if (out.type === 'verge' && out.s > f.terraces.s0 && out.s < f.terraces.s1 && out.dist > out.halfWidth + 2.5) out.type = 'tea';
    return out;
  };
  ctx.terrain = { mesh, heightAt, cell: CELL };
}

export function update(dt, ctx) {}
