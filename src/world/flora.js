// Flora: tea rows on the terraces, silver oaks, ferns, grass and moss on the
// banks and verges, far tree impostors and the layered distant hills.
//
// Placement rules
//   * nothing solid is closer than 1.2 m to the carriageway edge
//   * the 30 m approach to impact_tree stays clear of other colliders
//   * tea rows follow the bench contours: on the real stage every row is laid
//     along a level line of the smooth hillside field inside a bench tread, so
//     each tread carries four rows parallel to its riser
//   * LODs are keyed to the distance from the road, not to the camera: full
//     leaf clusters inside ~40 m, a cheap hedge mesh with a leaf normal map
//     beyond that, impostors only beyond 150 m
//   * big instanced sets are split into chunks so they frustum-cull

import * as THREE from 'three';
import { makeRng } from '../lib/rng.js';
import { applyWetness, patchMaterial } from '../lib/materials.js';
import { LAYER_NO_REFLECT } from '../lib/reflection.js';
import { dataTexture, pixelTexture, normalFromHeight } from '../lib/canvasTex.js';
import { fbm2, ridged2, smoothstep, clamp, tileFbm2 } from '../lib/noise.js';

const BENCH = 2.1; // bench height in metres (must match terrain.js)
const TIER_NEAR = 12; // m from the road edge: dense leaf clusters
const TIER_MID = 40; // m from the road edge: sparse leaf clusters, hedge mesh beyond
const TIER_IMPOSTOR = 150; // m from the road: impostors only beyond this
const CELL = 80; // tea chunk size in metres
const TEA_LEN = 1.46, TEA_WID = 1.1, TEA_HGT = 0.9; // one bush of a pruned row (overlaps its neighbours)

const uTime = { value: 0 };
const uHaze = { value: new THREE.Color(0x8a9399) };
const UP = new THREE.Vector3(0, 1, 0);

// --- small vector helpers (plain arrays, geometry build time only) ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

class GeoBuilder {
  constructor(withMist = false) {
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.col = [];
    this.idx = [];
    this.mist = withMist ? [] : null;
  }
  get count() {
    return this.pos.length / 3;
  }
  vert(x, y, z, nx, ny, nz, u, v, r, g, b, mist = 0) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(r, g, b);
    if (this.mist) this.mist.push(mist);
    return this.pos.length / 3 - 1;
  }
  tri(a, b, c) {
    this.idx.push(a, b, c);
  }
  quad(a, b, c, d) {
    this.idx.push(a, b, c, a, c, d);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    if (this.mist) g.setAttribute('aMist', new THREE.BufferAttribute(new Float32Array(this.mist), 1));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(this.idx), 1));
    return g;
  }
}

// --- procedural textures ----------------------------------------------------

/**
 * Stamp pointed leaf shapes into an RGBA buffer. `leaves` are in uv space:
 * { x, y, ang, len, wid, r, g, b }. Transparent texels keep the average leaf
 * colour so mip-mapping never drags a dark fringe into the alpha edge.
 */
function stampLeaves(size, leaves, { wrap = false, opaque = false } = {}) {
  const data = new Uint8Array(size * size * 4);
  const hgt = new Float32Array(size * size);
  let ar = 0, ag = 0, ab = 0;
  for (const l of leaves) {
    ar += l.r;
    ag += l.g;
    ab += l.b;
  }
  ar /= leaves.length;
  ag /= leaves.length;
  ab /= leaves.length;
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = ar * 255;
    data[i * 4 + 1] = ag * 255;
    data[i * 4 + 2] = ab * 255;
    data[i * 4 + 3] = opaque ? 255 : 0;
  }
  const reps = wrap ? [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] : [[0, 0]];
  for (const l of leaves) {
    const c = Math.cos(l.ang), s = Math.sin(l.ang);
    const R = l.len * 0.5 + l.wid * 0.5 + 2 / size;
    for (const [ox, oy] of reps) {
      const cx = l.x + ox, cy = l.y + oy;
      const px0 = Math.max(0, Math.floor((cx - R) * size)), px1 = Math.min(size - 1, Math.ceil((cx + R) * size));
      const py0 = Math.max(0, Math.floor((cy - R) * size)), py1 = Math.min(size - 1, Math.ceil((cy + R) * size));
      for (let py = py0; py <= py1; py++) {
        for (let px = px0; px <= px1; px++) {
          const u = (px + 0.5) / size - cx, v = (py + 0.5) / size - cy;
          const al = u * c + v * s, ac = -u * s + v * c;
          const t = al / l.len + 0.5;
          if (t <= 0 || t >= 1) continue;
          const prof = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.75) * l.wid * 0.5;
          const a = Math.abs(ac);
          if (a > prof) continue;
          const edge = 1 - a / Math.max(prof, 1e-5); // 0 at the margin, 1 on the midrib
          const o = (py * size + px) * 4;
          const k = 0.7 + 0.3 * edge + 0.24 * t;
          const rib = edge > 0.88 ? 1.14 : 1;
          data[o] = clamp(l.r * k * rib, 0, 1) * 255;
          data[o + 1] = clamp(l.g * k * rib, 0, 1) * 255;
          data[o + 2] = clamp(l.b * k * rib, 0, 1) * 255;
          data[o + 3] = 255;
          const h = 0.3 + 0.7 * Math.sqrt(edge);
          if (h > hgt[py * size + px]) hgt[py * size + px] = h;
        }
      }
    }
  }
  return { data, hgt, size };
}

function leafTexture(size, leaves, opts = {}) {
  const { data } = stampLeaves(size, leaves, opts);
  return dataTexture(size, size, data, {
    channels: 4,
    srgb: true,
    wrap: opts.wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping,
    aniso: 4,
    mip: true,
  });
}

function normalFromField(h, size, strength) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size, xp = (x + 1) % size;
      const ym = (y - 1 + size) % size, yp = (y + 1) % size;
      const dx = (h[y * size + xp] - h[y * size + xm]) * strength;
      const dy = (h[yp * size + x] - h[ym * size + x]) * strength;
      const il = 1 / Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      data[o] = (-dx * il * 0.5 + 0.5) * 255;
      data[o + 1] = (dy * il * 0.5 + 0.5) * 255;
      data[o + 2] = (il * 0.5 + 0.5) * 255;
      data[o + 3] = 255;
    }
  }
  return dataTexture(size, size, data, { channels: 4, srgb: false, wrap: THREE.RepeatWrapping, aniso: 4, mip: true });
}

const tint = (rng, base, spread) => {
  const k = 1 + rng.range(-spread, spread);
  return [clamp(base[0] * k + rng.range(-0.02, 0.03), 0, 1), clamp(base[1] * k, 0, 1), clamp(base[2] * k - rng.range(-0.015, 0.02), 0, 1)];
};

/** A spray of tea leaves: one card of a bush shows a dozen leaves. */
function teaSprigTexture(rng) {
  const leaves = [];
  // opaque hub: the dark inner core of the bush samples the centre of the card
  leaves.push({ x: 0.5, y: 0.5, ang: 0.5, len: 0.36, wid: 0.32, r: 0.16, g: 0.31, b: 0.1 });
  const n = 26;
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 * 2.4 + rng.range(-0.3, 0.3);
    const rad = rng.range(0.14, 0.33);
    const c = tint(rng, [0.2, 0.4, 0.115], 0.24);
    leaves.push({
      x: 0.5 + Math.cos(ang) * rad,
      y: 0.5 + Math.sin(ang) * rad,
      ang: ang + rng.range(-0.9, 0.9),
      len: rng.range(0.17, 0.25),
      wid: rng.range(0.075, 0.105),
      r: c[0], g: c[1], b: c[2],
    });
  }
  for (let i = 0; i < 8; i++) {
    const ang = rng.range(0, Math.PI * 2), rad = rng.range(0.15, 0.36);
    const c = tint(rng, [0.33, 0.5, 0.16], 0.15);
    leaves.push({
      x: 0.5 + Math.cos(ang) * rad,
      y: 0.5 + Math.sin(ang) * rad,
      ang: ang + rng.range(-0.6, 0.6),
      len: rng.range(0.1, 0.15),
      wid: rng.range(0.045, 0.06),
      r: c[0], g: c[1], b: c[2],
    });
  }
  return leafTexture(256, leaves);
}

/** One leaf filling the card: used by the real-geometry leaves near the anchor. */
function singleLeafTexture() {
  return leafTexture(64, [{ x: 0.5, y: 0.5, ang: Math.PI / 2, len: 0.98, wid: 0.56, r: 0.075, g: 0.14, b: 0.048 }]);
}

/** Silver oak: a pinnate spray, grey green with a paler underside. */
function oakSprayTexture(rng) {
  const leaves = [];
  leaves.push({ x: 0.5, y: 0.5, ang: Math.PI / 2, len: 0.95, wid: 0.022, r: 0.23, g: 0.2, b: 0.14 });
  const pairs = 34;
  for (let i = 0; i < pairs; i++) {
    const t = 0.05 + (i / pairs) * 0.9;
    const len = 0.18 * (1 - 0.4 * t) * rng.range(0.85, 1.12);
    for (const sg of [-1, 1]) {
      const a = Math.PI / 2 + sg * rng.range(0.85, 1.25);
      const c = tint(rng, [0.23, 0.39, 0.18], 0.2);
      leaves.push({
        x: 0.5 + Math.cos(a) * len * 0.5,
        y: t + Math.sin(a) * len * 0.5,
        ang: a,
        len,
        wid: len * 0.3,
        r: c[0], g: c[1], b: c[2],
      });
    }
  }
  return leafTexture(512, leaves);
}

/** A fern frond. The card is 0.3 m wide and 0.6 m long, so the leaflet angles
 *  are authored in uv space for that aspect. */
