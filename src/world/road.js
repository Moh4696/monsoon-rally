// Road: the red laterite gravel ribbon with two wheel ruts, loose stones,
// standing water that mirrors the sky and the lamps, and the stone-lined ford
// with its spray.
//
// The puddle mask is a texture in road space (arc length x lateral offset).
// The same array is sampled on the CPU, so physics knows exactly where the
// water is and grip drops in it.

import * as THREE from 'three';
import { applyWetness, patchMaterial } from '../lib/materials.js';
import { pixelTexture, normalFromHeight } from '../lib/canvasTex.js';
import { LAYER_NO_REFLECT } from '../lib/reflection.js';
import { tileFbm2, smoothstep, clamp, fbm2 } from '../lib/noise.js';
import { makeRng } from '../lib/rng.js';

const ROW = 1.5;
const PW = 4096; // puddle mask resolution along the road
const PH = 32; // and across it
const RUT = 0.75; // rut centre, metres from the centreline
// lateral columns: road edge, verge, rut shoulder, rut, rut shoulder, crown...
// lateral columns: metres from the centreline, except the last which is the skirt
const COLS = [-1.0, -0.86, -0.7, -0.55, -0.4, -0.2, 0, 0.2, 0.4, 0.55, 0.7, 0.86, 1.0];
const OUTER = [-1.72, -1.34, 1.34, 1.72]; // shoulder and skirt, as multiples of the half width

let st, puddle, puddleTex, roadMat, waterMat, stones, spray, sprayData, sprayGeo;
let puddleList = [];
const p = {};
const S = {};

function hwAt(s) {
  return st.sample(s, p).halfWidth;
}

function maskIndex(s, d, hw) {
  const u = clamp((s - st.sMin) / (st.sMax - st.sMin), 0, 0.9999);
  const v = clamp(d / (2 * hw) + 0.5, 0, 0.9999);
  return Math.floor(v * PH) * PW + Math.floor(u * PW);
}

/** Puddle depth 0..1 at a road-space position (CPU twin of the shader mask). */
function puddleAt(s, d) {
  const hw = hwAt(s);
  return puddle[maskIndex(s, d, hw)];
}

function buildPuddles(rng) {
  puddle = new Float32Array(PW * PH);
  puddleList = [];
  const blob = (s0, dc, len, wd, depth = 1) => {
    for (let s = s0 - len; s <= s0 + len; s += 0.4) {
      if (s < st.sMin + 2 || s > st.sMax - 2) continue;
      const hw = hwAt(s);
      const ks = Math.min(1, (1 - Math.abs(s - s0) / len) * 2.4);
      for (let j = 0; j < PH; j++) {
        const d = ((j + 0.5) / PH - 0.5) * 2 * hw;
        const kd = Math.exp(-Math.pow((d - dc) / wd, 2));
        const k = ks * kd * depth;
        const i = maskIndex(s, d, hw);
        if (k > puddle[i]) puddle[i] = k;
      }
    }
    puddleList.push({ s: s0, d: dc, len });
  };
  // water sitting in the ruts: short irregular pools, not long thin strips
  // (a 6 m by 15 cm puddle reads as a painted line on the road)
  for (let i = 0; i < 130; i++) {
    const s0 = rng.range(st.sMin + 8, st.sMax - 8);
    const side = rng.sign();
    const d0 = side * (RUT + rng.range(-0.12, 0.12));
    const len = rng.range(0.9, 2.4);
    const parts = 1 + Math.floor(rng.next() * 3);
    for (let k = 0; k < parts; k++) {
      blob(s0 + rng.range(-len, len), d0 + rng.range(-0.2, 0.2), len * rng.range(0.5, 1), rng.range(0.2, 0.42), rng.range(0.7, 1));
    }
  }
  // a few wide ones across the crown, in the dips
  for (let i = 0; i < 16; i++) {
    const s0 = rng.range(st.sMin + 8, st.sMax - 8);
    blob(s0, rng.range(-1.0, 1.0), rng.range(1.2, 3.5), rng.range(0.4, 0.8), rng.range(0.6, 0.9));
  }
  // the puddle the hero and wheel-macro shots look at
  blob(558.4, -1.25, 2.4, 0.6, 1);
  blob(561.0, -0.85, 1.5, 0.42, 1);
  // the run-in and run-out of the ford
  const f = st.features.splash;
  blob(f.s - 13, 0.4, 4, 1.2, 0.9);
  blob(f.s + 12, -0.5, 4, 1.1, 0.9);

  const data = new Uint8Array(PW * PH);
  for (let i = 0; i < data.length; i++) {
    // no standing water at the very edge of the ribbon: the outer skirt has no
    // drainage and a puddle cut off there reads as a painted line
    const dn = ((Math.floor(i / PW) + 0.5) / PH) - 0.5;
    const win = 1 - smoothstep(0.33, 0.44, Math.abs(dn));
    data[i] = Math.round(clamp(puddle[i] * win, 0, 1) * 255);
  }
  puddleTex = new THREE.DataTexture(data, PW, PH, THREE.RedFormat, THREE.UnsignedByteType);
  puddleTex.wrapS = puddleTex.wrapT = THREE.ClampToEdgeWrapping;
  puddleTex.magFilter = THREE.LinearFilter;
  puddleTex.minFilter = THREE.LinearFilter;
  puddleTex.needsUpdate = true;
}

