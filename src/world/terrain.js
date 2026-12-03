// Terrain: the hillside around the road, and the ground queries physics uses.
//
// Two meshes:
//   - a corridor ribbon that follows the road out to 24 m either side (45 m in
//     the tea terraces, where it has to carry the benches), at about 1.2 to
//     2.3 m lateral resolution, and
//   - a coarse grid over the whole stage bounds, pushed down under the ribbon.
// The ribbon's outer edge dives below the grid, so the two always overlap and
// never show a seam.
//
// ctx.heightAt(x, z) is the ground physics drives on and is exactly what the
// meshes draw, except that the mesh is sunk under the road ribbon so the road
// always covers it.

import * as THREE from 'three';
import { fbm2, smoothstep, tileFbm2 } from '../lib/noise.js';
import { applyWetness, patchMaterial } from '../lib/materials.js';
import { pixelTexture, normalFromHeight } from '../lib/canvasTex.js';

const FAR_CELL = 8;
const ROW = 2;
const COLS = 41;
let st, gx0, gz0, gw, gh;
const info = {};
const tmp = {};

function terraceWeight(s) {
  const f = st.features.terraces;
  if (!f || f.s1 <= f.s0) return 0;
  return smoothstep(f.s0 - 30, f.s0 + 20, s) * (1 - smoothstep(f.s1 - 20, f.s1 + 30, s));
}

/** Stepped tea benches: flat treads with a short steep riser. */
function bench(h, w) {
  if (w <= 0.001) return h;
  const step = 2.1;
  const q = h / step;
  const fl = Math.floor(q);
  const f = q - fl;
  const b = (fl + smoothstep(0.7, 1.0, f)) * step;
  return h + (b - h) * w;
}

function corridorExtent(s) {
  return 24 + 21 * terraceWeight(s);
}

/** Ground height at (x, z): road corridor blended into the hillside field. */
function heightAt(x, z) {
  let h = st.baseHeight(x, z, info);
  const edge = info.halfWidth + 0.5;
  const ad = Math.abs(info.d);
  // tea benches, but only away from the carriageway
  const tw = terraceWeight(info.s) * smoothstep(edge + 2, edge + 11, ad);
  h = bench(h, tw);
  // detail: small bumps that fade in away from the road edge
  const k = smoothstep(edge, edge + 9, ad);
  if (k > 0) {
    const far = smoothstep(14, 120, info.dist);
    h += (fbm2(x / 6.5, z / 6.5, 3) * 0.2 + fbm2(x / 29, z / 29, 4) * 1.25 * far) * k;
    // a shallow ditch just outside the verge
    const ditch = Math.exp(-Math.pow((ad - edge - 1.3) / 0.8, 2));
    h -= 0.16 * ditch * (1 - tw);
  }
  // the stream bed either side of the ford: the water sheet runs out past the
  // verge, so the ground has to fall away under it and rise again beyond
  const sp = st.features.splash;
  if (sp) {
    const ds = (info.s - sp.s) / 5.5;
    if (Math.abs(ds) < 2.2 && ad > edge) {
      const along = Math.exp(-ds * ds * 1.2);
      const across = smoothstep(edge + 0.5, edge + 3.2, ad) * (1 - smoothstep(edge + 6.5, edge + 10, ad));
      h -= 0.62 * along * across;
    }
  }
  return h;
}