function fernFrondTexture(rng) {
  const leaves = [];
  leaves.push({ x: 0.5, y: 0.5, ang: Math.PI / 2, len: 0.97, wid: 0.035, r: 0.17, g: 0.28, b: 0.09 });
  const pairs = 18;
  for (let i = 0; i < pairs; i++) {
    const t = 0.05 + (i / pairs) * 0.9;
    const len = 0.5 * (1 - 0.72 * Math.pow(t, 1.25)) * rng.range(0.88, 1.08);
    for (const sg of [-1, 1]) {
      const a = Math.PI / 2 + sg * (1.33 - 0.28 * t);
      const c = tint(rng, [0.2, 0.43, 0.12], 0.2);
      leaves.push({
        x: 0.5 + Math.cos(a) * len * 0.5,
        y: t + Math.sin(a) * len * 0.5,
        ang: a,
        len,
        wid: 0.085 + 0.05 * (1 - t),
        r: c[0], g: c[1], b: c[2],
      });
    }
  }
  return leafTexture(128, leaves);
}

/** Opaque tileable leaf mass for the far hedge mesh, plus its normal map. */
function hedgeTextures(rng) {
  const size = 256;
  const leaves = [];
  for (let i = 0; i < 320; i++) {
    const c = tint(rng, [0.19, 0.37, 0.11], 0.28);
    leaves.push({
      x: rng.next(),
      y: rng.next(),
      ang: rng.range(0, Math.PI * 2),
      len: rng.range(0.1, 0.16),
      wid: rng.range(0.05, 0.072),
      r: c[0], g: c[1], b: c[2],
    });
  }
  const { data, hgt } = stampLeaves(size, leaves, { wrap: true, opaque: true });
  const map = dataTexture(size, size, data, { channels: 4, srgb: true, wrap: THREE.RepeatWrapping, aniso: 4, mip: true });
  return { map, normal: normalFromField(hgt, size, 2.6) };
}

function barkTextures() {
  const ridge = (u, v) => smoothstep(0.32, 0.72, tileFbm2(u * 12, v * 4, 4, 4) * 0.5 + 0.5);
  const map = pixelTexture(
    256,
    512,
    (u, v) => {
      const a = ridge(u, v);
      const b = tileFbm2(u * 30 + 5.1, v * 10 + 2.3, 10, 3) * 0.5 + 0.5;
      let r = 0.17 + 0.09 * a + 0.04 * b;
      let g = 0.155 + 0.085 * a + 0.036 * b;
      let bl = 0.14 + 0.075 * a + 0.032 * b;
      const li = smoothstep(0.66, 0.84, tileFbm2(u * 3 + 1.7, v * 3 - 0.4, 3, 3) * 0.5 + 0.5) * 0.42;
      r = r * (1 - li) + 0.27 * li;
      g = g * (1 - li) + 0.29 * li;
      bl = bl * (1 - li) + 0.25 * li;
      return [r, g, bl];
    },
    { aniso: 8 }
  );
  const normal = normalFromHeight(256, (u, v) => ridge(u, v) + tileFbm2(u * 30, v * 10, 10, 3) * 0.12, 2.0, { aniso: 8 });
  return { map, normal };
}

function mossTexture() {
  return pixelTexture(
    128,
    128,
    (u, v) => {
      const n = tileFbm2(u * 6, v * 6, 6, 4) * 0.5 + 0.5;
      const f = tileFbm2(u * 24 + 3.1, v * 24 - 1.2, 24, 2) * 0.5 + 0.5;
      const sp = smoothstep(0.7, 0.85, f);
      return [0.1 + n * 0.1 + sp * 0.08, 0.2 + n * 0.17 + sp * 0.1, 0.06 + n * 0.05 + sp * 0.03];
    },
    { aniso: 4 }
  );
}

/** A whole silver oak on a card: trunk plus layered foliage, for 150 m and beyond. */
function impostorTreeTexture(rng) {
  const leaves = [];
  leaves.push({ x: 0.5, y: 0.3, ang: Math.PI / 2, len: 0.58, wid: 0.06, r: 0.16, g: 0.14, b: 0.11 });
  const layers = [
    [0.46, 0.84], [0.57, 0.95], [0.68, 0.8], [0.79, 0.58], [0.89, 0.32],
  ];
  for (const [y, w] of layers) {
    const n = 12;
    for (let i = 0; i < n; i++) {
      const c = tint(rng, [0.21, 0.34, 0.19], 0.22);
      leaves.push({
        x: 0.5 + rng.range(-0.5, 0.5) * w,
        y: y + rng.range(-0.045, 0.045),
        ang: rng.range(0, Math.PI * 2),
        len: rng.range(0.11, 0.17),
        wid: rng.range(0.09, 0.14),
        r: c[0], g: c[1], b: c[2],
      });
    }
  }
  return leafTexture(128, leaves);
}

/** Silhouette of the farthest ridge: alpha is the skyline. Kept smooth on purpose. */
function ridgeTexture() {
  const w = 512, h = 128;
  const data = new Uint8Array(w * h * 4);
  for (let x = 0; x < w; x++) {
    const u = x / w;
    const sil = 0.5 + 0.32 * (fbm2(u * 4, 3.3, 3) * 0.5 + 0.5) + 0.06 * (fbm2(u * 12, 7.7, 2) * 0.5 + 0.5);
    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      const o = (y * w + x) * 4;
      const inside = v < sil ? 1 : 0;
      const k = 0.8 + 0.4 * fbm2(u * 20, v * 6, 3);
      data[o] = 24 * k;
      data[o + 1] = 36 * k;
      data[o + 2] = 26 * k;
      data[o + 3] = inside * 255;
    }
  }
  return dataTexture(w, h, data, { channels: 4, srgb: true, wrap: THREE.RepeatWrapping, aniso: 4, mip: true });
}

// --- shader patches ---------------------------------------------------------

/**
 * Leaf shading: bent normals are used on both faces of a card, a soft
 * translucency term lets the key light glow through leaves seen against it, and
 * a small sway keeps the foliage alive (driven by ctx.clock.t).
 */
function leafPatch(mat, { transl = 0.5, sway = 0.02, key = 'leaf' }) {
  patchMaterial(mat, `flora-${key}-${transl}-${sway}`, (shader) => {
    shader.uniforms.uFloraTransl = { value: transl };
    shader.uniforms.uFloraTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uFloraTime;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 fBase = instanceMatrix[3].xyz;
  float fPh = fBase.x * 0.37 + fBase.z * 0.29;
  float fAmp = ${sway.toFixed(4)} * max(transformed.y, 0.0);
  transformed.x += sin(uFloraTime * 1.7 + fPh + transformed.y * 2.1) * fAmp;
  transformed.z += cos(uFloraTime * 1.3 + fPh * 1.3 + transformed.x * 1.7) * fAmp * 0.7;
}
#endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uFloraTransl;`)
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
#ifdef DOUBLE_SIDED
  normal *= faceDirection; // bent normals: the same on both faces of a leaf card
#endif`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  vec3 fV = normalize(vViewPosition);
  #if NUM_DIR_LIGHTS > 0
    vec3 fL = directionalLights[0].direction;
    float fBack = pow(clamp(dot(-fV, fL) * 0.5 + 0.5, 0.0, 1.0), 3.0);
    float fAway = clamp(0.6 - 0.5 * dot(normal, fL), 0.0, 1.0);
    totalEmissiveRadiance += diffuseColor.rgb * directionalLights[0].color * (fBack * fAway * uFloraTransl);
  #endif
}`
      );
  });
}

/** Distant hills: own aerial perspective, plus mist pooled at the foot of every ridge. */
function hillPatch(mat) {
  patchMaterial(mat, 'flora-hills', (shader) => {
    shader.uniforms.uHillHaze = uHaze;
    shader.uniforms.uHillK = { value: 1 / 520 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aMist;\nvarying float vMist;\nvarying vec3 vHillPos;\nvarying vec3 vHillN;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vMist = aMist;
vHillPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vHillN = normalize(mat3(modelMatrix) * normal);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uHillHaze;\nuniform float uHillK;\nvarying float vMist;\nvarying vec3 vHillPos;\nvarying vec3 vHillN;`)
      .replace(
        '#include <fog_fragment>',
        `{
  float fDist = length(vHillPos - cameraPosition);
  float fHaze = 1.0 - exp(-fDist * uHillK);
  fHaze = clamp(fHaze + vMist * 0.55 * (1.0 - fHaze), 0.0, 1.0);
  // A ridge this far away is read through the haze, not by the key light: a cool
  // tone a little darker than the haze itself, shaped by the slope. This also
  // keeps the ridges consistent between dusk and night, because the haze colour
  // follows the fog.
  float fForm = 0.6 + 0.4 * clamp(normalize(vHillN).y, 0.0, 1.0);
  gl_FragColor.rgb = mix(uHillHaze * (0.16 * fForm), uHillHaze, fHaze);
}`
      );
  });
}

// --- geometry ---------------------------------------------------------------

/** Surface of a pruned tea bush: a rounded arch across the row, closed at the ends. */
function teaPoint(a, x, shrink = 1) {
  const ca = Math.cos(a), sa = Math.max(Math.sin(a), 0);
  const ex = 0.72;
  const ax = Math.abs(x) / (TEA_LEN / 2);
  const endK = ax > 0.8 ? 0.82 + 0.18 * Math.sqrt(Math.max(0, 1 - Math.pow((ax - 0.8) / 0.2, 2))) : 1;
  const k = shrink * endK;
  return [x, TEA_HGT * Math.pow(sa, ex) * k, (TEA_WID / 2) * Math.sign(ca) * Math.pow(Math.abs(ca), ex) * k];
}

function teaNormal(a, x) {
  const e = 0.03;
  const p0 = teaPoint(a, x), pa = teaPoint(a + e, x), px = teaPoint(a, x + e);
  return norm(cross(sub(px, p0), sub(pa, p0)));
}