function buildGravelTextures() {
  const rng = makeRng(911);
  const albedo = pixelTexture(
    512,
    512,
    (u, v) => {
      const n = tileFbm2(u * 5, v * 5, 5, 5) * 0.5 + 0.5;
      const f = tileFbm2(u * 42, v * 42, 42, 3) * 0.5 + 0.5;
      const g2 = tileFbm2(u * 96 + 2.7, v * 96 - 1.3, 96, 2) * 0.5 + 0.5;
      // laterite: dark red-brown fines with a fine gravelly speckle. Wet fines
      // are dark; the stones read through the normal map and the sheen, not
      // through a black-on-red speckle
      let r = 0.3 + n * 0.07 + f * 0.03 + g2 * 0.035;
      let g = 0.155 + n * 0.042 + f * 0.02 + g2 * 0.026;
      let b = 0.115 + n * 0.028 + f * 0.014 + g2 * 0.02;
      return [r, g, b];
    },
    { aniso: 16 }
  );
  // loose stones drawn on top
  const c = albedo.image.getContext('2d');
  for (let i = 0; i < 1000; i++) {
    const x = rng.next() * 512, y = rng.next() * 512;
    const rr = 1.2 + rng.next() * rng.next() * 7;
    const tone = 0.62 + rng.next() * 0.38;
    c.fillStyle = `rgb(${(176 * tone) | 0},${(150 * tone) | 0},${(134 * tone) | 0})`;
    const rot = rng.next() * 3.14, sq = 0.55 + rng.next() * 0.45;
    for (const [ox, oy] of [[0, 0], [512, 0], [-512, 0], [0, 512], [0, -512]]) {
      c.beginPath();
      c.ellipse(x + ox, y + oy, rr, rr * sq, rot, 0, 6.2832);
      c.fill();
    }
  }
  albedo.needsUpdate = true;
  const normal = normalFromHeight(
    512,
    (u, v) => tileFbm2(u * 30, v * 30, 30, 4) * 0.5 + 0.5 + tileFbm2(u * 90, v * 90, 90, 2) * 0.3,
    1.15,
    { aniso: 16 }
  );
  return { albedo, normal };
}

