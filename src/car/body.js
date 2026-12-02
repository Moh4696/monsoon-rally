// Varuna S16 body and livery.
//
// The shell is built from parametric panels rather than one closed loft, so the
// glass openings stay clear (the glass belongs to lights.js) and the arches are
// cut cleanly along the wheel circle:
//   - side panels: one vertical strip per 2 cm of length, with the arch cut out
//   - bonnet, roof, nose, tail, hatch: grid patches
//   - pillars, arch flares, wheel wells, roof scoop, wing, flaps, mirrors
// Livery, panel gaps, handles and lettering are painted into canvas textures.
// Mud builds up on the lower body and arches with ctx.car.mud.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR, PROFILE, ARCH, CAGE, WHEELS } from '../lib/carSpec.js';
import { applyWetness, patchMaterial } from '../lib/materials.js';
import { paintTexture } from '../lib/canvasTex.js';
import { makeRng } from '../lib/rng.js';
import { fbm2, smoothstep, clamp } from '../lib/noise.js';

const LEN = CAR.rearZ - CAR.frontZ;
const SILL = CAR.clearance + 0.03;
const BELT = CAR.beltlineY;

// --- profile helpers --------------------------------------------------------
const upper = PROFILE.map(([z, y]) => ({ z, y }));
/** Top of the body side at z: bonnet edge, beltline in the cabin, hatch line. */
function sideTop(z) {
  let y = upper[0].y;
  for (let i = 1; i < upper.length; i++) {
    if (z <= upper[i].z) {
      const t = (z - upper[i - 1].z) / (upper[i].z - upper[i - 1].z);
      y = upper[i - 1].y + (upper[i].y - upper[i - 1].y) * clamp(t, 0, 1);
      break;
    }
    y = upper[i].y;
  }
  if (z > CAR.screenBase.z && z < CAR.rearGlassBase.z - 0.02) return Math.min(y, BELT);
  return y;
}
/** Full-height outline (bonnet, screen, roof, hatch) at z. */
function topY(z) {
  let y = upper[0].y;
  for (let i = 1; i < upper.length; i++) {
    if (z <= upper[i].z) {
      const t = (z - upper[i - 1].z) / (upper[i].z - upper[i - 1].z);
      return upper[i - 1].y + (upper[i].y - upper[i - 1].y) * clamp(t, 0, 1);
    }
    y = upper[i].y;
  }
  return y;
}
/** Half width of the body side at (z, y): slight barrel, tapered nose and tail. */
function sideX(z, y) {
  const k = clamp((y - SILL) / (BELT - SILL), 0, 1);
  let w = 0.8 + 0.06 * Math.sin(k * Math.PI * 0.9) + 0.02 * k;
  const nose = smoothstep(-1.55, CAR.frontZ, z);
  const tail = smoothstep(1.55, CAR.rearZ, z);
  w -= 0.075 * nose * nose + 0.05 * tail * tail;
  // box flare around each arch
  for (const wz of [CAR.frontAxleZ, CAR.rearAxleZ]) {
    const dz = z - wz, dy = y - CAR.wheelRadius;
    const r = Math.hypot(dz, dy);
    w += ARCH.flare * (1 - smoothstep(ARCH.radius - 0.02, ARCH.radius + 0.16, r));
  }
  return w;
}
function archCut(z) {
  let y = -1;
  for (const wz of [CAR.frontAxleZ, CAR.rearAxleZ]) {
    const dz = z - wz;
    if (Math.abs(dz) < ARCH.radius) y = Math.max(y, CAR.wheelRadius + Math.sqrt(ARCH.radius * ARCH.radius - dz * dz));
  }
  return y;
}

// --- geometry helpers -------------------------------------------------------
function grid(nu, nv, fn, opts = {}) {
  const flip = !!opts.flip;
  const pos = new Float32Array((nu + 1) * (nv + 1) * 3);
  const uv = new Float32Array((nu + 1) * (nv + 1) * 2);
  const o = [0, 0, 0];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      fn(i / nu, j / nv, o);
      const k = j * (nu + 1) + i;
      pos[k * 3] = o[0];
      pos[k * 3 + 1] = o[1];
      pos[k * 3 + 2] = o[2];
      uv[k * 2] = i / nu;
      uv[k * 2 + 1] = j / nv;
    }
  }
  const idx = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
      if (flip) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