/** Dark inner body of a bush so the leaf cards never show daylight through the row. */
function teaCore(gb, shrink, shade, AS = 6) {
  const XS = 2;
  for (let i = 0; i <= XS; i++) {
    const x = (-TEA_LEN / 2) * 0.86 + TEA_LEN * 0.86 * (i / XS);
    for (let j = 0; j <= AS; j++) {
      const a = 0.02 + (j / AS) * (Math.PI - 0.04);
      const p = teaPoint(a, x, shrink), n = teaNormal(a, x);
      gb.vert(p[0], p[1], p[2], n[0], n[1], n[2], 0.5, 0.5, shade, shade, shade);
    }
  }
  for (let i = 0; i < XS; i++) {
    for (let j = 0; j < AS; j++) {
      const a = i * (AS + 1) + j, b = a + 1, c = a + AS + 1, d = c + 1;
      gb.tri(a, c, b);
      gb.tri(b, c, d);
    }
  }
}

/** A bush made of leaf-cluster cards lying on the hedge surface with bent normals. */
function teaBushGeo(rng, { cards, size, coreSegs = 6 }) {
  const gb = new GeoBuilder();
  teaCore(gb, 0.8, 0.22, coreSegs);
  for (let i = 0; i < cards; i++) {
    const x = rng.range(-TEA_LEN / 2, TEA_LEN / 2);
    const a = rng.range(0.07, Math.PI - 0.07);
    const p = teaPoint(a, x), n = teaNormal(a, x);
    const t1 = norm(cross(n, [rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)]));
    const t2 = cross(n, t1);
    const rot = rng.range(0, Math.PI * 2);
    const U = [t1[0] * Math.cos(rot) + t2[0] * Math.sin(rot), t1[1] * Math.cos(rot) + t2[1] * Math.sin(rot), t1[2] * Math.cos(rot) + t2[2] * Math.sin(rot)];
    const V = [t2[0] * Math.cos(rot) - t1[0] * Math.sin(rot), t2[1] * Math.cos(rot) - t1[1] * Math.sin(rot), t2[2] * Math.cos(rot) - t1[2] * Math.sin(rot)];
    const tilt = rng.range(0.2, 0.85); // lean the card out of the surface
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    const V2 = [V[0] * ct + n[0] * st, V[1] * ct + n[1] * st, V[2] * ct + n[2] * st];
    const N2 = [n[0] * ct - V[0] * st, n[1] * ct - V[1] * st, n[2] * ct - V[2] * st];
    const bn = norm([n[0] * 0.62 + N2[0] * 0.3, n[1] * 0.62 + N2[1] * 0.3 + 0.28, n[2] * 0.62 + N2[2] * 0.3]);
    const h = (size * rng.range(0.82, 1.18)) / 2;
    const out = rng.range(0.0, 0.07);
    const c = [p[0] + n[0] * out, p[1] + n[1] * out, p[2] + n[2] * out];
    // lower cards sit in the shade of the ones above
    const shade = 0.5 + 0.55 * clamp(p[1] / TEA_HGT, 0, 1);
    const hue = rng.range(0.82, 1.16);
    const r = shade * hue * rng.range(0.9, 1.12), g = shade * hue, b = shade * hue * rng.range(0.84, 1.04);
    const flip = rng.chance(0.5) ? 1 : -1;
    const i0 = gb.vert(c[0] - U[0] * h - V2[0] * h, c[1] - U[1] * h - V2[1] * h, c[2] - U[2] * h - V2[2] * h, bn[0], bn[1], bn[2], 0.5 - 0.5 * flip, 0, r, g, b);
    const i1 = gb.vert(c[0] + U[0] * h - V2[0] * h, c[1] + U[1] * h - V2[1] * h, c[2] + U[2] * h - V2[2] * h, bn[0], bn[1], bn[2], 0.5 + 0.5 * flip, 0, r, g, b);
    const i2 = gb.vert(c[0] + U[0] * h + V2[0] * h, c[1] + U[1] * h + V2[1] * h, c[2] + U[2] * h + V2[2] * h, bn[0], bn[1], bn[2], 0.5 + 0.5 * flip, 1, r, g, b);
    const i3 = gb.vert(c[0] - U[0] * h + V2[0] * h, c[1] - U[1] * h + V2[1] * h, c[2] - U[2] * h + V2[2] * h, bn[0], bn[1], bn[2], 0.5 - 0.5 * flip, 1, r, g, b);
    gb.quad(i0, i1, i2, i3);
  }
  return gb.build();
}

/** Cheap far hedge: one arch strip, opaque, carrying the leaf normal map. */
function teaHedgeGeo() {
  const gb = new GeoBuilder();
  const AS = 5, XS = 2;
  let arc = 0, prev = null;
  for (let j = 0; j <= AS; j++) {
    const a = 0.02 + (j / AS) * (Math.PI - 0.04);
    const p = teaPoint(a, 0);
    if (prev) arc += Math.hypot(p[1] - prev[1], p[2] - prev[2]);
    prev = p;
    for (let i = 0; i <= XS; i++) {
      const x = (-TEA_LEN / 2) * 0.9 + TEA_LEN * 0.9 * (i / XS);
      const q = teaPoint(a, x), n = teaNormal(a, x);
      const shade = 0.45 + 0.6 * clamp(q[1] / TEA_HGT, 0, 1);
      gb.vert(q[0], q[1], q[2], n[0], n[1], n[2], x / 0.55, arc / 0.55, shade, shade, shade);
    }
  }
  for (let j = 0; j < AS; j++) {
    for (let i = 0; i < XS; i++) {
      const a = j * (XS + 1) + i, b = a + 1, c = a + XS + 1, d = c + 1;
      gb.tri(a, b, c);
      gb.tri(b, d, c);
    }
  }
  return gb.build();
}

/** Real leaf geometry (folded, pointed leaves) laid over the bushes next to the anchor. */
function teaLeafCloudGeo(rng, count) {
  const gb = new GeoBuilder();
  for (let i = 0; i < count; i++) {
    const x = rng.range(-TEA_LEN / 2, TEA_LEN / 2);
    const a = rng.range(0.1, Math.PI - 0.1);
    const p = teaPoint(a, x), n = teaNormal(a, x);
    const out = rng.range(0.02, 0.08);
    const c = [p[0] + n[0] * out, p[1] + n[1] * out, p[2] + n[2] * out];
    const t1 = norm(cross(n, [rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)]));
    const t2 = cross(n, t1);
    const rot = rng.range(0, Math.PI * 2);
    const ax = [t1[0] * Math.cos(rot) + t2[0] * Math.sin(rot), t1[1] * Math.cos(rot) + t2[1] * Math.sin(rot), t1[2] * Math.cos(rot) + t2[2] * Math.sin(rot)];
    const sd = cross(n, ax);
    const len = rng.range(0.045, 0.075), wid = len * rng.range(0.42, 0.55);
    const fold = wid * 0.2;
    const shade = 0.5 + 0.38 * clamp(p[1] / TEA_HGT, 0, 1);
    const hue = rng.range(0.74, 1.1);
    const yel = rng.range(0.9, 1.15); // some leaves are yellowed, some deep green
    const r = shade * hue * rng.range(0.85, 1.15) * yel, g = shade * hue, b = shade * hue * rng.range(0.75, 1.0);
    const nl = norm([n[0] * 0.55 + sd[0] * 0.35, n[1] * 0.55 + sd[1] * 0.35 + 0.3, n[2] * 0.55 + sd[2] * 0.35]);
    const nr = norm([n[0] * 0.55 - sd[0] * 0.35, n[1] * 0.55 - sd[1] * 0.35 + 0.3, n[2] * 0.55 - sd[2] * 0.35]);
    const nb = norm([n[0] * 0.6, n[1] * 0.6 + 0.3, n[2] * 0.6]);
    const i0 = gb.vert(c[0] - ax[0] * len * 0.5, c[1] - ax[1] * len * 0.5, c[2] - ax[2] * len * 0.5, nb[0], nb[1], nb[2], 0.5, 0.02, r * 0.85, g * 0.85, b * 0.85);
    const i1 = gb.vert(c[0] + ax[0] * len * 0.5, c[1] + ax[1] * len * 0.5, c[2] + ax[2] * len * 0.5, nb[0], nb[1], nb[2], 0.5, 0.98, r * 1.1, g * 1.1, b * 1.05);
    const i2 = gb.vert(c[0] - sd[0] * wid * 0.5 + n[0] * fold, c[1] - sd[1] * wid * 0.5 + n[1] * fold, c[2] - sd[2] * wid * 0.5 + n[2] * fold, nl[0], nl[1], nl[2], 0.03, 0.5, r, g, b);
    const i3 = gb.vert(c[0] + sd[0] * wid * 0.5 + n[0] * fold, c[1] + sd[1] * wid * 0.5 + n[1] * fold, c[2] + sd[2] * wid * 0.5 + n[2] * fold, nr[0], nr[1], nr[2], 0.97, 0.5, r, g, b);
    const i4 = gb.vert(c[0] - n[0] * fold * 0.5, c[1] - n[1] * fold * 0.5, c[2] - n[2] * fold * 0.5, nb[0], nb[1], nb[2], 0.5, 0.5, r * 1.12, g * 1.12, b * 1.1);
    gb.tri(i0, i2, i4);
    gb.tri(i2, i1, i4);
    gb.tri(i1, i3, i4);
    gb.tri(i3, i0, i4);
  }
  return gb.build();
}