function makeRoadMaterial(ctx) {
  const tex = buildGravelTextures();
  const mat = new THREE.MeshPhysicalMaterial({
    map: tex.albedo,
    normalMap: tex.normal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 0.93,
    metalness: 0,
    // a low sun straight ahead turns any wet road into a mirror; this keeps the
    // sheen without the blow-out
    specularIntensity: 0.42,
  });
  applyWetness(mat, { amount: 0.5, darken: 0.76, gloss: 0.33 });
  const refl = ctx.reflection;
  patchMaterial(mat, 'road-surface', (shader) => {
    shader.uniforms.tPuddle = { value: puddleTex };
    shader.uniforms.tRefl = { value: refl.texture };
    shader.uniforms.uReflMatrix = { value: refl.matrix };
    shader.uniforms.uReflStrength = refl.strength;
    shader.uniforms.uReflPlaneY = { value: 0 };
    shader.uniforms.uRoadTime = { value: 0 };
    shader.uniforms.uRipple = { value: ctx.mats.tex.noiseFine };
    mat.userData.uniforms = shader.uniforms;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aRoad; // s normalised, d normalised, rut amount
uniform mat4 uReflMatrix;
varying vec3 vRoad;
varying vec4 vReflCoord;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
{
  vRoad = aRoad;
  vReflCoord = uReflMatrix * (modelMatrix * vec4(transformed, 1.0));
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D tPuddle;
uniform sampler2D tRefl;
uniform sampler2D uRipple;
uniform float uReflStrength;
uniform float uReflPlaneY;
uniform float uRoadTime;
varying vec3 vRoad;
varying vec4 vReflCoord;
vec2 pHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
// Expanding rain rings: one drop per cell, each with its own period, position
// and phase. xy is the normal offset, z the crest brightness.
vec3 rainRings(vec2 p, float t) {
  vec2 g = floor(p), f = fract(p);
  vec3 acc = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j));
      vec2 h = pHash22(g + o);
      float tt = t * (0.7 + 0.5 * h.x) + h.y * 9.0;
      float ph = fract(tt);
      vec2 c = o + pHash22(g + o + floor(tt) * 1.37) - f;
      float r = length(c);
      float rad = ph * 0.62;
      float w = sin((r - rad) * 46.0) * smoothstep(0.1, 0.0, abs(r - rad)) * (1.0 - ph) * (1.0 - ph);
      acc.xy += (c / max(r, 1e-4)) * w;
      acc.z += smoothstep(0.06, 0.0, abs(r - rad)) * (1.0 - ph);
    }
  }
  return acc;
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float pWater = 0.0;
vec3 pRing = vec3(0.0);
{
  // ruts: darker, wetter, smoother
  diffuseColor.rgb *= mix(1.0, 0.5, vRoad.z);
  roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.72, vRoad.z);
  float pMask = texture2D(tPuddle, vRoad.xy).r;
  float pN = texture2D(uRipple, vWetWorldPos.xz * 0.31).r;
  // standing water never reaches the edge of the ribbon: a puddle cut off by
  // the mesh edge reads as a grey slab
  float pEdge = 1.0 - smoothstep(0.39, 0.485, abs(vRoad.y - 0.5));
  float pRaw = pMask * pEdge + (pN - 0.5) * 0.2;
  pWater = smoothstep(0.46, 0.62, pRaw);
  // a damp halo around standing water
  float pDamp = smoothstep(0.1, 0.5, pRaw);
  diffuseColor.rgb *= mix(1.0, 0.6, pDamp);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.016, 0.02, 0.024), pWater * 0.93);
  roughnessFactor = mix(roughnessFactor, 0.14, pWater);
  // far field: a broad sheen, not a mirror
  roughnessFactor = mix(roughnessFactor, max(roughnessFactor, 0.86), smoothstep(30.0, 150.0, length(vViewPosition)));
  // rain rings on the standing water
  pRing = rainRings(vWetWorldPos.xz * 2.6, uRoadTime) * pWater;
  diffuseColor.rgb += vec3(0.05, 0.055, 0.06) * pRing.z;
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  // rain ripples on the standing water
  vec2 rUv = vWetWorldPos.xz * 1.9;
  float ra = texture2D(uRipple, rUv + vec2(uRoadTime * 0.13, uRoadTime * 0.07)).r - 0.5;
  float rb = texture2D(uRipple, rUv * 1.37 - vec2(uRoadTime * 0.09, uRoadTime * 0.11)).r - 0.5;
  vec3 rip = (viewMatrix * vec4(ra * 0.16 + pRing.x * 0.6, 0.0, rb * 0.16 + pRing.y * 0.6, 0.0)).xyz;
  normal = normalize(mix(normal, normalize(nonPerturbedNormal + rip), pWater));
}`
      )
      .replace(
        '#include <opaque_fragment>',
        `{
  float reflK = uReflStrength * pWater * (1.0 - smoothstep(0.0, 0.45, abs(vWetWorldPos.y - uReflPlaneY)));
  if (reflK > 0.001) {
    vec4 rUv = vReflCoord;
    rUv.xy += (normal.xy - nonPerturbedNormal.xy) * 2.2 * rUv.w;
    vec3 refl = texture2DProj(tRefl, rUv).rgb;
    float fres = 0.06 + 0.94 * pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 5.0);
    outgoingLight = mix(outgoingLight, outgoingLight - reflectedLight.indirectSpecular, reflK) + refl * fres * reflK;
  }
}
#include <opaque_fragment>`
      );
  });
  return mat;
}