let material = null;
function makeMaterial(ctx) {
  if (material) return material;
  // red laterite soil with grass, moss and leaf litter
  const albedo = pixelTexture(
    512,
    512,
    (u, v) => {
      const n = tileFbm2(u * 5, v * 5, 5, 5) * 0.5 + 0.5;
      const f = tileFbm2(u * 37, v * 37, 37, 3) * 0.5 + 0.5;
      const g = tileFbm2(u * 20 + 4.2, v * 20 - 1.7, 20, 4) * 0.5 + 0.5;
      // soil
      let r = 0.215 + n * 0.1 + f * 0.05;
      let gr = 0.135 + n * 0.07 + f * 0.035;
      let b = 0.09 + n * 0.04 + f * 0.028;
      // grass and moss patches: soft edges, or the ground reads as camouflage
      const k = smoothstep(0.25, 0.75, g) * 0.5;
      r = r * (1 - k) + (0.15 + f * 0.07) * k;
      gr = gr * (1 - k) + (0.23 + f * 0.11) * k;
      b = b * (1 - k) + (0.1 + f * 0.045) * k;
      // leaf litter: small warm flecks, soft enough not to read as speckle
      const l = tileFbm2(u * 90 + 9.1, v * 90 + 3.3, 90, 2) * 0.5 + 0.5;
      const lk = smoothstep(0.58, 0.9, l) * 0.28;
      r = r * (1 - lk) + 0.34 * lk;
      gr = gr * (1 - lk) + 0.22 * lk;
      b = b * (1 - lk) + 0.09 * lk;
      return [r, gr, b];
    },
    { aniso: 16 }
  );
  const normal = normalFromHeight(
    512,
    (u, v) => tileFbm2(u * 20, v * 20, 20, 4) * 0.5 + 0.5 + tileFbm2(u * 60, v * 60, 60, 2) * 0.18,
    1.5,
    { aniso: 16 }
  );
  material = new THREE.MeshPhysicalMaterial({
    specularIntensity: 0.5,
    map: albedo,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.94,
    metalness: 0,
  });
  applyWetness(material, { amount: 0.32, darken: 0.8, gloss: 0.34, farRough: 0.9, farNear: 38, farFar: 190 });
  // steep risers and cuttings show bare red soil; flats keep their cover
  patchMaterial(material, 'terrain-slope', (shader) => {
    shader.uniforms.uSlopeNoise = { value: ctx.mats.tex.noise };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uSlopeNoise;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  // a low sun at a grazing angle turns the tiling normal map into speckle on
  // the far hillside; flatten it with distance
  normal = normalize(mix(normal, nonPerturbedNormal, smoothstep(25.0, 130.0, length(vViewPosition)) * 0.92));
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  float tSlope = 1.0 - normalize(vWetWorldNormal).y;
  float tN = texture2D(uSlopeNoise, vWetWorldPos.xz * 0.045).r;
  float tBare = smoothstep(0.12, 0.34, tSlope + (tN - 0.5) * 0.14);
  vec3 tSoil = vec3(0.225, 0.125, 0.082) * (0.75 + 0.5 * texture2D(uSlopeNoise, vWetWorldPos.xz * 0.9).r);
  diffuseColor.rgb = mix(diffuseColor.rgb, tSoil, tBare * 0.85);
  // aerial perspective: the tiling speckle has to dissolve with distance
  float tDist = length(vViewPosition);
  float tMacro = texture2D(uSlopeNoise, vWetWorldPos.xz * 0.012).r;
  vec3 tAvg = mix(vec3(0.15, 0.175, 0.1), vec3(0.2, 0.175, 0.1), tMacro);
  diffuseColor.rgb = mix(diffuseColor.rgb, tAvg, smoothstep(14.0, 150.0, tDist) * 0.96);
}`
      );
  });
  return material;
}

function buildCorridor(ctx) {
  const group = new THREE.Group();
  group.name = 'terrain-corridor';
  const mat = makeMaterial(ctx);
  const chunkLen = 160;
  let rows = [];
  const flush = () => {
    if (rows.length < 2) return;
    const nr = rows.length;
    const pos = new Float32Array(nr * COLS * 3);
    const uv = new Float32Array(nr * COLS * 2);
    for (let r = 0; r < nr; r++) {
      for (let c = 0; c < COLS; c++) {
        const v = rows[r][c];
        const o = (r * COLS + c) * 3;
        pos[o] = v[0];
        pos[o + 1] = v[1];
        pos[o + 2] = v[2];
        uv[(r * COLS + c) * 2] = v[0] / 7;
        uv[(r * COLS + c) * 2 + 1] = v[2] / 7;
      }
    }
    const idx = new Uint32Array((nr - 1) * (COLS - 1) * 6);
    let k = 0;
    for (let r = 0; r < nr - 1; r++) {
      for (let c = 0; c < COLS - 1; c++) {
        const a = r * COLS + c, b = a + 1, d = a + COLS, e = d + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = b;
        idx[k++] = e;
        idx[k++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    group.add(m);
    rows = [];
  };
  const p = {};
  let nextChunk = st.sMin + chunkLen;
  for (let s = st.sMin; s <= st.sMax + ROW; s += ROW) {
    st.sample(s, p);
    const ext = corridorExtent(s);
    const hw = p.halfWidth + 0.3;
    const row = [];
    for (let c = 0; c < COLS; c++) {
      const t = (c / (COLS - 1)) * 2 - 1; // -1..1
      // the two inner columns hug the road edge, the rest spread out to the extent
      const at = Math.abs(t);
      const ad = at < 0.06 ? hw : hw + (ext - hw) * ((at - 0.06) / 0.94);
      const d = Math.sign(t) * ad;
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      let y = heightAt(x, z);
      if (at < 0.06) y -= 0.35; // sink under the road ribbon
      if (c === 0 || c === COLS - 1) y -= 0.7; // outer edge dives under the far grid
      row.push([x, y, z]);
    }
    rows.push(row);
    if (s >= nextChunk) {
      flush();
      nextChunk += chunkLen;
    }
  }
  flush();
  return group;
}

function buildFar(ctx) {
  const b = st.bounds;
  gx0 = b.minX - b.margin;
  gz0 = b.minZ - b.margin;
  gw = Math.ceil((b.maxX + b.margin - gx0) / FAR_CELL) + 1;
  gh = Math.ceil((b.maxZ + b.margin - gz0) / FAR_CELL) + 1;
  const mat = makeMaterial(ctx);
  const group = new THREE.Group();
  group.name = 'terrain-far';
  const TILE = 96;
  for (let tz = 0; tz < gh - 1; tz += TILE) {
    for (let tx = 0; tx < gw - 1; tx += TILE) {
      const w = Math.min(TILE, gw - 1 - tx), h = Math.min(TILE, gh - 1 - tz);
      const pos = new Float32Array((w + 1) * (h + 1) * 3);
      const uv = new Float32Array((w + 1) * (h + 1) * 2);
      for (let j = 0; j <= h; j++) {
        for (let i = 0; i <= w; i++) {
          const x = gx0 + (tx + i) * FAR_CELL, z = gz0 + (tz + j) * FAR_CELL;
          let y = heightAt(x, z);
          st.nearest(x, z, tmp);
          const ext = corridorExtent(tmp.s);
          if (tmp.dist < ext - 3) y -= 0.9; // hidden under the corridor ribbon
          const o = (j * (w + 1) + i) * 3;
          pos[o] = x;
          pos[o + 1] = y;
          pos[o + 2] = z;
          uv[(j * (w + 1) + i) * 2] = x / 7;
          uv[(j * (w + 1) + i) * 2 + 1] = z / 7;
        }
      }
      const idx = new Uint32Array(w * h * 6);
      let k = 0;
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          const a = j * (w + 1) + i, bb = a + 1, c = a + w + 1, d = c + 1;
          idx[k++] = a;
          idx[k++] = c;
          idx[k++] = bb;
          idx[k++] = bb;
          idx[k++] = c;
          idx[k++] = d;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true;
      group.add(m);
    }
  }
  return group;
}

export function build(ctx) {
  st = ctx.stage;
  const corridor = buildCorridor(ctx);
  const far = buildFar(ctx);
  ctx.scene.add(corridor, far);

  ctx.heightAt = heightAt;
  ctx.surfaceAt = (x, z, out = {}) => {
    st.surfaceAt(x, z, out);
    out.y = heightAt(x, z);
    const f = st.features;
    if (out.type === 'verge' && out.s > f.terraces.s0 && out.s < f.terraces.s1 && out.dist > out.halfWidth + 2.5) out.type = 'tea';
    return out;
  };
  ctx.terrain = { corridor, far, heightAt, material };
}

export function update(dt, ctx) {}