/** One silver oak: bare tapered trunk, a few limbs, sparse layered canopy. */
function oakGeos(rng, variant) {
  const H = 11;
  const RAD = 8, HS = 9;
  const bark = new GeoBuilder(), leaf = new GeoBuilder();
  const ph1 = rng.range(0, 6.28), ph2 = rng.range(0, 6.28);
  const lean = rng.range(0.12, 0.3);
  const axis = (y) => {
    const t = clamp(y / H, 0, 1);
    return [Math.sin(t * 2.4 + ph1) * lean * t, Math.cos(t * 1.9 + ph2) * lean * 0.8 * t];
  };
  const radius = (y) => 0.34 * (1 - 0.62 * Math.pow(clamp(y / H, 0, 1), 0.85)) + 0.17 * Math.exp(-Math.max(y, 0) / 0.45);
  for (let j = 0; j <= HS; j++) {
    const y = -0.5 + (H + 0.5) * Math.pow(j / HS, 1.25);
    const [ax, az] = axis(y);
    const r = radius(y);
    for (let i = 0; i <= RAD; i++) {
      const a = (i / RAD) * Math.PI * 2;
      const cx = Math.cos(a), cz = Math.sin(a);
      const rr = r * (1 + 0.07 * Math.sin(a * 3 + y * 1.3 + ph1));
      bark.vert(ax + cx * rr, y, az + cz * rr, cx, 0.12, cz, (i / RAD) * 3, y / 0.9, 1, 1, 1);
    }
  }
  for (let j = 0; j < HS; j++) {
    for (let i = 0; i < RAD; i++) {
      const a = j * (RAD + 1) + i, b = a + 1, c = a + RAD + 1, d = c + 1;
      bark.tri(a, c, b);
      bark.tri(b, c, d);
    }
  }
  const tips = [];
  const nb = 5 + (variant % 2);
  for (let k = 0; k < nb; k++) {
    const f = k / (nb - 1);
    const y0 = H * (0.5 + 0.42 * f) + rng.range(-0.4, 0.4);
    const [ax, az] = axis(y0);
    const dir = k * 2.399 + rng.range(-0.4, 0.4);
    const elev = rng.range(0.22, 0.55);
    const len = rng.range(2.5, 4.2) * (1 - 0.3 * f);
    const r0 = 0.1 * (1 - 0.4 * f);
    const BR = 4, BS = 3;
    const base = bark.count;
    for (let j = 0; j <= BS; j++) {
      const t = j / BS;
      const out = len * t, up = len * (elev * t + 0.25 * t * t);
      const px = ax + Math.cos(dir) * out, py = y0 + up, pz = az + Math.sin(dir) * out;
      const r = r0 * (1 - 0.8 * t);
      const ux = -Math.sin(dir), uz = Math.cos(dir);
      const wx = Math.cos(dir) * 0.5, wz = Math.sin(dir) * 0.5;
      for (let i = 0; i <= BR; i++) {
        const a = (i / BR) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const cx = ux * ca + wx * sa, cy = 0.85 * sa, cz = uz * ca + wz * sa;
        bark.vert(px + cx * r, py + cy * r, pz + cz * r, cx, cy, cz, (i / BR) * 2, (t * len) / 0.9, 1, 1, 1);
      }
    }
    for (let j = 0; j < BS; j++) {
      for (let i = 0; i < BR; i++) {
        const a = base + j * (BR + 1) + i, b = a + 1, c = a + BR + 1, d = c + 1;
        bark.tri(a, c, b);
        bark.tri(b, c, d);
      }
    }
    tips.push([ax + Math.cos(dir) * len, y0 + len * (elev + 0.25), az + Math.sin(dir) * len, len, f]);
  }
  // canopy: layered tiers of leaf sprays. Every tier mixes flat sprays, drooping
  // rim sprays and a few upright ones so it reads as a volume from any side.
  const card = (cx, cy, cz, size, shade, tilt) => {
    const yaw = rng.range(0, 6.283);
    const U = [Math.cos(yaw), 0, Math.sin(yaw)];
    const V = [-Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt)];
    const N = cross(U, V);
    const h = size / 2;
    const hue = rng.range(0.8, 1.2);
    const r = shade * hue * rng.range(0.88, 1.14), g = shade * hue, b = shade * hue * rng.range(0.82, 1.04);
    const corner = (su, sv) => {
      const n = norm([N[0] * 0.3 + U[0] * su * 0.22 + V[0] * sv * 0.22, 0.78, N[2] * 0.3 + U[2] * su * 0.22 + V[2] * sv * 0.22]);
      return leaf.vert(cx + (U[0] * su + V[0] * sv) * h, cy + (U[1] * su + V[1] * sv) * h, cz + (U[2] * su + V[2] * sv) * h, n[0], n[1], n[2], 0.5 + 0.5 * su, 0.5 + 0.5 * sv, r, g, b);
    };
    const k0 = corner(-1, -1), k1 = corner(1, -1), k2 = corner(1, 1), k3 = corner(-1, 1);
    leaf.quad(k0, k1, k2, k3);
  };
  for (const [tx, ty, tz, len, f] of tips) {
    const reach = 1.3 + len * 0.5;
    for (let i = 0; i < 32; i++) {
      const a = rng.range(0, 6.283), rr = Math.sqrt(rng.next()) * reach;
      const rim = rr / reach;
      const tilt = rim > 0.55 ? rng.range(0.45, 1.25) * (rng.chance(0.5) ? 1 : -1) : rng.range(-0.4, 0.4);
      card(tx + Math.cos(a) * rr, ty + rng.range(-0.9, 0.45) - rim * 0.6, tz + Math.sin(a) * rr, rng.range(0.55, 1.05), 0.68 + 0.34 * f, tilt);
    }
  }
  const [tx0, tz0] = axis(H);
  for (let i = 0; i < 34; i++) {
    const a = rng.range(0, 6.283), rr = Math.sqrt(rng.next()) * 2.3;
    const rim = rr / 2.3;
    card(tx0 + Math.cos(a) * rr, H + rng.range(-1.2, 0.8) - rim * 0.5, tz0 + Math.sin(a) * rr, rng.range(0.55, 1.0), 1.02, rim > 0.5 ? rng.range(0.4, 1.2) * rng.sign() : rng.range(-0.4, 0.4));
  }
  return { bark: bark.build(), leaf: leaf.build(), height: H };
}

/** Grass tuft: a few tapered, arching blades. Normals point up so it lights like the ground. */
function grassTuftGeo(rng, blades) {
  const gb = new GeoBuilder();
  for (let b = 0; b < blades; b++) {
    const ang = (b / blades) * Math.PI * 2 + rng.range(-0.5, 0.5);
    const r0 = rng.range(0.01, 0.12);
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const wx = -dz, wz = dx;
    const bx = dx * r0, bz = dz * r0;
    const lean = rng.range(0.18, 0.6);
    const h = rng.range(0.22, 0.48);
    const w = rng.range(0.012, 0.022);
    const nx = dx * 0.22, ny = 0.97, nz = dz * 0.22;
    const c0 = [0.03, 0.065, 0.018], c1 = [0.085, 0.17, 0.045], c2 = [0.16, 0.26, 0.075];
    const k = rng.range(0.8, 1.2);
    const i0 = gb.vert(bx - wx * w, 0, bz - wz * w, nx, ny, nz, 0, 0, c0[0] * k, c0[1] * k, c0[2] * k);
    const i1 = gb.vert(bx + wx * w, 0, bz + wz * w, nx, ny, nz, 1, 0, c0[0] * k, c0[1] * k, c0[2] * k);
    const mx = bx + dx * lean * h * 0.42, mz = bz + dz * lean * h * 0.42, my = h * 0.56;
    const i2 = gb.vert(mx - wx * w * 0.62, my, mz - wz * w * 0.62, nx, ny, nz, 0, 0.5, c1[0] * k, c1[1] * k, c1[2] * k);
    const i3 = gb.vert(mx + wx * w * 0.62, my, mz + wz * w * 0.62, nx, ny, nz, 1, 0.5, c1[0] * k, c1[1] * k, c1[2] * k);
    const i4 = gb.vert(bx + dx * lean * h, h, bz + dz * lean * h, nx, ny, nz, 0.5, 1, c2[0] * k, c2[1] * k, c2[2] * k);
    gb.tri(i0, i1, i3);
    gb.tri(i0, i3, i2);
    gb.tri(i2, i3, i4);
  }
  return gb.build();
}

/** Fern: arching fronds carrying the pinnate frond texture. */
function fernGeo(rng, fronds) {
  const gb = new GeoBuilder();
  for (let f = 0; f < fronds; f++) {
    const ang = (f / fronds) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const wx = -dz, wz = dx;
    const len = rng.range(0.5, 0.82), rise = rng.range(0.45, 0.8), w = 0.15;
    const k = rng.range(0.8, 1.15);
    const rows = [];
    for (let j = 0; j <= 2; j++) {
      const t = j / 2;
      const out = 0.03 + len * t;
      const y = rise * len * (1.9 * t - 1.45 * t * t);
      const ww = w * (0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t + 0.25)));
      const nx = dx * 0.25, ny = 0.95, nz = dz * 0.25;
      const s = 0.55 + 0.5 * t;
      rows.push([
        gb.vert(dx * out - wx * ww, y, dz * out - wz * ww, nx, ny, nz, 0, t, 0.8 * s * k, s * k, 0.85 * s * k),
        gb.vert(dx * out + wx * ww, y, dz * out + wz * ww, nx, ny, nz, 1, t, 0.8 * s * k, s * k, 0.85 * s * k),
      ]);
    }
    gb.quad(rows[0][0], rows[0][1], rows[1][1], rows[1][0]);
    gb.quad(rows[1][0], rows[1][1], rows[2][1], rows[2][0]);
  }
  return gb.build();
}