function buildRibbon(ctx) {
  const group = new THREE.Group();
  group.name = 'road';
  const chunk = 160;
  let rows = [];
  const flush = () => {
    if (rows.length < 2) return;
    const nr = rows.length, nc = COLS.length + OUTER.length;
    const pos = new Float32Array(nr * nc * 3);
    const uv = new Float32Array(nr * nc * 2);
    const road = new Float32Array(nr * nc * 3);
    for (let r = 0; r < nr; r++) {
      for (let c = 0; c < nc; c++) {
        const v = rows[r][c];
        const i = r * nc + c;
        pos[i * 3] = v.x;
        pos[i * 3 + 1] = v.y;
        pos[i * 3 + 2] = v.z;
        uv[i * 2] = v.u;
        uv[i * 2 + 1] = v.v;
        road[i * 3] = v.sn;
        road[i * 3 + 1] = v.dn;
        road[i * 3 + 2] = v.rut;
      }
    }
    const idx = new Uint32Array((nr - 1) * (nc - 1) * 6);
    let k = 0;
    for (let r = 0; r < nr - 1; r++) {
      for (let c = 0; c < nc - 1; c++) {
        const a = r * nc + c, b = a + 1, d = a + nc, e = d + 1;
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
    geo.setAttribute('aRoad', new THREE.BufferAttribute(road, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, roadMat);
    m.receiveShadow = true;
    // the ribbon samples the mirror image, so it must not be drawn into it
    m.layers.set(LAYER_NO_REFLECT);
    group.add(m);
    rows = [];
  };
  let next = st.sMin + chunk;
  for (let s = st.sMin; s <= st.sMax + ROW; s += ROW) {
    st.sample(s, p);
    const hw = p.halfWidth;
    const row = [];
    const all = COLS.concat(OUTER);
    for (let c = 0; c < all.length; c++) {
      const k = all[c];
      const outer = c >= COLS.length;
      const d = outer ? Math.sign(k) * (hw + (Math.abs(k) - 1) * 2.2) : k * (hw / 2.8) * (Math.abs(k) > 0.95 ? 1 : 1);
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      let y = st.roadY(s, d) + 0.02;
      // ruts sit lower, the crown a touch higher
      const rut = Math.exp(-Math.pow((Math.abs(d) - RUT) / 0.28, 2));
      y -= rut * 0.045;
      y += (1 - Math.min(1, Math.abs(d) / 1.2)) * 0.02;
      if (outer) {
        // a gentle shoulder, then a skirt that dives into the verge
        const deep = Math.abs(k) > 1.5;
        y -= deep ? 0.75 : 0.1 + 0.05 * fbm2(x * 0.7, z * 0.7, 2);
      } else {
        y += fbm2(x * 1.3, z * 1.3, 2) * 0.012;
      }
      row.push({
        x, y, z,
        u: d / 3.2,
        v: s / 3.2,
        sn: clamp((s - st.sMin) / (st.sMax - st.sMin), 0, 1),
        dn: clamp(d / (2 * hw) + 0.5, 0, 1),
        rut: outer ? 0 : rut,
      });
    }
    rows.push(row);
    if (s >= next) {
      flush();
      next += chunk;
    }
  }
  flush();
  return group;
}

function buildStones(ctx, rng) {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pa = geo.attributes.position;
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
    const k = 0.75 + 0.5 * Math.abs(fbm2(x * 2.1 + 3, z * 2.1 + y * 1.7, 2));
    pa.setXYZ(i, x * k, y * k * 0.62, z * k);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8a7566, roughness: 0.88, metalness: 0 });
  applyWetness(mat, { amount: 0.7, darken: 0.6, gloss: 0.2 });
  const spots = [];
  for (let i = 0; i < 1500; i++) {
    const s = rng.range(st.sMin + 4, st.sMax - 4);
    st.sample(s, p);
    const edge = rng.chance(0.72);
    const side = rng.sign();
    const d = edge ? side * (p.halfWidth - 0.5 + rng.next() * 1.9) : rng.range(-p.halfWidth + 0.3, p.halfWidth - 0.3);
    const x = p.x + p.rx * d, z = p.z + p.rz * d;
    const size = edge ? 0.025 + rng.next() * rng.next() * 0.085 : 0.015 + rng.next() * rng.next() * 0.04;
    spots.push([x, ctx.heightAt(x, z) + size * 0.2, z, size, rng.next() * 6.28]);
  }
  // the stone lining of the ford
  const f = st.features.splash;
  for (let s = f.s - f.halfLen - 2; s <= f.s + f.halfLen + 2; s += 0.55) {
    st.sample(s, p);
    for (const side of [-1, 1]) {
      const d = side * (p.halfWidth + 0.2 + rng.next() * 0.9);
      const x = p.x + p.rx * d, z = p.z + p.rz * d;
      spots.push([x, ctx.heightAt(x, z) + 0.04, z, 0.07 + rng.next() * 0.09, rng.next() * 6.28]);
    }
  }
  stones = new THREE.InstancedMesh(geo, mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
  const e = new THREE.Euler();
  spots.forEach((t, i) => {
    ps.set(t[0], t[1], t[2]);
    e.set(t[4] * 0.3, t[4], t[4] * 0.7);
    q.setFromEuler(e);
    sc.set(t[3], t[3] * (0.7 + (i % 5) * 0.08), t[3]);
    m.compose(ps, q, sc);
    stones.setMatrixAt(i, m);
  });
  stones.castShadow = true;
  stones.receiveShadow = true;
  stones.name = 'road-stones';
  return stones;
}

function buildFord(ctx) {
  const f = st.features.splash;
  // A water surface is level. The road dips into the stream, so the pool is
  // deepest in the middle and the shoreline is where the road climbs back out;
  // the sheet runs on past the verge into the stream bed on both sides.
  const level = st.roadY(f.s, 0) + 0.085;
  const pos = [], idx = [];
  let n = 0;
  const SPAN = 6.5;
  // how far the sheet runs past the verge on one side: out to where the ground
  // climbs above the water, or a short dive into the bank if it never does
  const reach = (p, sign) => {
    for (let d = p.halfWidth; d <= p.halfWidth + 18; d += 0.5) {
      const x = p.x + p.rx * sign * d, z = p.z + p.rz * sign * d;
      if (ctx.heightAt(x, z) > level + 0.03) return { d: d + 0.7, y: level };
    }
    return { d: p.halfWidth + 7, y: level - 0.7 };
  };
  for (let s = f.s - SPAN; s <= f.s + SPAN; s += 0.75) {
    st.sample(s, p);
    const w = p.halfWidth;
    const L = reach(p, -1), R = reach(p, 1);
    for (const v of [
      [-L.d, L.y],
      [-w, level],
      [w, level],
      [R.d, R.y],
    ]) {
      pos.push(p.x + p.rx * v[0], v[1], p.z + p.rz * v[0]);
    }
    n++;
  }
  for (let r = 0; r < n - 1; r++) {
    const a = r * 4, b = a + 4;
    for (let c = 0; c < 3; c++) {
      // wound so the surface faces up
      idx.push(a + c + 1, b + c, a + c, b + c + 1, b + c, a + c + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const flow = normalFromHeight(256, (u, v) => tileFbm2(u * 8, v * 8, 8, 3) * 0.5 + 0.5, 2.2, { repeat: [3, 3] });
  waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x1d2b2d,
    roughness: 0.1,
    metalness: 0,
    transparent: true,
    opacity: 0.93,
    normalMap: flow,
    normalScale: new THREE.Vector2(1.15, 1.15),
    envMapIntensity: 0.6,
  });
  const refl = ctx.reflection;
  patchMaterial(waterMat, 'ford', (shader) => {
    shader.uniforms.tRefl = { value: refl.texture };
    shader.uniforms.uReflMatrix = { value: refl.matrix };
    shader.uniforms.uReflStrength = refl.strength;
    shader.uniforms.uReflPlaneY = { value: 0 };
    shader.uniforms.uFordTime = { value: 0 };
    shader.uniforms.uFordNoise = { value: ctx.mats.tex.noiseFine };
    waterMat.userData.uniforms = shader.uniforms;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 uReflMatrix;\nvarying vec4 vReflCoord;\nvarying float vWorldY;\nvarying vec2 vFordXZ;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
{
  vec4 fwp = modelMatrix * vec4(transformed, 1.0);
  vWorldY = fwp.y;
  vFordXZ = fwp.xz;
  vReflCoord = uReflMatrix * fwp;
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D tRefl;
uniform sampler2D uFordNoise;
uniform float uReflStrength;
uniform float uReflPlaneY;
uniform float uFordTime;
varying vec4 vReflCoord;
varying float vWorldY;
varying vec2 vFordXZ;
vec2 fHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 fordRings(vec2 p, float t) {
  vec2 g = floor(p), f = fract(p);
  vec3 acc = vec3(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j));
      vec2 h = fHash22(g + o);
      float tt = t * (0.7 + 0.5 * h.x) + h.y * 9.0;
      float ph = fract(tt);
      vec2 c = o + fHash22(g + o + floor(tt) * 1.37) - f;
      float r = length(c);
      float rad = ph * 0.62;
      float w = sin((r - rad) * 46.0) * smoothstep(0.1, 0.0, abs(r - rad)) * (1.0 - ph) * (1.0 - ph);
      acc.xy += (c / max(r, 1e-4)) * w;
      acc.z += smoothstep(0.06, 0.0, abs(r - rad)) * (1.0 - ph);
    }
  }
  return acc;
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 fr = fordRings(vFordXZ * 2.2, uFordTime);
  normal = normalize(normal + (viewMatrix * vec4(fr.x * 0.55, 0.0, fr.y * 0.55, 0.0)).xyz);
  diffuseColor.rgb += vec3(0.05, 0.055, 0.06) * fr.z;
  // broken foam where the stream runs fast over the stones
  float fn = texture2D(uFordNoise, vFordXZ * 0.33 + vec2(uFordTime * 0.06, 0.0)).r;
  float fn2 = texture2D(uFordNoise, vFordXZ * 1.1 - vec2(uFordTime * 0.11, uFordTime * 0.05)).r;
  float foam = smoothstep(0.62, 0.8, fn * 0.65 + fn2 * 0.35) * 0.55;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.33, 0.34), foam);
}`
      )
      .replace(
        '#include <opaque_fragment>',
        `{
  float rk = uReflStrength * (1.0 - smoothstep(0.0, 0.6, abs(vWorldY - uReflPlaneY)));
  vec3 refl = texture2DProj(tRefl, vReflCoord).rgb;
  float fres = 0.08 + 0.92 * pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 5.0);
  // the mirror image already contains the sky: drop the environment's own
  // reflection where the mirror is valid, or the water is lit twice
  outgoingLight = mix(outgoingLight, outgoingLight - reflectedLight.indirectSpecular, rk) + refl * fres * rk;
}
#include <opaque_fragment>`
      );
  });
  const mesh = new THREE.Mesh(geo, waterMat);
  mesh.layers.set(LAYER_NO_REFLECT);
  mesh.renderOrder = 3;
  mesh.name = 'ford';
  mesh.userData.flow = flow;
  return mesh;
}