function withUV(g, fn) {
  const p = g.attributes.position, uv = g.attributes.uv;
  const o = [0, 0];
  for (let i = 0; i < p.count; i++) {
    fn(p.getX(i), p.getY(i), p.getZ(i), o);
    uv.setXY(i, o[0], o[1]);
  }
  return g;
}
function box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}
function tube(a, b, r, seg = 8) {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()));
  g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return g;
}

// --- side panels with arch cut-outs ----------------------------------------
function sidePanel(side) {
  const step = 0.02, rows = 10;
  const nz = Math.round(LEN / step);
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nz; i++) {
    const z = CAR.frontZ + (i / nz) * LEN;
    const top = sideTop(z);
    const cut = archCut(z);
    const bottom = Math.max(SILL, cut);
    for (let j = 0; j <= rows; j++) {
      const y = bottom + ((top - bottom) * j) / rows;
      const x = sideX(z, y) * side;
      pos.push(x, y, z);
      uv.push(side > 0 ? 1 - (z - CAR.frontZ) / LEN : (z - CAR.frontZ) / LEN, (y - 0.2) / 1.25);
    }
  }
  for (let i = 0; i < nz; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j, b = a + 1, c = a + rows + 1, d = c + 1;
      if (side > 0) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// --- livery textures --------------------------------------------------------
const INK = '#10161a';
function paintSide(mirror) {
  return paintTexture(
    2048,
    640,
    (g, W, H, rng) => {
      g.fillStyle = '#e9e5da';
      g.fillRect(0, 0, W, H);
      // the right-hand side of the car is the mirrored canvas
      g.save();
      if (mirror) {
        g.translate(W, 0);
        g.scale(-1, 1);
      }
      const X = (z) => ((z - CAR.frontZ) / LEN) * W;
      const Y = (y) => H - ((y - 0.2) / 1.25) * H;
      // teal sweep along the lower body, rising to the rear
      g.fillStyle = '#0f6f72';
      g.beginPath();
      g.moveTo(X(CAR.frontZ), Y(0.52));
      g.lineTo(X(-0.9), Y(0.56));
      g.lineTo(X(1.2), Y(0.74));
      g.lineTo(X(CAR.rearZ), Y(0.8));
      g.lineTo(X(CAR.rearZ), Y(0.4));
      g.lineTo(X(CAR.frontZ), Y(0.4));
      g.closePath();
      g.fill();
      // marigold pinstripes above and below it
      g.strokeStyle = '#f2a51f';
      g.lineWidth = 9;
      for (const off of [0.045, -0.05]) {
        g.beginPath();
        g.moveTo(X(CAR.frontZ), Y(0.52 + off));
        g.lineTo(X(-0.9), Y(0.56 + off));
        g.lineTo(X(1.2), Y(0.74 + off));
        g.lineTo(X(CAR.rearZ), Y(0.8 + off));
        g.stroke();
      }
      // door number roundel
      const cx = X(0.05), cy = Y(0.66);
      g.fillStyle = '#f4f1e8';
      g.beginPath();
      g.arc(cx, cy, 92, 0, 6.2832);
      g.fill();
      g.strokeStyle = INK;
      g.lineWidth = 6;
      g.stroke();
      g.fillStyle = INK;
      g.font = '900 132px system-ui, Helvetica, Arial, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.save();
      g.translate(cx, cy + 6);
      if (mirror) g.scale(-1, 1);
      g.fillText('7', 0, 0);
      g.restore();
      // maker script on the front wing
      g.font = '700 34px system-ui, Helvetica, Arial, sans-serif';
      g.save();
      g.translate(X(-1.55), Y(0.66));
      if (mirror) g.scale(-1, 1);
      g.fillText('VARUNA', 0, 0);
      g.restore();
      // panel gaps: door, bonnet, hatch, sill
      g.strokeStyle = 'rgba(16,20,24,0.85)';
      g.lineWidth = 3;
      const gap = (z0, y0, z1, y1) => {
        g.beginPath();
        g.moveTo(X(z0), Y(y0));
        g.lineTo(X(z1), Y(y1));
        g.stroke();
      };
      gap(-0.62, 0.24, -0.62, 0.92);
      gap(0.62, 0.24, 0.62, 0.92);
      gap(-0.62, 0.3, 0.62, 0.3);
      gap(-1.72, 0.62, -1.0, 0.9);
      gap(1.5, 0.3, 1.78, 0.92);
      // door handle
      g.fillStyle = '#1b2023';
      g.fillRect(X(0.34), Y(0.84), 74, 16);
      g.fillStyle = '#c9c4b8';
      g.fillRect(X(0.34) + 4, Y(0.84) + 3, 66, 10);
      // fuel filler on the rear quarter
      g.strokeStyle = 'rgba(16,20,24,0.8)';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(X(1.18), Y(0.8), 30, 0, 6.2832);
      g.stroke();
      g.fillStyle = '#1b2023';
      g.beginPath();
      g.arc(X(1.18), Y(0.8), 8, 0, 6.2832);
      g.fill();
      // stone chips and road rash along the lower body
      for (let i = 0; i < 900; i++) {
        const z = CAR.frontZ + rng.next() * LEN;
        const y = 0.24 + rng.next() * rng.next() * 0.55;
        g.fillStyle = `rgba(${(40 + rng.next() * 40) | 0},${(28 + rng.next() * 20) | 0},${(20 + rng.next() * 14) | 0},${0.25 + rng.next() * 0.5})`;
        g.fillRect(X(z), Y(y), 1 + rng.next() * 4, 1 + rng.next() * 3);
      }
      g.restore();
    },
    { wrap: THREE.ClampToEdgeWrapping, aniso: 16, seed: mirror ? 71 : 72 }
  );
}

function paintTop() {
  return paintTexture(
    1024,
    1024,
    (g, W, H, rng) => {
      g.fillStyle = '#e9e5da';
      g.fillRect(0, 0, W, H);
      // the teal sweep carries over the bonnet and roof, off-centre
      g.fillStyle = '#0f6f72';
      g.fillRect(W * 0.56, 0, W * 0.16, H);
      g.fillStyle = '#f2a51f';
      g.fillRect(W * 0.545, 0, 8, H);
      g.fillRect(W * 0.727, 0, 8, H);
      // bonnet louvres: two banks of slots
      g.fillStyle = 'rgba(12,15,17,0.92)';
      for (let b = 0; b < 2; b++) {
        for (let i = 0; i < 6; i++) {
          const x = W * (0.16 + b * 0.2) + i * 14;
          g.fillRect(x, H * 0.12, 7, H * 0.2);
        }
      }
      // panel gaps
      g.strokeStyle = 'rgba(16,20,24,0.8)';
      g.lineWidth = 3;
      g.strokeRect(W * 0.03, H * 0.03, W * 0.94, H * 0.94);
      for (let i = 0; i < 500; i++) {
        g.fillStyle = `rgba(40,28,20,${0.2 + rng.next() * 0.4})`;
        g.fillRect(rng.next() * W, rng.next() * H, 1 + rng.next() * 3, 1 + rng.next() * 3);
      }
    },
    { wrap: THREE.ClampToEdgeWrapping, aniso: 16, seed: 73 }
  );
}

function paintEnd(tail) {
  return paintTexture(
    1024,
    512,
    (g, W, H, rng) => {
      g.fillStyle = '#e9e5da';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#0f6f72';
      g.fillRect(0, H * 0.62, W, H * 0.2);
      g.fillStyle = '#f2a51f';
      g.fillRect(0, H * 0.6, W, 7);
      g.fillRect(0, H * 0.82, W, 7);
      if (tail) {
        g.fillStyle = INK;
        g.font = '900 78px system-ui, Helvetica, Arial, sans-serif';
        g.textAlign = 'center';
        g.fillText('VARUNA', W / 2, H * 0.34);
        g.font = '700 30px system-ui, Helvetica, Arial, sans-serif';
        g.fillText('S16 RALLY', W / 2, H * 0.46);
      } else {
        // grille bars and a blank plate recess
        g.fillStyle = '#14181b';
        for (let i = 0; i < 5; i++) g.fillRect(W * 0.2, H * (0.16 + i * 0.07), W * 0.6, 10);
      }
      for (let i = 0; i < 400; i++) {
        g.fillStyle = `rgba(40,28,20,${0.2 + rng.next() * 0.4})`;
        g.fillRect(rng.next() * W, rng.next() * H, 1 + rng.next() * 3, 1 + rng.next() * 3);
      }
    },
    { wrap: THREE.ClampToEdgeWrapping, aniso: 16, seed: tail ? 74 : 75 }
  );
}

function paintPlate(text) {
  return paintTexture(
    512,
    128,
    (g, W, H) => {
      g.fillStyle = '#f2efe4';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = INK;
      g.lineWidth = 8;
      g.strokeRect(6, 6, W - 12, H - 12);
      g.fillStyle = INK;
      g.font = '900 84px system-ui, Helvetica, Arial, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, W / 2, H / 2 + 4);
    },
    { wrap: THREE.ClampToEdgeWrapping, aniso: 8 }
  );
}

// --- materials --------------------------------------------------------------
let mudUniform = { value: 0 };
function paintMaterial(ctx, map, extra = {}) {
  const m = new THREE.MeshPhysicalMaterial({
    map,
    color: 0xffffff,
    roughness: 0.3,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.045,
    envMapIntensity: 1.45,
    ...extra,
  });
  applyWetness(m, { amount: 0.45, darken: 0.86, gloss: 0.05, up: 0.5 });
  // mud: thrown up from the wheels, so it sits low and around the arches
  patchMaterial(m, 'body-mud', (shader) => {
    shader.uniforms.uMud = mudUniform;
    shader.uniforms.uMudNoise = { value: ctx.mats.tex.noise };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBodyPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBodyPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uMud;\nuniform sampler2D uMudNoise;\nvarying vec3 vBodyPos;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  float mN = texture2D(uMudNoise, vBodyPos.zy * 0.9).r * 0.6 + texture2D(uMudNoise, vBodyPos.zy * 3.1).r * 0.4;
  float mH = smoothstep(0.95, 0.24, vBodyPos.y + (mN - 0.5) * 0.35);
  float mArch = 0.0;
  mArch = max(mArch, 1.0 - smoothstep(0.42, 0.75, length(vec2(vBodyPos.z - (${CAR.frontAxleZ.toFixed(3)}), vBodyPos.y - ${CAR.wheelRadius.toFixed(3)}))));
  mArch = max(mArch, 1.0 - smoothstep(0.42, 0.75, length(vec2(vBodyPos.z - (${CAR.rearAxleZ.toFixed(3)}), vBodyPos.y - ${CAR.wheelRadius.toFixed(3)}))));
  float mK = clamp(uMud * (mH * 0.95 + mArch * 0.5) * smoothstep(0.25, 0.75, mN + uMud * 0.45), 0.0, 1.0);
  vec3 mCol = vec3(0.21, 0.115, 0.07) * (0.7 + 0.6 * mN);
  diffuseColor.rgb = mix(diffuseColor.rgb, mCol, mK);
  mudK = mK;
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.92, mudK);
`
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
material.clearcoat *= (1.0 - mudK);
`
      );
    // mudK has to exist before map_fragment uses it
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      '#include <clipping_planes_fragment>\nfloat mudK = 0.0;'
    );
  });
  return m;
}