/** Moss cushion: a low dome that hugs the bank. */
function mossGeo() {
  const gb = new GeoBuilder();
  const RS = 6;
  const ring = (r, y, shade) => {
    for (let i = 0; i <= RS; i++) {
      const a = (i / RS) * Math.PI * 2;
      const cx = Math.cos(a), cz = Math.sin(a);
      const n = norm([cx * r * 0.8, 0.75, cz * r * 0.8]);
      gb.vert(cx * r, y, cz * r, n[0], n[1], n[2], cx * r * 0.5 + 0.5, cz * r * 0.5 + 0.5, shade, shade, shade);
    }
  };
  ring(1, 0, 0.5);
  ring(0.62, 0.72, 0.85);
  const top = gb.vert(0, 1, 0, 0, 1, 0, 0.5, 0.5, 1, 1, 1);
  for (let i = 0; i < RS; i++) {
    gb.tri(i, RS + 1 + i, i + 1);
    gb.tri(i + 1, RS + 1 + i, RS + 2 + i);
    gb.tri(RS + 1 + i, top, RS + 2 + i);
  }
  return gb.build();
}

/** Two crossed cards: a tree impostor. */
function impostorGeo() {
  const gb = new GeoBuilder();
  const quad = (ax, az) => {
    const i0 = gb.vert(-ax, 0, -az, 0, 1, 0, 0, 0, 1, 1, 1);
    const i1 = gb.vert(ax, 0, az, 0, 1, 0, 1, 0, 1, 1, 1);
    const i2 = gb.vert(ax, 2, az, 0, 1, 0, 1, 1, 1, 1, 1);
    const i3 = gb.vert(-ax, 2, -az, 0, 1, 0, 0, 1, 1, 1, 1);
    gb.quad(i0, i1, i2, i3);
  };
  quad(0.5, 0);
  quad(0, 0.5);
  return gb.build();
}

// --- placement --------------------------------------------------------------

function instancedChunks(scene, geo, mat, items, { cell = 0, chunkLen = 0, sMin = 0, cast = false, name = 'set' }) {
  const buckets = new Map();
  for (const it of items) {
    const key = cell > 0 ? `${Math.floor(it.x / cell)}_${Math.floor(it.z / cell)}` : String(Math.floor((it.s - sMin) / chunkLen));
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = []));
    b.push(it);
  }
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), Q2 = new THREE.Quaternion();
  const P = new THREE.Vector3(), S = new THREE.Vector3(), N = new THREE.Vector3(), C = new THREE.Color();
  const meshes = [];
  for (const [key, list] of buckets) {
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      P.set(it.x, it.y, it.z);
      if (it.ny !== undefined) {
        N.set(it.nx, it.ny, it.nz).normalize();
        Q.setFromUnitVectors(UP, N);
        Q.multiply(Q2.setFromAxisAngle(UP, it.rot || 0));
      } else {
        Q.setFromAxisAngle(UP, it.rot || 0);
      }
      S.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      mesh.setMatrixAt(i, M.compose(P, Q, S));
      mesh.setColorAt(i, C.setRGB(it.r ?? 1, it.g ?? 1, it.b ?? 1));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    mesh.name = `${name}-${key}`;
    if (mesh.computeBoundingSphere) mesh.computeBoundingSphere();
    scene.add(mesh);
    meshes.push(mesh);
  }
  return meshes;
}

/** Tea rows: level lines of the hillside field inside every bench tread. */
function placeTea(ctx, st, rng, hasTerraces) {
  const F = st.features;
  const out = [];
  const p = {}, q = {};
  const SPACING = 1.3;
  const push = (x, z, tx, tz, edge) => {
    st.nearest(x, z, q);
    const y = ctx.heightAt(x, z);
    const e = 0.7;
    const gx = (ctx.heightAt(x + e, z) - ctx.heightAt(x - e, z)) / (2 * e);
    const gz = (ctx.heightAt(x, z + e) - ctx.heightAt(x, z - e)) / (2 * e);
    const jx = rng.range(-0.05, 0.05), jz = rng.range(-0.05, 0.05);
    const hue = rng.range(0.84, 1.14);
    out.push({
      x: x + jx, y: y - 0.04, z: z + jz,
      rot: Math.atan2(-tz, tx) + rng.range(-0.05, 0.05),
      sx: rng.range(0.95, 1.08), sy: rng.range(0.86, 1.06), sz: rng.range(0.9, 1.08),
      nx: -gx, ny: 1, nz: -gz,
      r: hue * rng.range(0.9, 1.12), g: hue, b: hue * rng.range(0.85, 1.05),
      s: q.s, edge, tier: edge < TIER_NEAR ? 0 : edge < TIER_MID ? 1 : 2,
    });
  };
  if (hasTerraces) {
    const T = F.terraces;
    const tw = (s) => smoothstep(T.s0 - 30, T.s0 + 20, s) * (1 - smoothstep(T.s1 - 20, T.s1 + 30, s));
    const fl = st.fallLine;
    const D = { x: -fl.z, z: fl.x };
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let s = T.s0 - 20; s < T.s1 + 20; s += 4) {
      st.sample(s, p);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const R = Math.hypot(x1 - x0, z1 - z0) / 2 + 55;
    const ROWS = [0.1, 0.25, 0.4, 0.55]; // fractions of a bench step: four rows per tread
    for (let u = -R; u <= R; u += SPACING) {
      const ox = cx + D.x * u, oz = cz + D.z * u;
      let prev = null, pv = 0;
      for (let v = -R; v <= R; v += 0.45) {
        const b = st.baseHeight(ox + fl.x * v, oz + fl.z * v, null);
        if (prev !== null) {
          const k0 = Math.floor(prev / BENCH), k1 = Math.floor(b / BENCH);
          for (let k = Math.min(k0, k1); k <= Math.max(k0, k1); k++) {
            for (const f of ROWS) {
              const L = (k + f) * BENCH;
              if ((prev - L) * (b - L) >= 0) continue;
              let a = pv, bb = v, fa = prev - L;
              for (let it = 0; it < 7; it++) {
                const m = (a + bb) / 2;
                const fm = st.baseHeight(ox + fl.x * m, oz + fl.z * m, null) - L;
                if (fa * fm <= 0) bb = m;
                else { a = m; fa = fm; }
              }
              const mv = (a + bb) / 2, mx = ox + fl.x * mv, mz = oz + fl.z * mv;
              st.nearest(mx, mz, q);
              const edge = q.halfWidth + 0.5, ad = Math.abs(q.d);
              if (q.dist < q.halfWidth + 2.4 || q.dist > q.halfWidth + 47) continue;
              if (tw(q.s) * smoothstep(edge + 2, edge + 11, ad) < 0.55) continue; // only on real benches
              // row direction = the contour of the field here
              const gx = st.baseHeight(mx + 0.7, mz, null) - st.baseHeight(mx - 0.7, mz, null);
              const gz = st.baseHeight(mx, mz + 0.7, null) - st.baseHeight(mx, mz - 0.7, null);
              const gl = Math.hypot(gx, gz) || 1;
              push(mx, mz, -gz / gl, gx / gl, q.dist - q.halfWidth);
            }
          }
        }
        prev = b;
        pv = v;
      }
    }
  } else {
    // no benches here (the lookdev mini stage): rows parallel to the road
    const sA = st.sMin - 25, sB = st.sMax + 25;
    for (let d = 4.6; d <= 45; d += 2.1) {
      for (const side of [-1, 1]) {
        for (let s = sA; s <= sB; s += SPACING) {
          st.sample(s, p);
          const x = p.x + p.rx * side * (p.halfWidth + d), z = p.z + p.rz * side * (p.halfWidth + d);
          st.nearest(x, z, q);
          if (q.dist < q.halfWidth + 2.4 || q.dist > q.halfWidth + 47) continue;
          push(x, z, p.tx, p.tz, q.dist - q.halfWidth);
        }
      }
    }
  }
  return out;
}

function placeTrees(ctx, st, rng, isMini) {
  const F = st.features;
  const list = [];
  const p = {}, q = {};
  const IMPACT_S = 560;
  // the shed is solid and belongs to props.js: keep trunks out of it
  let shed = null;
  if (F.shed && !isMini) {
    st.sample(F.shed.s, p);
    shed = { x: p.x + p.rx * F.shed.side * F.shed.offset, z: p.z + p.rz * F.shed.side * F.shed.offset };
  }
  const ok = (x, z) => {
    st.nearest(x, z, q);
    if (q.dist < q.halfWidth + 2.6) return false;
    if (!isMini && q.s > IMPACT_S - 38 && q.s < IMPACT_S + 6 && Math.abs(q.d) < 16) return false; // clean impact run
    if (isMini && x > -34 && x < 14 && z < -2 && z > -28) return false; // lookdev cameras stand here
    if (shed && Math.hypot(x - shed.x, z - shed.z) < 10) return false;
    return true;
  };
  const add = (x, z, o = {}) => {
    const y = ctx.heightAt(x, z);
    const t = {
      x, y: y - 0.1, z,
      rot: o.rot ?? rng.range(0, 6.283),
      sx: o.sx ?? 1, sy: o.sy ?? 1, sz: o.sz ?? 1,
      r: o.r ?? 0.3 + rng.range(0, 0.07),
      name: o.name || null,
      variant: o.variant ?? rng.int(0, 2),
      tintK: rng.range(0.85, 1.1),
    };
    list.push(t);
    return t;
  };
  // the impact test tree: on the ridge straight, 4.5 m right of the centreline
  st.sample(IMPACT_S, p);
  add(p.x + p.rx * 4.5, p.z + p.rz * 4.5, { name: 'impact_tree', r: 0.34, rot: 0.6, variant: 0 });
  const O = F.oaks;
  if (O && O.s1 > O.s0) {
    let k = 0;
    for (let s = O.s0 + 2; s < O.s1; s += 9) {
      const side = k++ % 2 ? 1 : -1;
      st.sample(s, p);
      const d = side * (p.halfWidth + 2.7 + rng.range(0, 3.4));
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      if (ok(x, z)) add(x, z, { sy: rng.range(0.8, 1.25), sx: rng.range(0.9, 1.1), sz: rng.range(0.9, 1.1) });
    }
    for (let s = O.s0; s < O.s1; s += 13) {
      st.sample(s, p);
      const side = rng.sign();
      const d = side * (p.halfWidth + 8 + rng.range(0, 12));
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      if (ok(x, z)) add(x, z, { sy: rng.range(0.75, 1.25), sx: rng.range(0.9, 1.15), sz: rng.range(0.9, 1.15) });
    }
  }
  const sA = st.sMin + 20 - (isMini ? 45 : 0), sB = st.sMax - 20 + (isMini ? 45 : 0);
  for (let s = sA; s < sB; s += 34) {
    st.sample(s, p);
    for (const side of [-1, 1]) {
      if (rng.chance(0.5)) continue;
      const d = side * (p.halfWidth + 3.5 + rng.range(0, 9));
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      if (ok(x, z)) add(x, z, { sy: rng.range(0.75, 1.25), sx: rng.range(0.9, 1.15), sz: rng.range(0.9, 1.15) });
    }
  }
  return { list, add, ok };
}