// --- spray -----------------------------------------------------------------
// Two populations share one instanced buffer: small hard droplets that carry
// the shape of the spray, and a few large soft sheets that give it body. A
// tint of 1 is muddy water off the gravel, 0 is the white water of the ford.
const MAXP = 4000;
function buildSpray(ctx) {
  sprayData = {
    pos: new Float32Array(MAXP * 3),
    vel: new Float32Array(MAXP * 3),
    life: new Float32Array(MAXP),
    max: new Float32Array(MAXP),
    size: new Float32Array(MAXP),
    tint: new Float32Array(MAXP),
    next: 0,
    count: 0,
  };
  const quad = new THREE.PlaneGeometry(1, 1);
  sprayGeo = new THREE.InstancedBufferGeometry();
  sprayGeo.index = quad.index;
  sprayGeo.attributes.position = quad.attributes.position;
  sprayGeo.attributes.uv = quad.attributes.uv;
  sprayGeo.setAttribute('aPos', new THREE.InstancedBufferAttribute(sprayData.pos, 3));
  sprayGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(new Float32Array(MAXP * 3), 3));
  sprayGeo.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uLight: { value: new THREE.Color(0.62, 0.68, 0.74) },
      uMud: { value: new THREE.Color(0.3, 0.23, 0.17) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos;
      attribute vec3 aLife; // age 0..1, size, tint
      varying vec2 vUv;
      varying float vA;
      varying float vKind;
      varying float vTint;
      void main() {
        vUv = uv;
        float age = aLife.x;
        vKind = step(0.3, aLife.y);
        vTint = aLife.z;
        vA = (1.0 - age) * smoothstep(0.0, 0.1, age) * mix(0.6, 0.16, vKind);
        vec4 mv = viewMatrix * vec4(aPos, 1.0);
        mv.xy += position.xy * aLife.y * mix(1.0, 0.6 + age * 1.8, vKind);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uLight;
      uniform vec3 uMud;
      varying vec2 vUv;
      varying float vA;
      varying float vKind;
      varying float vTint;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float drop = smoothstep(1.0, 0.5, r);
        float mist = smoothstep(1.0, 0.0, r);
        float a = mix(drop, mist * mist, vKind) * vA;
        if (a < 0.004) discard;
        gl_FragColor = vec4(mix(uLight, uMud, vTint) * mix(1.0, 0.82, vKind), a);
      }`,
    transparent: true,
    depthWrite: false,
  });
  spray = new THREE.Mesh(sprayGeo, mat);
  spray.frustumCulled = false;
  spray.layers.set(LAYER_NO_REFLECT);
  spray.renderOrder = 12;
  spray.name = 'spray';
  return spray;
}

function spawn(x, y, z, vx, vy, vz, life, size, tint = 0) {
  const d = sprayData;
  const i = d.next;
  d.next = (d.next + 1) % MAXP;
  d.pos[i * 3] = x;
  d.pos[i * 3 + 1] = y;
  d.pos[i * 3 + 2] = z;
  d.vel[i * 3] = vx;
  d.vel[i * 3 + 1] = vy;
  d.vel[i * 3 + 2] = vz;
  d.life[i] = life;
  d.max[i] = life;
  d.size[i] = size;
  d.tint[i] = tint;
}

const rand = makeRng(4242);
function updateSpray(dt, ctx) {
  const d = sprayData;
  if (dt > 0) {
    const car = ctx.car;
    const fwd = S.fwd || (S.fwd = new THREE.Vector3());
    const right = S.right || (S.right = new THREE.Vector3());
    fwd.set(0, 0, -1).applyQuaternion(car.quat);
    right.set(1, 0, 0).applyQuaternion(car.quat);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      if (!w.onGround) continue;
      const sp = Math.abs(car.speed);
      const inWater = w.inWater;
      const rate = inWater ? 900 : sp > 9 ? Math.min(260, (sp - 9) * 14) * (0.5 + w.slip) : 0;
      const n = rate * dt;
      let count = Math.floor(n) + (rand.next() < n % 1 ? 1 : 0);
      while (count-- > 0) {
        const side = w.side;
        const bx = w.contact.x + right.x * side * 0.12 * rand.range(-1, 1);
        const bz = w.contact.z + right.z * side * 0.12 * rand.range(-1, 1);
        const k = inWater ? 1 : 0.35;
        const sheet = rand.chance(inWater ? 0.07 : 0.04);
        // off the gravel it is a fine mist of small drops; only the ford throws
        // sheets and big beads
        const size = sheet ? rand.range(0.5, 1.1) : inWater ? rand.range(0.05, 0.14) : rand.range(0.015, 0.05);
        spawn(
          bx, w.contact.y + 0.05, bz,
          car.vel.x * 0.35 + right.x * side * rand.range(0.5, 3.2) * k + fwd.x * rand.range(-1, 1) * k,
          rand.range(1.2, 5.2) * (inWater ? 1.6 : 0.6),
          car.vel.z * 0.35 + right.z * side * rand.range(0.5, 3.2) * k + fwd.z * rand.range(-1, 1) * k,
          rand.range(0.5, 1.1) * (inWater ? 1.3 : 1),
          size,
          inWater ? 0 : 0.85
        );
      }
    }
    for (let i = 0; i < MAXP; i++) {
      if (d.life[i] <= 0) continue;
      d.life[i] -= dt;
      d.vel[i * 3 + 1] -= 9.0 * dt;
      const drag = 1 - 1.6 * dt;
      d.vel[i * 3] *= drag;
      d.vel[i * 3 + 2] *= drag;
      d.pos[i * 3] += d.vel[i * 3] * dt;
      d.pos[i * 3 + 1] += d.vel[i * 3 + 1] * dt;
      d.pos[i * 3 + 2] += d.vel[i * 3 + 2] * dt;
    }
  }
  // upload
  const lifeAttr = sprayGeo.attributes.aLife;
  let n = 0;
  for (let i = 0; i < MAXP; i++) {
    if (d.life[i] <= 0) continue;
    const o = n * 3;
    lifeAttr.array[o] = 1 - d.life[i] / d.max[i];
    lifeAttr.array[o + 1] = d.size[i];
    lifeAttr.array[o + 2] = d.tint[i];
    // compact the positions we draw
    if (n !== i) {
      d.pos[n * 3] = d.pos[i * 3];
      d.pos[n * 3 + 1] = d.pos[i * 3 + 1];
      d.pos[n * 3 + 2] = d.pos[i * 3 + 2];
    }
    n++;
  }
  sprayGeo.instanceCount = n;
  sprayGeo.attributes.aPos.needsUpdate = true;
  lifeAttr.needsUpdate = true;
}

export function build(ctx) {
  st = ctx.stage;
  const rng = makeRng(20261102);
  buildPuddles(rng);
  roadMat = makeRoadMaterial(ctx);
  const ribbon = buildRibbon(ctx);
  ctx.scene.add(ribbon);
  ctx.scene.add(buildStones(ctx, rng));
  const ford = buildFord(ctx);
  ctx.scene.add(ford);
  ctx.scene.add(buildSpray(ctx));

  // physics: standing water is a surface type of its own
  const base = ctx.surfaceAt;
  ctx.surfaceAt = (x, z, out = {}) => {
    base(x, z, out);
    if (out.type === 'road' && puddleAt(out.s, out.d) > 0.5) out.type = 'puddle';
    return out;
  };
  ctx.road = { ribbon, ford, stones, spray, puddleAt, splashCamSide: 5.5, material: roadMat };
  ctx.events.on('viewChange', () => {
    sprayData.life.fill(0);
  });
}

export function update(dt, ctx) {
  const t = ctx.clock.t;
  if (roadMat.userData.uniforms) roadMat.userData.uniforms.uRoadTime.value = t;
  if (waterMat && waterMat.userData.uniforms) waterMat.userData.uniforms.uFordTime.value = t;
  if (ctx.road && ctx.road.ford.userData.flow) {
    const f = ctx.road.ford.userData.flow;
    f.offset.set(t * 0.035, t * 0.11);
  }
  // mirror plane: the water nearest the camera focus, else the road under the car
  const car = ctx.car.pos;
  ctx.stage.nearest(car.x, car.z, p);
  let planeY = ctx.heightAt(car.x, car.z) + 0.02;
  let best = 1e9;
  for (const pd of puddleList) {
    const ds = Math.abs(pd.s - p.s);
    if (ds < 45 && ds < best) {
      best = ds;
      planeY = st.roadY(pd.s, pd.d) + 0.02;
    }
  }
  if (Math.abs(ctx.stage.features.splash.s - p.s) < 30) planeY = st.roadY(ctx.stage.features.splash.s, 0) + 0.085;
  ctx.reflection.planeY = planeY;
  if (roadMat.userData.uniforms) roadMat.userData.uniforms.uReflPlaneY.value = planeY;
  if (waterMat && waterMat.userData.uniforms) waterMat.userData.uniforms.uReflPlaneY.value = planeY;
  // the spray takes the colour of the air it hangs in
  if (spray && ctx.scene.fog) {
    // white water scatters the sky light, so it sits well above the fog colour;
    // the muddy spray off the gravel keeps its own brown, scaled by the ambient
    const fog = ctx.scene.fog.color;
    const u = spray.material.uniforms.uLight.value;
    u.copy(fog).multiplyScalar(2.8);
    const k = (fog.r + fog.g + fog.b) / 3 / 0.23;
    spray.material.uniforms.uMud.value.setRGB(0.34 * k, 0.26 * k, 0.19 * k);
  }
  updateSpray(dt, ctx);
}