// --- build ------------------------------------------------------------------
let group, mud;

export function build(ctx) {
  group = new THREE.Group();
  group.name = 'body';
  const rng = makeRng(1993);

  const sideR = paintMaterial(ctx, paintSide(true));
  const sideL = paintMaterial(ctx, paintSide(false));
  const top = paintMaterial(ctx, paintTop());
  const nose = paintMaterial(ctx, paintEnd(false));
  const tail = paintMaterial(ctx, paintEnd(true));
  const trim = new THREE.MeshStandardMaterial({ color: 0x15181a, roughness: 0.72, metalness: 0.1 });
  applyWetness(trim, { amount: 0.5, darken: 0.8, gloss: 0.2 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0d0e0f, roughness: 0.9 });
  applyWetness(rubber, { amount: 0.5, darken: 0.85, gloss: 0.3 });
  const cageMat = new THREE.MeshStandardMaterial({ color: 0xb9bec0, roughness: 0.35, metalness: 0.85 });
  const plateMat = new THREE.MeshStandardMaterial({ map: paintPlate('MST 4VL'), roughness: 0.5 });
  const plateMatR = new THREE.MeshStandardMaterial({ map: paintPlate('SS4 S16'), roughness: 0.5 });

  const add = (geo, mat, shadow = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = shadow;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };

  // --- sides ---
  add(sidePanel(1), sideR);
  add(sidePanel(-1), sideL);

  // --- bonnet ---
  const bonnet = grid(
    24,
    20,
    (u, v, o) => {
      const z = CAR.frontZ + 0.07 + v * (CAR.screenBase.z - CAR.frontZ - 0.07);
      const w = sideX(z, topY(z)) - 0.012;
      const x = (u * 2 - 1) * w;
      o[0] = x;
      o[1] = topY(z) + 0.012 - 0.05 * Math.pow(Math.abs(x) / w, 2.2);
      o[2] = z;
    },
  );
  withUV(bonnet, (x, y, z, o) => { o[0] = 0.5 + x / 1.8; o[1] = (z - CAR.frontZ) / 1.2; });
  add(bonnet, top);

  // --- roof ---
  const roof = grid(
    20,
    24,
    (u, v, o) => {
      const z = CAR.screenTop.z - 0.02 + v * (1.44 - CAR.screenTop.z + 0.02);
      const w = CAR.roofHalfWidth - 0.02;
      const x = (u * 2 - 1) * w;
      o[0] = x;
      o[1] = topY(z) + 0.012 - 0.035 * Math.pow(Math.abs(x) / w, 2.4);
      o[2] = z;
    },
  );
  withUV(roof, (x, y, z, o) => { o[0] = 0.5 + x / 1.8; o[1] = 0.55 + (z - CAR.screenTop.z) / 3.2; });
  add(roof, top);

  // --- nose ---
  const noseGeo = grid(
    24,
    10,
    (u, v, o) => {
      const t = u * 2 - 1;
      const w = sideX(CAR.frontZ, 0.5) - 0.01;
      const x = t * w;
      const y = SILL + v * (0.66 - SILL);
      o[0] = x;
      o[1] = y;
      o[2] = CAR.frontZ + 0.2 * Math.pow(Math.abs(t), 2.4) + 0.03 * Math.sin(v * Math.PI);
    },
  );
  withUV(noseGeo, (x, y, z, o) => { o[0] = 0.5 - x / 1.7; o[1] = (y - SILL) / 0.5; });
  add(noseGeo, nose);

  // --- tail ---
  const tailGeo = grid(
    24,
    10,
    (u, v, o) => {
      const t = u * 2 - 1;
      const w = sideX(CAR.rearZ, 0.6) - 0.01;
      const x = t * w;
      const y = SILL + v * (CAR.rearGlassBase.y - SILL);
      o[0] = x;
      o[1] = y;
      o[2] = CAR.rearZ - 0.16 * Math.pow(Math.abs(t), 2.6) - 0.02 * Math.sin(v * Math.PI);
    },
    { flip: true }
  );
  withUV(tailGeo, (x, y, z, o) => { o[0] = 0.5 + x / 1.7; o[1] = (y - SILL) / 0.75; });
  add(tailGeo, tail);

  // --- hatch surround above the tail (the rear glass sits in this opening) ---
  const hatch = grid(
    18,
    6,
    (u, v, o) => {
      const z0 = 1.44, z1 = CAR.rearGlassBase.z + 0.02;
      const z = z0 + v * (z1 - z0);
      const w = (CAR.rearGlassTop.halfWidth + 0.07) * (1 - v * 0.08);
      const x = (u * 2 - 1) * w;
      o[0] = x;
      o[1] = topY(z) + 0.01;
      o[2] = z;
    },
  );
  withUV(hatch, (x, y, z, o) => { o[0] = 0.5 + x / 1.8; o[1] = 0.9 + (z - 1.44) / 3.2; });
  add(hatch, top);

  // --- pillars ---
  const pil = [];
  for (const s of [-1, 1]) {
    // A pillar
    pil.push(tube([s * (CAR.screenBase.halfWidth + 0.02), CAR.screenBase.y - 0.02, CAR.screenBase.z + 0.02], [s * (CAR.screenTop.halfWidth + 0.03), CAR.screenTop.y, CAR.screenTop.z], 0.035, 6));
    // B pillar
    pil.push(tube([s * (sideX(0.3, BELT) - 0.02), BELT - 0.04, 0.3], [s * (CAR.roofHalfWidth - 0.01), topY(0.3), 0.3], 0.04, 6));
    // C pillar
    pil.push(tube([s * (sideX(1.5, BELT) - 0.02), BELT - 0.04, 1.52], [s * (CAR.roofHalfWidth - 0.02), topY(1.42), 1.42], 0.05, 6));
  }
  add(mergeGeometries(pil), sideR);

  // --- sills and floor ---
  const floor = [];
  for (const s of [-1, 1]) floor.push(box(0.06, 0.09, LEN - 0.5, s * 0.79, SILL + 0.02, 0));
  floor.push(box(1.5, 0.03, LEN - 0.3, 0, SILL - 0.01, 0));
  add(mergeGeometries(floor), trim);

  // --- arches: flare lip and a dark wheel well ---
  const lips = [], wells = [];
  for (const w of WHEELS) {
    const seg = 20;
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI;
      const z = w.z + Math.cos(a) * ARCH.radius;
      const y = CAR.wheelRadius + Math.sin(a) * ARCH.radius;
      ring.push([sideX(z, y) + 0.012, y, z]);
    }
    for (let i = 0; i < seg; i++) {
      const a = ring[i], b = ring[i + 1];
      lips.push(tube([a[0] * w.side, a[1], a[2]], [b[0] * w.side, b[1], b[2]], 0.015, 6));
    }
    // wheel well: a dark half drum behind the wheel
    const drum = new THREE.CylinderGeometry(ARCH.radius + 0.03, ARCH.radius + 0.03, 0.34, 18, 1, true, 0, Math.PI);
    drum.rotateZ(Math.PI / 2);
    drum.rotateX(-Math.PI / 2);
    drum.translate(w.side * 0.72, CAR.wheelRadius, w.z);
    wells.push(drum);
    wells.push(box(0.34, 0.5, 0.02, w.side * 0.72, CAR.wheelRadius + 0.1, w.z - ARCH.radius - 0.02));
    wells.push(box(0.34, 0.5, 0.02, w.side * 0.72, CAR.wheelRadius + 0.1, w.z + ARCH.radius + 0.02));
  }
  add(mergeGeometries(lips), sideR);
  const wellMat = new THREE.MeshStandardMaterial({ color: 0x0a0b0c, roughness: 0.95, side: THREE.DoubleSide });
  add(mergeGeometries(wells), wellMat, false);

  // --- bumpers, splitter, tow hooks, plates ---
  const bump = [];
  bump.push(box(CAR.width + 0.02, 0.2, 0.12, 0, 0.36, CAR.frontZ - 0.03));
  bump.push(box(CAR.width + 0.02, 0.22, 0.12, 0, 0.37, CAR.rearZ + 0.03));
  bump.push(box(1.2, 0.03, 0.16, 0, 0.24, CAR.frontZ - 0.08));
  add(mergeGeometries(bump), trim);
  const hooks = [];
  for (const s of [-1, 1]) {
    const t = new THREE.TorusGeometry(0.035, 0.01, 6, 14);
    t.rotateY(Math.PI / 2);
    t.translate(s * 0.42, 0.3, CAR.frontZ - 0.1);
    hooks.push(t);
    const t2 = t.clone();
    t2.translate(0, 0.02, LEN + 0.16);
    hooks.push(t2);
  }
  add(mergeGeometries(hooks), new THREE.MeshStandardMaterial({ color: 0xd23a2a, roughness: 0.5, metalness: 0.3 }));
  const pl = new THREE.PlaneGeometry(0.34, 0.085);
  pl.rotateY(Math.PI);
  pl.translate(0, 0.44, CAR.frontZ - 0.092);
  add(pl, plateMat, false);
  const pl2 = new THREE.PlaneGeometry(0.34, 0.085);
  pl2.translate(0, 0.52, CAR.rearZ + 0.092);
  add(pl2, plateMatR, false);

  // --- roof scoop ---
  const scoop = [];
  scoop.push(box(0.36, 0.05, 0.42, 0, topY(0.1) + 0.035, 0.1));
  scoop.push(box(0.3, 0.06, 0.03, 0, topY(0.1) + 0.03, -0.115));
  add(mergeGeometries(scoop), sideR);
  const scoopMouth = new THREE.PlaneGeometry(0.28, 0.045);
  scoopMouth.rotateY(Math.PI);
  scoopMouth.translate(0, topY(0.1) + 0.032, -0.132);
  add(scoopMouth, new THREE.MeshStandardMaterial({ color: 0x08090a, roughness: 0.9 }), false);

  // --- rear wing ---
  const wing = [];
  wing.push(box(1.42, 0.028, 0.26, 0, 1.47, 1.5, 0.1));
  for (const s of [-1, 1]) {
    wing.push(box(0.03, 0.17, 0.22, s * 0.69, 1.4, 1.48));
    wing.push(box(0.028, 0.1, 0.3, s * 0.71, 1.48, 1.5));
  }
  wing.push(box(1.42, 0.07, 0.02, 0, 1.44, 1.62));
  add(mergeGeometries(wing), sideR);

  // --- bonnet louvres (real slats over the painted slots) ---
  const louv = [];
  for (const bx of [-0.42, 0.3]) {
    for (let i = 0; i < 6; i++) {
      const z = -1.62 + i * 0.09;
      louv.push(box(0.2, 0.012, 0.05, bx, topY(z) + 0.02, z, -0.5));
    }
  }
  add(mergeGeometries(louv), trim);

  // --- mud flaps ---
  const flaps = [];
  for (const w of WHEELS) {
    flaps.push(box(0.24, 0.3, 0.014, w.side * 0.74, 0.22, w.z + (w.front ? 0.5 : 0.47)));
  }
  add(mergeGeometries(flaps), rubber);

  // --- door mirrors ---
  const mir = [];
  for (const s of [-1, 1]) {
    mir.push(box(0.05, 0.04, 0.06, s * 0.88, BELT + 0.03, -0.72));
    mir.push(box(0.16, 0.1, 0.05, s * 0.97, BELT + 0.07, -0.72));
  }
  add(mergeGeometries(mir), trim);

  // --- window seals around the openings ---
  const seals = [];
  for (const s of [-1, 1]) {
    const x = s * (sideX(0, BELT) + 0.004);
    seals.push(tube([x, BELT, CAR.screenBase.z + 0.04], [x, BELT, 1.5], 0.014, 5));
  }
  seals.push(tube([-CAR.screenBase.halfWidth, CAR.screenBase.y + 0.005, CAR.screenBase.z - 0.01], [CAR.screenBase.halfWidth, CAR.screenBase.y + 0.005, CAR.screenBase.z - 0.01], 0.016, 5));
  seals.push(tube([-CAR.rearGlassBase.halfWidth, CAR.rearGlassBase.y + 0.005, CAR.rearGlassBase.z + 0.01], [CAR.rearGlassBase.halfWidth, CAR.rearGlassBase.y + 0.005, CAR.rearGlassBase.z + 0.01], 0.016, 5));
  add(mergeGeometries(seals), rubber);

  // --- roll cage ---
  const cage = [];
  const mh = CAGE.mainHoop, fh = CAGE.frontHoop;
  for (const s of [-1, 1]) {
    cage.push(tube([s * mh.halfWidth, mh.footY, mh.z], [s * mh.halfWidth, mh.topY, mh.z], CAGE.tube));
    cage.push(tube([s * fh.halfWidth, fh.footY, fh.z], [s * fh.halfWidth, fh.topY, fh.z], CAGE.tube));
    cage.push(tube([s * fh.halfWidth, fh.topY, fh.z], [s * mh.halfWidth, mh.topY, mh.z], CAGE.tube));
    cage.push(tube([s * fh.halfWidth, CAGE.doorBar.y, CAGE.doorBar.z0], [s * mh.halfWidth, CAGE.doorBar.y, CAGE.doorBar.z1], CAGE.tube));
    cage.push(tube([s * fh.halfWidth, fh.topY, fh.z], [s * (CAR.roofHalfWidth - 0.06), fh.topY + 0.02, CAR.screenTop.z + 0.05], CAGE.tube));
  }
  cage.push(tube([-mh.halfWidth, mh.topY, mh.z], [mh.halfWidth, mh.topY, mh.z], CAGE.tube));
  cage.push(tube([-fh.halfWidth, fh.topY, fh.z], [fh.halfWidth, fh.topY, fh.z], CAGE.tube));
  cage.push(tube([-mh.halfWidth, CAGE.harnessBarY, mh.z], [mh.halfWidth, CAGE.harnessBarY, mh.z], CAGE.tube));
  cage.push(tube([-mh.halfWidth, mh.topY, mh.z], [0, mh.footY + 0.1, mh.z + 0.45], CAGE.tube));
  cage.push(tube([mh.halfWidth, mh.topY, mh.z], [0, mh.footY + 0.1, mh.z + 0.45], CAGE.tube));
  add(mergeGeometries(cage), cageMat);

  ctx.car.root.add(group);
  ctx.car.body = group;
  ctx.car.mudUniform = mudUniform;
  void rng;
  void mud;
}

export function update(dt, ctx) {
  mudUniform.value = ctx.car.mud;
}