function scatterVerge(ctx, st, rng, hasTerraces) {
  const F = st.features;
  const grass = [], ferns = [], moss = [];
  const p = {}, q = {};
  const sA = st.sMin - (F.mini ? 30 : 0), sB = st.sMax + (F.mini ? 30 : 0);
  const probe = (s, side, edgeDist) => {
    st.sample(s, p);
    const x = p.x + p.rx * side * (p.halfWidth + edgeDist), z = p.z + p.rz * side * (p.halfWidth + edgeDist);
    st.nearest(x, z, q);
    if (q.dist < q.halfWidth + 0.22) return null;
    if (Math.abs(q.s - F.splash.s) < F.splash.halfLen + 1.5 && q.dist < q.halfWidth + 1.7) return null; // the ford
    const y = ctx.heightAt(x, z);
    const e = 0.5;
    const gx = (ctx.heightAt(x + e, z) - ctx.heightAt(x - e, z)) / (2 * e);
    const gz = (ctx.heightAt(x, z + e) - ctx.heightAt(x, z - e)) / (2 * e);
    return { x, y, z, s: q.s, nx: -gx, ny: 1, nz: -gz, slope: Math.hypot(gx, gz) };
  };
  const hue = () => {
    const k = rng.range(0.8, 1.2);
    return [k * rng.range(0.85, 1.15), k, k * rng.range(0.82, 1.05)];
  };
  const addGrass = (b, k = 1) => {
    const c = hue();
    grass.push({ ...b, rot: rng.range(0, 6.283), sx: k * rng.range(0.8, 1.4), sy: k * rng.range(0.75, 1.35), sz: k * rng.range(0.8, 1.4), r: c[0], g: c[1], b: c[2] });
  };
  const addFern = (b, k = 1) => {
    const c = hue();
    ferns.push({ ...b, rot: rng.range(0, 6.283), sx: k * rng.range(0.8, 1.3), sy: k * rng.range(0.8, 1.25), sz: k * rng.range(0.8, 1.3), r: c[0], g: c[1], b: c[2] });
  };
  const addMoss = (b, k = 1) => {
    const c = hue();
    const w = k * rng.range(0.28, 0.8);
    moss.push({ ...b, y: b.y - 0.02, rot: rng.range(0, 6.283), sx: w, sy: w * rng.range(0.14, 0.3), sz: w * rng.range(0.7, 1.3), r: c[0], g: c[1], b: c[2] });
  };
  for (let s = sA; s < sB; s += 0.9) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const b = probe(s + rng.range(-0.4, 0.4), side, 0.25 + 3.4 * Math.pow(rng.next(), 1.6));
        if (b) addGrass(b, 1.25);
      }
      if (rng.chance(0.45)) {
        const b = probe(s, side, 2 + 8 * rng.next());
        if (b) addGrass(b, 1.4);
      }
      if (rng.chance(0.22)) {
        const b = probe(s, side, 1.2 + 8 * Math.pow(rng.next(), 1.5));
        if (b) addFern(b);
      }
      if (rng.chance(0.28)) {
        const b = probe(s, side, 0.35 + 5 * Math.pow(rng.next(), 1.4));
        if (b) addMoss(b);
      }
    }
  }
  // banks, cuttings and risers: ferns, moss and long grass where the ground is steep
  for (let s = sA; s < sB; s += 2.4) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const b = probe(s + rng.range(-1, 1), side, 1.5 + 12 * rng.next());
        if (!b || b.slope < 0.3) continue;
        addFern(b, 1.1);
        addMoss(b, 1.2);
        if (rng.chance(0.7)) addGrass(b, 1.3);
      }
    }
  }
  // terrace risers: the steep banks between the tea benches get ferns, moss and
  // long grass, so no bank in the terrace zone is bare
  if (hasTerraces) {
    const T = F.terraces;
    const p2 = {};
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let s = T.s0 - 20; s < T.s1 + 20; s += 4) {
      st.sample(s, p2);
      x0 = Math.min(x0, p2.x); x1 = Math.max(x1, p2.x);
      z0 = Math.min(z0, p2.z); z1 = Math.max(z1, p2.z);
    }
    for (let x = x0 - 50; x <= x1 + 50; x += 2.6) {
      for (let z = z0 - 50; z <= z1 + 50; z += 2.6) {
        const jx = x + rng.range(-1.1, 1.1), jz = z + rng.range(-1.1, 1.1);
        st.nearest(jx, jz, q);
        if (q.dist < q.halfWidth + 1.4 || q.dist > q.halfWidth + 47) continue;
        const y = ctx.heightAt(jx, jz);
        const e = 0.6;
        const gx = (ctx.heightAt(jx + e, jz) - ctx.heightAt(jx - e, jz)) / (2 * e);
        const gz = (ctx.heightAt(jx, jz + e) - ctx.heightAt(jx, jz - e)) / (2 * e);
        if (Math.hypot(gx, gz) < 0.34) continue;
        const b = { x: jx, y, z: jz, s: q.s, nx: -gx, ny: 1, nz: -gz };
        const pick = rng.next();
        if (pick < 0.4) addFern(b, 1.15);
        else if (pick < 0.75) addMoss(b, 1.3);
        else addGrass(b, 1.4);
      }
    }
  }
  return { grass, ferns, moss, addMoss };
}

// --- build ------------------------------------------------------------------

export function build(ctx) {
  const st = ctx.stage;
  const scene = ctx.scene;
  const F = st.features;
  const isMini = !!F.mini;
  const hasTerraces = !!(F.terraces && F.terraces.s1 - F.terraces.s0 > 50);
  const applyWet = (ctx.mats && ctx.mats.applyWetness) || applyWetness;
  const rng = makeRng(4242);
  const rTree = rng.fork(11), rTea = rng.fork(22), rVerge = rng.fork(33), rGeo = rng.fork(44), rFar = rng.fork(55);

  // ---- materials ---------------------------------------------------------
  const sprigTex = teaSprigTexture(rGeo.fork(1));
  const leafTex = singleLeafTexture();
  const oakTex = oakSprayTexture(rGeo.fork(2));
  const fernTex = fernFrondTexture(rGeo.fork(3));
  const hedge = hedgeTextures(rGeo.fork(4));
  const bark = barkTextures();
  const mossTex = mossTexture();

  const teaMat = new THREE.MeshStandardMaterial({
    map: sprigTex, alphaTest: 0.3, side: THREE.DoubleSide, vertexColors: true, roughness: 0.82, metalness: 0,
    // tea is a dark green crop: at 1.5 m the sprigs were reading as bright plastic
    color: new THREE.Color(0.56, 0.6, 0.56),
  });
  applyWet(teaMat, { amount: 0.55, darken: 0.66, gloss: 0.62, up: 0.6 });
  leafPatch(teaMat, { transl: 0.35, sway: 0.012, key: 'tea' });

  const heroMat = new THREE.MeshStandardMaterial({
    map: leafTex, alphaTest: 0.5, side: THREE.DoubleSide, vertexColors: true, roughness: 0.78, metalness: 0,
    // tea leaves are dark: at 1.5 m the whole bush was reading as bright plastic
    color: new THREE.Color(0.5, 0.52, 0.5),
  });
  applyWet(heroMat, { amount: 0.45, darken: 0.74, gloss: 0.62, up: 0.5 });
  leafPatch(heroMat, { transl: 0.16, sway: 0.012, key: 'hero' });

  const hedgeMat = new THREE.MeshStandardMaterial({
    map: hedge.map, normalMap: hedge.normal, normalScale: new THREE.Vector2(1.4, 1.4), vertexColors: true, roughness: 0.7, metalness: 0,
  });
  applyWet(hedgeMat, { amount: 0.7, darken: 0.62, gloss: 0.25, up: 0.8 });

  const barkMat = new THREE.MeshStandardMaterial({
    map: bark.map, normalMap: bark.normal, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 0.9, metalness: 0,
  });
  applyWet(barkMat, { amount: 0.55, darken: 0.6, gloss: 0.3, up: 0.35 });

  const canopyMat = new THREE.MeshStandardMaterial({
    map: oakTex, alphaTest: 0.3, side: THREE.DoubleSide, vertexColors: true, roughness: 0.6, metalness: 0,
  });
  applyWet(canopyMat, { amount: 0.6, darken: 0.66, gloss: 0.5, up: 0.6 });
  leafPatch(canopyMat, { transl: 0.45, sway: 0.004, key: 'oak' });

  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, side: THREE.DoubleSide, vertexColors: true, roughness: 0.7, metalness: 0,
  });
  applyWet(grassMat, { amount: 0.6, darken: 0.68, gloss: 0.5, up: 0.6 });
  leafPatch(grassMat, { transl: 0.5, sway: 0.09, key: 'grass' });

  const fernMat = new THREE.MeshStandardMaterial({
    map: fernTex, alphaTest: 0.32, side: THREE.DoubleSide, vertexColors: true, roughness: 0.62, metalness: 0,
  });
  applyWet(fernMat, { amount: 0.6, darken: 0.66, gloss: 0.5, up: 0.6 });
  leafPatch(fernMat, { transl: 0.5, sway: 0.05, key: 'fern' });

  const mossMat = new THREE.MeshStandardMaterial({ map: mossTex, vertexColors: true, roughness: 0.92, metalness: 0 });
  applyWet(mossMat, { amount: 0.6, darken: 0.62, gloss: 0.3, up: 0.8 });

  const impostorMat = new THREE.MeshStandardMaterial({
    map: impostorTreeTexture(rGeo.fork(5)), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.9, metalness: 0, fog: false,
  });
  hillPatch(impostorMat); // far trees sink into the same haze as the ridges

  const hillMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, fog: false });
  hillPatch(hillMat);
  const ridgeMat = new THREE.MeshStandardMaterial({
    map: ridgeTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1, metalness: 0, fog: false,
  });
  hillPatch(ridgeMat);

  // ---- silver oaks -------------------------------------------------------
  const trees = placeTrees(ctx, st, rTree, isMini);
  const variants = [0, 1, 2].map((v) => oakGeos(rGeo.fork(10 + v), v));
  const variantItems = [[], [], []];
  const collider = (t) => {
    const y = ctx.heightAt(t.x, t.z);
    ctx.colliders.add({ type: 'capsule', x: t.x, z: t.z, r: t.r, y0: y - 1, y1: y + 7 * t.sy, name: t.name });
  };
  const emitTree = (t) => {
    t.r = t.r;
    t.sx *= t.r / 0.34;
    t.sz *= t.r / 0.34;
    t.r1 = t.tintK * 1.0;
    t.g1 = t.tintK;
    t.b1 = t.tintK * 0.96;
    variantItems[t.variant].push(t);
    collider(t);
  };

  // ---- tea ---------------------------------------------------------------
  let tea = placeTea(ctx, st, rTea, hasTerraces);
  const clearOfTrunks = (list) => list.filter((b) => !trees.list.some((t) => Math.hypot(b.x - t.x, b.z - t.z) < 1.25));
  tea = clearOfTrunks(tea);

  // anchor: a tea bush beside a silver oak trunk, 1.5 m from the foliage_close
  // camera. That view parks the car at terraces.s0 + 90 with its headlights on,
  // so the anchor sits a little further down the road, out of the beam.
  const anchorTarget = isMini ? 62 : F.terraces.s0 + 118;
  let anchorBush = null, anchorCost = 1e9;
  for (const b of tea) {
    const cost = Math.abs(b.s - anchorTarget) + Math.max(0, b.edge - 9) * 3 + (b.tier === 0 ? 0 : 4);
    if (cost < anchorCost) {
      anchorCost = cost;
      anchorBush = b;
    }
  }
  let anchor = null;
  if (anchorBush) {
    const b = anchorBush;
    const p = {};
    st.sample(b.s, p);
    // outward = away from the road
    let ox = b.x - p.x, oz = b.z - p.z;
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol;
    oz /= ol;
    // camera: 1.5 m from the bush, on the same level, looking across the row so
    // the frame shows the hedge and the trunk rather than the next row's leaves
    const rowX = Math.cos(b.rot), rowZ = -Math.sin(b.rot);
    let spot = null, bestScore = 1e9;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const cx = b.x + Math.cos(a) * 1.5, cz = b.z + Math.sin(a) * 1.5;
      const gy = ctx.heightAt(cx, cz);
      const across = Math.abs(Math.cos(a) * rowX + Math.sin(a) * rowZ); // 0 = square to the row
      const score = Math.abs(gy - b.y) * 3 + across * 2.5 - (Math.cos(a) * -ox + Math.sin(a) * -oz) * 0.5;
      if (score < bestScore) {
        bestScore = score;
        spot = { cx, cz, gy };
      }
    }
    const dx = (b.x - spot.cx) / 1.5, dz = (b.z - spot.cz) / 1.5; // camera -> bush
    const sx = -dz, sz = dx;
    const cam = new THREE.Vector3(spot.cx, spot.gy + 1.05, spot.cz);
    const look = new THREE.Vector3(b.x + sx * 0.2, b.y + 0.62, b.z + sz * 0.2);
    anchor = { cam, look, bush: b };
    // a silver oak right beside that bush, on the far side from the camera
    const tx = b.x + dx * 1.45 + sx * 1.05, tz = b.z + dz * 1.45 + sz * 1.05;
    if (trees.ok(tx, tz) || isMini) {
      const t = trees.add(tx, tz, { sy: 0.95, sx: 1, sz: 1, variant: 1, r: 0.33 });
      anchor.tree = t;
      tea = clearOfTrunks(tea);
    }
    // the camera stands in a small clearing, as it would beside a trunk
    tea = tea.filter((o) => o === b || Math.hypot(o.x - spot.cx, o.z - spot.cz) > 1.9);
    // the bushes the close-up camera sees get the dense leaf clusters
    for (const o of tea) if (Math.hypot(o.x - b.x, o.z - b.z) < 4.5) o.tier = 0;
  }

  for (const t of trees.list) emitTree(t);
  const treeMeshes = [];
  variants.forEach((v, i) => {
    const items = variantItems[i];
    if (!items.length) return;
    const barkMesh = new THREE.InstancedMesh(v.bark, barkMat, items.length);
    const leafMesh = new THREE.InstancedMesh(v.leaf, canopyMat, items.length);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color();
    items.forEach((t, k) => {
      Q.setFromAxisAngle(UP, t.rot);
      P.set(t.x, t.y, t.z);
      S.set(t.sx, t.sy, t.sz);
      M.compose(P, Q, S);
      barkMesh.setMatrixAt(k, M);
      leafMesh.setMatrixAt(k, M);
      leafMesh.setColorAt(k, C.setRGB(t.r1, t.g1, t.b1));
    });
    for (const m of [barkMesh, leafMesh]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.castShadow = true;
      m.receiveShadow = true;
      if (m.computeBoundingSphere) m.computeBoundingSphere();
      scene.add(m);
      treeMeshes.push(m);
    }
    barkMesh.name = `oak-bark-${i}`;
    leafMesh.name = `oak-leaf-${i}`;
  });

  const teaMeshes = [];
  const tiers = [
    { geo: teaBushGeo(rGeo.fork(20), { cards: 26, size: 0.4 }), mat: teaMat, cast: true, name: 'tea-near' },
    { geo: teaBushGeo(rGeo.fork(21), { cards: 9, size: 0.62, coreSegs: 4 }), mat: teaMat, cast: false, name: 'tea-mid' },
    { geo: teaHedgeGeo(), mat: hedgeMat, cast: false, name: 'tea-far' },
  ];
  tiers.forEach((t, i) => {
    const items = tea.filter((b) => b.tier === i);
    if (!items.length) return;
    const meshes = instancedChunks(scene, t.geo, t.mat, items, { cell: CELL, cast: t.cast, name: t.name });
    // the rows start several metres off the carriageway: the puddles gain nothing
    // from reflecting them, and skipping the pass keeps the frame inside budget
    for (const m of meshes) m.layers.set(LAYER_NO_REFLECT);
    teaMeshes.push(...meshes);
  });

  // real leaves on the bushes around the anchor
  let heroCount = 0;
  if (anchor) {
    const near = tea.filter((b) => Math.hypot(b.x - anchor.bush.x, b.z - anchor.bush.z) < 3.6);
    heroCount = near.length;
    const geo = teaLeafCloudGeo(rGeo.fork(30), 620);
    teaMeshes.push(...instancedChunks(scene, geo, heroMat, near, { cell: 1e6, name: 'tea-hero' }));
  }

  // ---- verges and banks --------------------------------------------------
  const verge = scatterVerge(ctx, st, rVerge, hasTerraces);
  // weeds, ferns and moss in the gaps between the tea rows
  for (const b of tea) {
    if (!rVerge.chance(0.34)) continue;
    const off = (rVerge.chance(0.5) ? 1 : -1) * rVerge.range(0.85, 1.05);
    const x = b.x + Math.sin(b.rot) * off, z = b.z + Math.cos(b.rot) * off;
    const y = ctx.heightAt(x, z);
    const k = rVerge.range(0.8, 1.2);
    const it = { x, y, z, s: b.s, nx: 0, ny: 1, nz: 0, rot: rVerge.range(0, 6.283), r: k * rVerge.range(0.85, 1.15), g: k, b: k * rVerge.range(0.82, 1.05) };
    const pick = rVerge.next();
    if (pick < 0.55) {
      const sc = rVerge.range(1.0, 1.6);
      verge.grass.push({ ...it, sx: sc, sy: sc * rVerge.range(0.8, 1.2), sz: sc });
    } else if (pick < 0.8) {
      const sc = rVerge.range(0.8, 1.2);
      verge.ferns.push({ ...it, sx: sc, sy: sc, sz: sc });
    } else {
      const w = rVerge.range(0.3, 0.75);
      verge.moss.push({ ...it, y: y - 0.02, sx: w, sy: w * rVerge.range(0.14, 0.3), sz: w * rVerge.range(0.7, 1.3) });
    }
  }
  // moss creeping up the foot of every trunk
  for (const t of trees.list) {
    for (let k = 0; k < 3; k++) {
      const a = rVerge.range(0, 6.283), r = t.r + rVerge.range(0.12, 0.5);
      const x = t.x + Math.cos(a) * r, z = t.z + Math.sin(a) * r;
      verge.addMoss({ x, y: ctx.heightAt(x, z), z, s: 0, nx: 0, ny: 1, nz: 0 }, 0.9);
    }
  }
  const chunkLen = Math.max(280, (st.sMax - st.sMin) / 10);
  const grassMeshes = instancedChunks(scene, grassTuftGeo(rGeo.fork(40), 5), grassMat, verge.grass, { chunkLen, sMin: st.sMin, name: 'grass' });
  const fernMeshes = instancedChunks(scene, fernGeo(rGeo.fork(41), 8), fernMat, verge.ferns, { chunkLen: chunkLen * 1.7, sMin: st.sMin, name: 'fern' });
  const mossMeshes = instancedChunks(scene, mossGeo(), mossMat, verge.moss, { chunkLen: chunkLen * 3.4, sMin: st.sMin, name: 'moss' });
  for (const m of [...fernMeshes, ...mossMeshes]) m.layers.set(LAYER_NO_REFLECT);
  const vergeMeshes = [...grassMeshes, ...fernMeshes, ...mossMeshes];

  // ---- far tree impostors (150 m and beyond) ------------------------------
  const far = [];
  {
    const b = st.bounds, q = {};
    const x0 = b.minX - 320, x1 = b.maxX + 320, z0 = b.minZ - 320, z1 = b.maxZ + 320;
    let tries = 0;
    while (far.length < 210 && tries++ < 9000) {
      const x = rFar.range(x0, x1), z = rFar.range(z0, z1);
      st.nearest(x, z, q);
      if (q.dist < TIER_IMPOSTOR || q.dist > 430) continue;
      const y = ctx.heightAt(x, z);
      const e = 2;
      const sl = Math.hypot(ctx.heightAt(x + e, z) - ctx.heightAt(x - e, z), ctx.heightAt(x, z + e) - ctx.heightAt(x, z - e)) / (2 * e);
      if (sl > 0.6) continue;
      const k = rFar.range(0.75, 1.3);
      const hue = rFar.range(0.8, 1.15);
      far.push({ x, y: y - 0.3, z, s: 0, rot: rFar.range(0, 3.14), sx: 5.5 * k, sy: 6.2 * k, sz: 5.5 * k, r: hue, g: hue, b: hue });
    }
  }
  const farMeshes = instancedChunks(scene, impostorGeo(), impostorMat, far, { cell: 1e6, name: 'far-tree' });
  for (const m of farMeshes) m.layers.set(LAYER_NO_REFLECT);

  // ---- distant hills -----------------------------------------------------
  const hills = buildHills(ctx, st, hillMat, ridgeMat);

  ctx.flora = {
    anchor,
    trunks: treeMeshes,
    tea: teaMeshes,
    verge: vergeMeshes,
    farTrees: farMeshes,
    hills,
    stats: {
      trees: trees.list.length,
      tea: tea.length,
      teaTiers: [0, 1, 2].map((i) => tea.filter((b) => b.tier === i).length),
      heroBushes: heroCount,
      grass: verge.grass.length,
      ferns: verge.ferns.length,
      moss: verge.moss.length,
      farTrees: far.length,
    },
  };
}

function buildHills(ctx, st, hillMat, ridgeMat) {
  const b = st.bounds;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const half = Math.min((b.maxX - b.minX) / 2, (b.maxZ - b.minZ) / 2);
  const Rin = Math.max(half + 180, 620); // first ridge, inside or just beyond the far terrain grid
  const gb = new GeoBuilder(true);
  // tallest to the west (-X) and north (-Z)
  const boost = (dx, dz) => 1 + 0.75 * Math.max(0, -dx) + 0.6 * Math.max(0, -dz);
  const strip = (na, nr, r0, r1, yFn, mistFn, colFn, uvFn) => {
    const base = gb.count;
    for (let i = 0; i <= na; i++) {
      const th = (i / na) * Math.PI * 2;
      const dx = Math.cos(th), dz = Math.sin(th);
      const ra = typeof r0 === 'function' ? r0(dx, dz) : r0;
      const rb = typeof r1 === 'function' ? r1(dx, dz) : r1;
      for (let j = 0; j <= nr; j++) {
        const t = j / nr;
        const r = ra + (rb - ra) * t;
        const x = cx + dx * r, z = cz + dz * r;
        const y = yFn(x, z, t, dx, dz, r);
        const c = colFn(x, z, t);
        const uv = uvFn ? uvFn(i, na, t) : [0, 0];
        gb.vert(x, y, z, 0, 1, 0, uv[0], uv[1], c[0], c[1], c[2], mistFn(t, y));
      }
    }
    for (let i = 0; i < na; i++) {
      for (let j = 0; j < nr; j++) {
        const a = base + i * (nr + 1) + j, bb = a + nr + 1, c = a + 1, d = bb + 1;
        gb.tri(a, bb, c);
        gb.tri(bb, d, c);
      }
    }
  };
  // apron: a misty floor that takes over from the terrain grid. It starts 80 m
  // inside the grid's outer edge and follows the ground exactly there, so the
  // grid's edge never shows as a brown wall, then sinks away behind the ridges.
  const gHx = (b.maxX - b.minX) / 2 + 200, gHz = (b.maxZ - b.minZ) / 2 + 200;
  const edgeDist = (dx, dz) => Math.min(Math.abs(dx) > 1e-6 ? gHx / Math.abs(dx) : 1e9, Math.abs(dz) > 1e-6 ? gHz / Math.abs(dz) : 1e9);
  strip(
    160, 22, edgeDist, Rin + 2100,
    (x, z, t, dx, dz, r) => ctx.heightAt(x, z) + 0.4 - 34 * smoothstep(0, 220, r - edgeDist(dx, dz)),
    () => 1,
    () => [0.05, 0.075, 0.05]
  );
  const rings = [
    { r0: Rin, r1: Rin + 240, ang: 4.0, na: 420 },
    { r0: Rin + 340, r1: Rin + 720, ang: 6.3, na: 420 },
    { r0: Rin + 840, r1: Rin + 1400, ang: 8.3, na: 460 },
  ];
  const prof = (t) => (t < 0.5 ? Math.pow(smoothstep(0, 0.5, t), 0.85) : 1 - 0.55 * smoothstep(0.5, 1, t));
  for (const ring of rings) {
    const crestR = (ring.r0 + ring.r1) / 2;
    strip(
      ring.na, 6, ring.r0, ring.r1,
      (x, z, t, dx, dz) => {
        const H = Math.tan((ring.ang * Math.PI) / 180) * crestR * boost(dx, dz) * (0.66 + 0.68 * (fbm2(dx * 2.2 + ring.r0 * 0.01, dz * 2.2 - 7.3, 3) * 0.5 + 0.5));
        const p = prof(t);
        const spur = (fbm2(x / 420 + 3.7, z / 420 - 1.9, 3) - 0.5) * 0.5 * H * (0.3 + 0.7 * p);
        // tree tops: a forested skyline is never a smooth line
        const canopy = (fbm2(x / 38 + 9.1, z / 38 - 4.4, 2) - 0.5) * 0.11 * H * p;
        return st.fieldY(x, z) - 22 + H * p + spur + canopy;
      },
      (t) => clamp(1 - prof(t) * 1.2, 0, 1),
      (x, z, t) => {
        const n = fbm2(x / 120, z / 120, 3) * 0.5 + 0.5;
        const fine = fbm2(x / 34 + 1.7, z / 34 + 8.2, 2) * 0.5 + 0.5;
        const k = 0.7 + 0.45 * n + 0.22 * fine + 0.25 * t;
        return [0.03 * k, 0.055 * k, 0.06 * k]; // cool forest green: rain haze eats the warm light
      }
    );
  }
  const geo = gb.build();
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, hillMat);
  mesh.name = 'hills';
  mesh.frustumCulled = false;
  mesh.layers.set(LAYER_NO_REFLECT);
  ctx.scene.add(mesh);

  // the farthest ridge is an impostor card ring, well beyond 150 m
  const ib = new GeoBuilder(true);
  const na = 120, r = Rin + 2000;
  for (let i = 0; i <= na; i++) {
    const th = (i / na) * Math.PI * 2;
    const dx = Math.cos(th), dz = Math.sin(th);
    const x = cx + dx * r, z = cz + dz * r;
    const H = Math.tan((9.4 * Math.PI) / 180) * r * boost(dx, dz) * (0.75 + 0.5 * (fbm2(dx * 2.3 + 11, dz * 2.3 + 4, 3) * 0.5 + 0.5));
    const yb = st.fieldY(x, z) - 60;
    ib.vert(x, yb, z, -dx, 0.2, -dz, (i / na) * 10, 0, 0.05, 0.075, 0.05, 0.6);
    ib.vert(x, yb + H * 1.3, z, -dx, 0.2, -dz, (i / na) * 10, 1, 0.05, 0.075, 0.05, 0);
  }
  for (let i = 0; i < na; i++) {
    const a = i * 2, bb = a + 2, c = a + 1, d = a + 3;
    ib.tri(a, bb, c);
    ib.tri(bb, d, c);
  }
  const imp = new THREE.Mesh(ib.build(), ridgeMat);
  imp.name = 'hill-impostor';
  imp.frustumCulled = false;
  imp.layers.set(LAYER_NO_REFLECT);
  ctx.scene.add(imp);
  return [mesh, imp];
}

export function update(dt, ctx) {
  uTime.value = ctx.clock.t;
  // Ridges fade toward the colour of the haze at the horizon. In the game that
  // is exactly the fog colour (weather.js feeds it to the sky); the lookdev rig
  // uses a much darker fog under a brighter sky, so lift it there, never at night.
  const fog = ctx.scene.fog;
  if (fog && fog.color) {
    const luma = 0.2126 * fog.color.r + 0.7152 * fog.color.g + 0.0722 * fog.color.b;
    const lift = ctx.settings.time === 'night' ? 0 : Math.max(0, 0.21 - luma);
    uHaze.value.setRGB(fog.color.r + lift * 0.92, fog.color.g + lift * 0.96, fog.color.b + lift);
  }
}
