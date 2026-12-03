// Lights, glass, wipers and windscreen rain for the Varuna S16.
//
// Everything here hangs off ctx.car.root in the car frame (+X right, +Y up,
// -Z forward) and is built against CAR / WIPER from lib/carSpec.js:
//
//   - headlamps, the four-lamp bonnet pod and the tail clusters are real
//     geometry: housing, reflector bowl, bulb, fluted lens and bezel. Their
//     glow comes from the reflector and the bulb, never from a flat quad.
//   - three real SpotLights (two headlamps, one pod). The left headlamp and the
//     pod cast shadows at night; nothing of mine casts shadows at dusk, so the
//     dusk key light stays the only shadow caster.
//   - glass: windscreen, four side panes and the rear hatch glass, each with a
//     rubber seal, tinted and reflecting the PMREM sky. The panes sit a few
//     millimetres inside the body envelope so the frames body.js builds cover
//     their edges.
//   - wipers: two blades that pivot at the base of the screen and sweep on
//     ctx.clock.t. The rubber is re-seated on the (slightly crowned) glass every
//     frame, so the blade really lies on the screen at every angle.
//   - rain on the glass: a stateless shader. Every drop's life is a function of
//     ctx.clock.t, and each fragment knows when a blade last passed over it
//     (the sweep is periodic, so that time is closed-form). Drops only grow
//     where the glass has not been wiped. The rain layer is on layer 1 so the
//     planar reflection pass skips it.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR, WIPER } from '../lib/carSpec.js';
import { patchMaterial } from '../lib/materials.js';
import { paintTexture, normalFromHeight } from '../lib/canvasTex.js';
import { LAYER_NO_REFLECT } from '../lib/reflection.js';

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ---------------------------------------------------------------------------
// screen frame: the plane of the windscreen. x runs along the base, w runs up
// the rake, n points out of the glass (up and forward).
// ---------------------------------------------------------------------------
const SCR = (() => {
  const b = CAR.screenBase, t = CAR.screenTop;
  const dir = new THREE.Vector3(0, t.y - b.y, t.z - b.z);
  const len = dir.length();
  dir.normalize();
  const n = new THREE.Vector3().crossVectors(dir, AX).normalize();
  if (n.y < 0) n.negate();
  return { b, t, dir, len, n, bulge: 0.011 };
})();

/** Point on the windscreen for screen coordinates (x, w) in metres. */
function scrPoint(x, w, out) {
  const v = w / SCR.len;
  const hw = SCR.b.halfWidth + (SCR.t.halfWidth - SCR.b.halfWidth) * clamp01(v);
  const u = clamp01(Math.abs(x) / hw) * Math.sign(x);
  const bulge = SCR.bulge * (1 - u * u) * Math.sin(Math.PI * clamp01(v));
  return out.set(x, SCR.b.y + SCR.dir.y * w, SCR.b.z + SCR.dir.z * w).addScaledVector(SCR.n, bulge);
}

// wiper layout in screen coordinates (metres)
const WIP = {
  pivots: [new THREE.Vector2(-0.52, -0.012), new THREE.Vector2(0.12, -0.012)],
  r0: 0.06,
  r1: 0.58,
  rMid: 0.32,
  stations: 14,
};

// ---------------------------------------------------------------------------
// textures
// ---------------------------------------------------------------------------
function makeTextures() {
  const clamp = THREE.ClampToEdgeWrapping;
  // fluted headlamp / pod lens
  const lensNormal = normalFromHeight(
    256,
    (u, v) => {
      const flute = Math.pow(Math.abs(Math.sin(u * Math.PI * 12)), 0.7);
      const rib = Math.pow(Math.abs(Math.sin(v * Math.PI * 5)), 2) * 0.22;
      return flute * 0.75 + rib;
    },
    2.6,
    { wrap: clamp }
  );
  const lensGlow = paintTexture(
    128,
    128,
    (g, w, h) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 12; i++) {
        const x = ((i + 0.5) / 12) * w;
        const grd = g.createLinearGradient(x - w / 24, 0, x + w / 24, 0);
        grd.addColorStop(0, 'rgba(255,255,255,0.10)');
        grd.addColorStop(0.5, 'rgba(255,255,255,1)');
        grd.addColorStop(1, 'rgba(255,255,255,0.10)');
        g.fillStyle = grd;
        g.fillRect(x - w / 24, 0, w / 12, h);
      }
    },
    { wrap: clamp }
  );
  // reflector bowl: hot centre, cool rim, a hint of the facets
  const reflGlow = paintTexture(
    128,
    128,
    (g, w, h) => {
      const grd = g.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, w / 2);
      grd.addColorStop(0, '#ffffff');
      grd.addColorStop(0.22, '#c8c8c8');
      grd.addColorStop(0.55, '#5c5c5c');
      grd.addColorStop(1, '#1c1c1c');
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
      g.globalAlpha = 0.3;
      g.strokeStyle = '#000';
      g.lineWidth = 2;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        g.beginPath();
        g.moveTo(w / 2 + Math.cos(a) * 8, h / 2 + Math.sin(a) * 8);
        g.lineTo(w / 2 + Math.cos(a) * w * 0.5, h / 2 + Math.sin(a) * h * 0.5);
        g.stroke();
      }
      g.globalAlpha = 1;
    },
    { wrap: clamp }
  );
  // tail lamp lens: prismatic grid
  const tailNormal = normalFromHeight(
    128,
    (u, v) => {
      const a = Math.abs(Math.sin(u * Math.PI * 18));
      const b = Math.abs(Math.sin(v * Math.PI * 9));
      return Math.min(a, b);
    },
    2.2,
    { wrap: clamp }
  );
  const tailGlow = paintTexture(
    128,
    64,
    (g, w, h) => {
      g.fillStyle = '#3a3a3a';
      g.fillRect(0, 0, w, h);
      const grd = g.createLinearGradient(0, 0, 0, h);
      grd.addColorStop(0, 'rgba(255,255,255,0.2)');
      grd.addColorStop(0.5, 'rgba(255,255,255,0.9)');
      grd.addColorStop(1, 'rgba(255,255,255,0.2)');
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(0,0,0,0.5)';
      for (let i = 0; i <= 18; i++) g.fillRect((i / 18) * w - 0.75, 0, 1.5, h);
      for (let j = 0; j <= 9; j++) g.fillRect(0, (j / 9) * h - 0.75, w, 1.5);
    },
    { wrap: clamp }
  );
  return { lensNormal, lensGlow, reflGlow, tailNormal, tailGlow };
}

// ---------------------------------------------------------------------------
// lamp geometry. Lamp frame: the lens plane is z = 0 and faces -Z, the bucket
// runs back to z = +depth.
// ---------------------------------------------------------------------------
function bowlProfile(R, depth, steps = 10) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const k = i / steps;
    const rad = Math.max(0.002, R * (1 - 0.86 * Math.pow(k, 1.5)));
    pts.push(new THREE.Vector2(rad, -depth * Math.sin(k * Math.PI * 0.5)));
  }
  return pts;
}

function planarUv(geo, R) {
  const p = geo.attributes.position;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = 0.5 + p.getX(i) / (2 * R);
    uv[i * 2 + 1] = 0.5 + p.getZ(i) / (2 * R);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

function lensGeometry(R, sag, seg = 32, rings = 5) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= rings; i++) {
    const k = i / rings;
    const rad = R * k;
    const z = -sag * (1 - k * k);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const x = Math.cos(a) * rad, y = Math.sin(a) * rad;
      pos.push(x, y, z);
      uv.push(0.5 + x / (2 * R), 0.5 + y / (2 * R));
    }
  }
  const row = seg + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * row + j, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** The five parts of one round lamp, in the lamp frame. */
function lampParts(R, depth) {
  const bucket = new THREE.LatheGeometry(bowlProfile(R + 0.004, depth), 28);
  const reflector = planarUv(new THREE.LatheGeometry(bowlProfile(R, depth - 0.006), 28), R);
  const lens = lensGeometry(R, R * 0.13);
  const bezel = new THREE.TorusGeometry(R + 0.003, 0.0058, 8, 40).translate(0, 0, -0.002);
  const bulb = new THREE.SphereGeometry(R * 0.17, 14, 10).translate(0, 0, depth * 0.6);
  const base = new THREE.CylinderGeometry(R * 0.11, R * 0.14, depth * 0.34, 10)
    .rotateX(Math.PI / 2)
    .translate(0, 0, depth * 0.82);
  // lathe + torus + sphere + cylinder all end up in the lamp frame after this
  for (const g of [bucket, reflector]) g.rotateX(-Math.PI / 2);
  return { bucket, reflector, lens, bezel, bulb, base };
}

/** Clone the lamp parts to a list of positions and merge each part. */
function lampSet(R, depth, positions) {
  const parts = lampParts(R, depth);
  const out = {};
  for (const key of Object.keys(parts)) {
    const list = positions.map((p) => parts[key].clone().translate(p.x, p.y, p.z));
    out[key] = list.length > 1 ? mergeGeometries(list) : list[0];
  }
  return out;
}

// ---------------------------------------------------------------------------
// glass panes. `point(a, b, out)` maps a in [-1,1] across and b in [0,1] up to
// a car-space point; the grid, its tangents and its screen coordinates (metres)
// come from that one function, so the seal, the glass and the rain layer always
// agree.
// ---------------------------------------------------------------------------
const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _r = new THREE.Vector3();
const _t = new THREE.Vector3();
const _s2 = new THREE.Vector2();

function buildPane(point, scr, nu, nv, offset, outward) {
  const pos = [], sc = [], tu = [], tv = [], idx = [];
  const e = 0.02;
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const a = -1 + (2 * i) / nu, b = j / nv;
      point(a, b, _p);
      point(Math.min(1, a + e), b, _q);
      point(Math.max(-1, a - e), b, _r);
      _q.sub(_r).normalize();
      tu.push(_q.x, _q.y, _q.z);
      point(a, Math.min(1, b + e), _q);
      point(a, Math.max(0, b - e), _r);
      _q.sub(_r).normalize();
      tv.push(_q.x, _q.y, _q.z);
      // local normal, flipped to the outside
      _r.crossVectors(_q, _t.set(tu[tu.length - 3], tu[tu.length - 2], tu[tu.length - 1])).normalize();
      if (_r.dot(outward) < 0) _r.negate();
      if (offset) _p.addScaledVector(_r, offset);
      pos.push(_p.x, _p.y, _p.z);
      scr(a, b, _s2);
      sc.push(_s2.x, _s2.y);
    }
  }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aScr', new THREE.Float32BufferAttribute(sc, 2));
  g.setAttribute('aTanU', new THREE.Float32BufferAttribute(tu, 3));
  g.setAttribute('aTanV', new THREE.Float32BufferAttribute(tv, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Rubber bead around the edge of a pane: a flat tube hugging the perimeter. */
function buildSeal(point, nu, nv, outward, width = 0.016, height = 0.007, overlap = 0.006) {
  const st = [];
  const add = (a, b, da, db) => {
    point(a, b, _p);
    point(Math.min(1, a + 0.02), b, _q);
    point(Math.max(-1, a - 0.02), b, _r);
    const tu = _q.clone().sub(_r).normalize();
    point(a, Math.min(1, b + 0.02), _q);
    point(a, Math.max(0, b - 0.02), _r);
    const tv = _q.clone().sub(_r).normalize();
    const n = new THREE.Vector3().crossVectors(tu, tv).normalize();
    if (n.dot(outward) < 0) n.negate();
    const o = tu.clone().multiplyScalar(da).addScaledVector(tv, db).normalize();
    st.push({ p: _p.clone(), n, o });
  };
  for (let i = 0; i <= nu; i++) add(-1 + (2 * i) / nu, 0, 0, -1);
  for (let j = 1; j <= nv; j++) add(1, j / nv, 1, 0);
  for (let i = nu - 1; i >= 0; i--) add(-1 + (2 * i) / nu, 1, 0, 1);
  for (let j = nv - 1; j >= 1; j--) add(-1, j / nv, -1, 0);

  const pos = [], idx = [];
  const corner = (s, k) => {
    const du = k === 0 || k === 3 ? -overlap : width;
    const dn = k < 2 ? 0.0006 : height;
    return [s.p.x + s.o.x * du + s.n.x * dn, s.p.y + s.o.y * du + s.n.y * dn, s.p.z + s.o.z * du + s.n.z * dn];
  };
  for (const s of st) for (let k = 0; k < 4; k++) pos.push(...corner(s, k));
  const n = st.length;
  for (let i = 0; i < n; i++) {
    const a = i * 4, b = ((i + 1) % n) * 4;
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      idx.push(a + k, b + k, a + k2, a + k2, b + k, b + k2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// --- the panes themselves ----------------------------------------------------
function screenPanePoint(a, b, out) {
  const hw = SCR.b.halfWidth + (SCR.t.halfWidth - SCR.b.halfWidth) * b;
  return scrPoint(a * hw, b * SCR.len, out);
}
const screenScr = (a, b, out) => {
  const hw = SCR.b.halfWidth + (SCR.t.halfWidth - SCR.b.halfWidth) * b;
  return out.set(a * hw, b * SCR.len);
};
const screenOut = SCR.n.clone();

const REAR = (() => {
  const b = CAR.rearGlassBase, t = CAR.rearGlassTop;
  const dir = new THREE.Vector3(0, t.y - b.y, t.z - b.z);
  const len = dir.length();
  dir.normalize();
  const n = new THREE.Vector3().crossVectors(dir, AX).normalize();
  if (n.y < 0) n.negate();
  return { b, t, dir, len, n, bulge: 0.009 };
})();
function rearPoint(a, b, out) {
  const hw = REAR.b.halfWidth + (REAR.t.halfWidth - REAR.b.halfWidth) * b;
  const u = clamp01(Math.abs(a));
  const bulge = REAR.bulge * (1 - u * u) * Math.sin(Math.PI * clamp01(b));
  return out
    .set(a * hw, REAR.b.y + REAR.dir.y * b * REAR.len, REAR.b.z + REAR.dir.z * b * REAR.len)
    .addScaledVector(REAR.n, bulge);
}
const rearScr = (a, b, out) => {
  const hw = REAR.b.halfWidth + (REAR.t.halfWidth - REAR.b.halfWidth) * b;
  return out.set(a * hw, b * REAR.len);
};
const rearOut = REAR.n.clone();

// side glass: inset a few millimetres inside the body side (0.84 at the
// beltline, 0.78 at the roof) and overlapping the pillars by ~15 mm.
const SIDE = { yb: 0.905, yt: 1.345, xb: 0.826, xt: 0.775, bulge: 0.007 };
function sidePane(sx, zf0, zf1, zr0, zr1) {
  const point = (a, b, out) => {
    const y = SIDE.yb + (SIDE.yt - SIDE.yb) * b;
    const zf = zf0 + (zf1 - zf0) * b;
    const zr = zr0 + (zr1 - zr0) * b;
    const z = zf + (zr - zf) * (a * 0.5 + 0.5);
    const x = SIDE.xb + (SIDE.xt - SIDE.xb) * b + sx * SIDE.bulge * (1 - a * a) * Math.sin(Math.PI * b);
    return out.set(sx * x, y, z);
  };
  const scr = (a, b, out) => {
    const zf = zf0 + (zf1 - zf0) * b;
    const zr = zr0 + (zr1 - zr0) * b;
    return out.set(((a * 0.5 + 0.5) * (zr - zf)) * sx, b * (SIDE.yt - SIDE.yb));
  };
  return { point, scr };
}

// ---------------------------------------------------------------------------
// rain on glass: a stateless shader patch on a thin transparent layer that
// sits 1.5 mm outside each pane.
// ---------------------------------------------------------------------------
const RAIN_VERT_PARS = /* glsl */ `
attribute vec2 aScr;
attribute vec3 aTanU;
attribute vec3 aTanV;
varying vec2 vScr;
varying vec3 vTanU;
varying vec3 vTanV;
`;
const RAIN_VERT = /* glsl */ `
vScr = aScr;
vTanU = normalize(normalMatrix * aTanU);
vTanV = normalize(normalMatrix * aTanV);
`;
const RAIN_FRAG_PARS = /* glsl */ `
uniform float uTime;
uniform vec4 uWipe;   // park angle, sweep, period, enabled
uniform vec4 uWipA;   // pivot x, pivot w, r0, r1
uniform vec4 uWipB;
uniform float uRain;
varying vec2 vScr;
varying vec3 vTanU;
varying vec3 vTanV;

float rHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// seconds since a blade last passed this point of the glass (60 if it never does)
float wipeSince(vec2 p, vec4 w) {
  vec2 d = p - w.xy;
  float r = length(d);
  float a = (atan(d.y, d.x) - uWipe.x) / uWipe.y;
  if (a < -0.015 || a > 1.015 || r < w.z - 0.012 || r > w.w + 0.012) return 60.0;
  a = clamp(a, 0.0, 1.0);
  float ph = fract(uTime / uWipe.z);
  float phUp = acos(clamp(1.0 - 2.0 * a, -1.0, 1.0)) / 6.2831853;
  float phDn = 1.0 - phUp;
  float since = (ph - phDn) * uWipe.z;
  if (ph < phUp) since = (ph + 1.0 - phDn) * uWipe.z;
  else if (ph < phDn) since = (ph - phUp) * uWipe.z;
  return max(since, 0.0);
}

// one sitting drop per cell: grows, holds, merges away
vec3 dropCell(vec2 p, float cell, float seed, float gate, float density) {
  vec2 g = p / cell;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  if (rHash(id + seed) > density) return vec3(0.0);
  float h = rHash(id * 1.31 + seed + 4.7);
  float P = 2.4 + 5.0 * rHash(id * 1.7 + seed + 11.0);
  float life = fract(uTime / P + rHash(id * 2.3 + seed + 23.0));
  float grow = smoothstep(0.0, 0.22, life) * (1.0 - smoothstep(0.82, 1.0, life));
  float R = (0.16 + 0.2 * h) * grow * gate;
  vec2 c = (vec2(rHash(id + seed + 3.1), rHash(id + seed + 7.7)) - 0.5) * 0.36;
  vec2 d = f - c;
  float m = smoothstep(R, R * 0.5, length(d)) * step(0.03, R);
  return vec3(-d / max(R, 1e-3) * m, m);
}

// a drop that runs down the glass leaving a trail
vec3 dropRun(vec2 p, vec2 cs, float seed, float gate) {
  vec2 g = p / cs;
  vec2 id = floor(g);
  vec3 acc = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    vec2 cid = id + vec2(0.0, float(k));
    float h = rHash(cid + seed);
    if (h > 0.6) continue;
    float P = 2.6 + 3.6 * rHash(cid + seed + 5.0);
    float ph = fract(uTime / P + rHash(cid + seed + 9.0));
    float run = smoothstep(0.08, 0.72, ph);
    float headY = 1.05 - run * 3.1;
    float fy = g.y - cid.y;
    float fx = g.x - cid.x - 0.5 - (rHash(cid + seed + 13.0) - 0.5) * 0.5;
    vec2 d = vec2(fx * cs.x, (fy - headY) * cs.y);
    float life = smoothstep(0.0, 0.08, ph) * (1.0 - smoothstep(0.8, 0.95, ph));
    float R = 0.0062 * life * gate;
    float m = smoothstep(R, R * 0.45, length(d)) * step(0.0006, R);
    acc.xy += -d / max(R, 1e-4) * m;
    float trail = smoothstep(0.0026, 0.0008, abs(d.x)) * step(0.0, d.y) * (1.0 - smoothstep(0.0, 0.2, d.y));
    trail *= 0.6 * life * gate;
    acc.x += -sign(d.x) * trail * 0.8;
    acc.z = max(acc.z, max(m, trail));
  }
  return acc;
}
`;
const RAIN_NORMAL = /* glsl */ `
float rainSince = 60.0;
vec3 rainSlope = vec3(0.0);
float rainMask = 0.0;
{
  if (uWipe.w > 0.5) rainSince = min(wipeSince(vScr, uWipA), wipeSince(vScr, uWipB));
  float gate = smoothstep(0.5, 1.65, rainSince) * uRain;
  vec3 d1 = dropCell(vScr, 0.023, 1.0, gate, 0.3);
  vec3 d2 = dropCell(vScr + 3.7, 0.013, 2.0, gate, 0.4);
  vec3 d3 = dropCell(vScr + 1.9, 0.0075, 4.0, gate, 0.3);
  vec3 d4 = dropRun(vScr, vec2(0.036, 0.16), 3.0, gate);
  rainSlope = d1 + d2 * 0.8 + d3 * 0.5 + d4;
  rainMask = max(max(d1.z, d2.z * 0.8), max(d3.z * 0.35, d4.z));
  normal = normalize(normal + (vTanU * rainSlope.x + vTanV * rainSlope.y) * 0.55);
}
`;
const RAIN_OUT = /* glsl */ `
{
  float rim = clamp(length(rainSlope), 0.0, 1.0);
  // water: a clear body that darkens what is behind it, and a bright refracted edge
  // a bead of water is clear in the middle with a bright refracted edge; a
  // dark body turns the glass into a leopard skin
  diffuseColor.rgb = mix(vec3(0.07, 0.085, 0.1), vec3(0.55, 0.62, 0.68), rim * rim);
  diffuseColor.a = clamp(rainMask * (0.1 + 0.8 * rim), 0.0, 1.0);
  outgoingLight += vec3(0.5, 0.56, 0.62) * rim * rim * rainMask * 0.32 * uSky;
}
`;

function makeRainMaterial(uniforms) {
  const m = new THREE.MeshPhysicalMaterial({
    color: 0x0b0f12,
    roughness: 0.07,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 1.5,
  });
  patchMaterial(m, 'rain-on-glass', (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${RAIN_VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${RAIN_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uSky;\n${RAIN_FRAG_PARS}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${RAIN_NORMAL}`)
      .replace('#include <opaque_fragment>', `${RAIN_OUT}\n#include <opaque_fragment>`);
  });
  return m;
}

// ---------------------------------------------------------------------------
// module state
// ---------------------------------------------------------------------------
let S = null;

function buildLamps(ctx, tex, group) {
  const lampMats = (shared) => {
    const housing = new THREE.MeshStandardMaterial({ color: 0x17191c, roughness: 0.4, metalness: 0.25, side: THREE.DoubleSide });
    ctx.mats.applyWetness(housing, { amount: 0.55, darken: 0.85, gloss: 0.16, up: 0.3 });
    const reflector = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.14,
      metalness: 1,
      emissive: 0xfff0d6,
      emissiveMap: tex.reflGlow,
      emissiveIntensity: 0,
      side: THREE.DoubleSide,
    });
    const lens = new THREE.MeshPhysicalMaterial({
      color: 0xdfe8ee,
      roughness: 0.06,
      metalness: 0,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
      normalMap: tex.lensNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      emissive: 0xfff2dc,
      emissiveMap: tex.lensGlow,
      emissiveIntensity: 0,
      envMapIntensity: 1.2,
    });
    const bezel = new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.22, metalness: 1 });
    const bulb = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      emissive: 0xfff4e0,
      emissiveIntensity: 0,
    });
    return { housing, reflector, lens, bezel, bulb, ...shared };
  };

  // --- headlamps ------------------------------------------------------------
  const hl = CAR.headlamp;
  const headGeo = lampSet(hl.radius, 0.1, [
    new THREE.Vector3(-hl.x, hl.y, hl.z - 0.035),
    new THREE.Vector3(hl.x, hl.y, hl.z - 0.035),
  ]);
  const headMats = lampMats();
  const head = new THREE.Group();
  head.name = 'headlamps';
  const add = (parent, geo, mat, order = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = order;
    parent.add(m);
    return m;
  };
  const housingGeo = mergeGeometries([headGeo.bucket, headGeo.base]);
  add(head, housingGeo, headMats.housing);
  add(head, headGeo.reflector, headMats.reflector);
  add(head, headGeo.bulb, headMats.bulb);
  add(head, headGeo.bezel, headMats.bezel);
  add(head, headGeo.lens, headMats.lens, 4);
  group.add(head);

  // --- light pod ------------------------------------------------------------
  const lp = CAR.lightPod;
  const podPos = [];
  for (let i = 0; i < lp.count; i++) podPos.push(new THREE.Vector3(lp.x + (i - (lp.count - 1) / 2) * lp.spacing, lp.y, lp.z - 0.105));
  const podGeo = lampSet(lp.lampRadius, 0.05, podPos);
  const podMats = lampMats();
  const pod = new THREE.Group();
  pod.name = 'lightPod';
  const shell = podShellGeometry();
  add(pod, shell.body, podMats.housing);
  add(pod, shell.panel, podMats.housing);
  add(pod, mergeGeometries([podGeo.bucket, podGeo.base]), podMats.housing);
  add(pod, podGeo.reflector, podMats.reflector);
  add(pod, podGeo.bulb, podMats.bulb);
  add(pod, podGeo.bezel, podMats.bezel);
  add(pod, podGeo.lens, podMats.lens, 4);
  group.add(pod);

  // --- tail clusters --------------------------------------------------------
  const tl = CAR.tailLamp;
  const housings = [], trays = [], brakes = [], tails = [], ambers = [];
  for (const sx of [-1, 1]) {
    const cx = sx * tl.x;
    housings.push(taperBox(tl.w - 0.03, tl.h - 0.03, tl.w + 0.026, tl.h + 0.026, tl.z - 0.108, tl.z - 0.006, cx, tl.y));
    // bezel frame around the lens
    const fz = tl.z + 0.012, fd = 0.03;
    housings.push(new THREE.BoxGeometry(tl.w + 0.026, 0.011, fd).translate(cx, tl.y + tl.h / 2 + 0.007, fz));
    housings.push(new THREE.BoxGeometry(tl.w + 0.026, 0.011, fd).translate(cx, tl.y - tl.h / 2 - 0.007, fz));
    housings.push(new THREE.BoxGeometry(0.011, tl.h + 0.026, fd).translate(cx + (tl.w / 2 + 0.007), tl.y, fz));
    housings.push(new THREE.BoxGeometry(0.011, tl.h + 0.026, fd).translate(cx - (tl.w / 2 + 0.007), tl.y, fz));
    // section dividers
    const x0 = cx + sx * (tl.w / 2); // outer edge
    const wBrake = 0.115, wTail = 0.075, wAmber = tl.w - wBrake - wTail;
    const xBrake = x0 - sx * (wBrake / 2);
    const xTail = x0 - sx * (wBrake + wTail / 2);
    const xAmber = x0 - sx * (wBrake + wTail + wAmber / 2);
    for (const dx of [wBrake, wBrake + wTail]) {
      housings.push(new THREE.BoxGeometry(0.005, tl.h, fd).translate(x0 - sx * dx, tl.y, fz));
    }
    trays.push(new THREE.BoxGeometry(tl.w, tl.h, 0.006).translate(cx, tl.y, tl.z - 0.002));
    const lensZ = tl.z + 0.008;
    brakes.push(new THREE.BoxGeometry(wBrake - 0.006, tl.h - 0.004, 0.014).translate(xBrake, tl.y, lensZ));
    tails.push(new THREE.BoxGeometry(wTail - 0.006, tl.h - 0.004, 0.014).translate(xTail, tl.y, lensZ));
    ambers.push(new THREE.BoxGeometry(wAmber - 0.006, tl.h - 0.004, 0.014).translate(xAmber, tl.y, lensZ));
  }
  const tailHousingMat = new THREE.MeshStandardMaterial({ color: 0x0e1012, roughness: 0.5, metalness: 0.2 });
  const trayMat = new THREE.MeshStandardMaterial({
    color: 0x8a1c16,
    roughness: 0.28,
    metalness: 0.9,
    emissive: 0xff2a12,
    emissiveIntensity: 0,
  });
  const lensMat = (color, emissive, opacity = 0.8) =>
    new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.2,
      metalness: 0,
      transparent: true,
      opacity,
      depthWrite: false,
      normalMap: tex.tailNormal,
      normalScale: new THREE.Vector2(0.5, 0.5),
      emissive,
      emissiveMap: tex.tailGlow,
      emissiveIntensity: 0,
      envMapIntensity: 1.1,
    });
  const brakeMat = lensMat(0x4a0705, 0xff1408);
  const tailMat = lensMat(0x4a0705, 0xff1408);
  const amberMat = lensMat(0x8a4a08, 0xff8a10, 0.94);
  const tail = new THREE.Group();
  tail.name = 'tailLamps';
  add(tail, mergeGeometries(housings), tailHousingMat);
  add(tail, mergeGeometries(trays), trayMat);
  add(tail, mergeGeometries(brakes), brakeMat, 4);
  add(tail, mergeGeometries(tails), tailMat, 4);
  add(tail, mergeGeometries(ambers), amberMat, 4);
  group.add(tail);

  // --- high-level brake light inside the top of the hatch glass -------------
  const bar = new THREE.Group();
  const tilt = Math.atan2(REAR.dir.z, REAR.dir.y);
  bar.position.set(0, REAR.t.y - 0.045, REAR.t.z + 0.022);
  bar.rotation.x = tilt;
  const barBody = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 0.022), tailHousingMat);
  const barLens = new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.019, 0.008).translate(0, 0, 0.014), brakeMat);
  barLens.renderOrder = 4;
  bar.add(barBody, barLens);
  group.add(bar);

  return {
    headMats,
    podMats,
    brakeMat,
    tailMat,
    amberMat,
    trayMat,
  };
}

/** Box whose rear face (z1) and front face (z0) have different sizes. */
function taperBox(w0, h0, w1, h1, z0, z1, cx, cy) {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const back = p.getZ(i) > 0;
    p.setXYZ(i, cx + p.getX(i) * (back ? w1 : w0), cy + p.getY(i) * (back ? h1 : h0), back ? z1 : z0);
  }
  g.computeVertexNormals();
  return g;
}

/** Moulded bonnet pod: a rounded bar that tapers back into the bonnet. */
function podShellGeometry() {
  const lp = CAR.lightPod;
  const zf = lp.z - 0.08, zb = lp.z + 0.15;
  const stations = 10, ring = 32;
  const pos = [], idx = [];
  const hx = lp.spacing * 1.5 + lp.lampRadius + 0.03;
  const hy = lp.lampRadius + 0.014;
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const z = zf + (zb - zf) * t;
    const k = 1 - 0.35 * Math.pow(t, 1.7);
    const cy = lp.y - 0.02 * t;
    for (let j = 0; j < ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const x = Math.sign(ca) * Math.pow(Math.abs(ca), 0.45) * hx * k;
      const y = cy + Math.sign(sa) * Math.pow(Math.abs(sa), 0.45) * hy * k;
      pos.push(x, y, z);
    }
  }
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * ring + j, b = i * ring + ((j + 1) % ring);
      const c = a + ring, d = b + ring;
      idx.push(a, b, c, b, d, c);
    }
  }
  // back cap
  const backStart = stations * ring;
  const centre = pos.length / 3;
  pos.push(0, lp.y - 0.02, zb + 0.004);
  for (let j = 0; j < ring; j++) idx.push(backStart + j, centre, backStart + ((j + 1) % ring));
  // rear detail: a bulb access cap behind each lamp and the loom leaving the pod
  const extras = [];
  for (const cx of [-0.175, -0.062, 0.062, 0.175]) {
    extras.push(new THREE.CylinderGeometry(0.04, 0.044, 0.022, 20).rotateX(Math.PI / 2).translate(cx, lp.y - 0.02, zb + 0.008));
  }
  const loom = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.2, lp.y - 0.02, zb),
      new THREE.Vector3(0.215, lp.y - 0.05, zb + 0.04),
      new THREE.Vector3(0.215, lp.y - 0.16, zb + 0.05),
    ]),
    12,
    0.008,
    8
  );
  extras.push(loom);
  const body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  body.setIndex(idx);
  body.computeVertexNormals();
  body.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));

  // recessed front panel the lamps sit in (behind the lamp buckets)
  const pz = lp.z - 0.048;
  const ppos = [0, lp.y, pz], pidx = [];
  for (let j = 0; j < ring; j++) {
    const a = (j / ring) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    ppos.push(Math.sign(ca) * Math.pow(Math.abs(ca), 0.45) * (hx - 0.006), lp.y + Math.sign(sa) * Math.pow(Math.abs(sa), 0.45) * (hy - 0.006), pz);
  }
  for (let j = 0; j < ring; j++) pidx.push(0, 1 + j, 1 + ((j + 1) % ring));
  const panel = new THREE.BufferGeometry();
  panel.setAttribute('position', new THREE.Float32BufferAttribute(ppos, 3));
  panel.setIndex(pidx);
  panel.computeVertexNormals();
  return { body: mergeGeometries([body, ...extras]), panel };
}

// ---------------------------------------------------------------------------
// glass
// ---------------------------------------------------------------------------
function buildGlass(ctx, group) {
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d1519,
    roughness: 0.11,
    metalness: 0,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
    specularIntensity: 0.75,
    envMapIntensity: 1.7,
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x0c0d0e,
    roughness: 0.62,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  ctx.mats.applyWetness(rubber, { amount: 0.6, darken: 0.8, gloss: 0.2, up: 0.3 });

  const sidePanes = [
    sidePane(-1, -0.915, -0.355, 0.29, 0.29),
    sidePane(-1, 0.39, 0.39, 1.675, 1.315),
    sidePane(1, -0.915, -0.355, 0.29, 0.29),
    sidePane(1, 0.39, 0.39, 1.675, 1.315),
  ];
  const sideOutL = new THREE.Vector3(-1, 0.1, 0).normalize();
  const sideOutR = new THREE.Vector3(1, 0.1, 0).normalize();

  const panes = [
    { name: 'windscreen', point: screenPanePoint, scr: screenScr, out: screenOut, nu: 28, nv: 12, wipe: true },
    { name: 'rearGlass', point: rearPoint, scr: rearScr, out: rearOut, nu: 20, nv: 10, wipe: false },
    ...sidePanes.map((p, i) => ({ name: `side${i}`, point: p.point, scr: p.scr, out: i < 2 ? sideOutL : sideOutR, nu: 12, nv: 8, wipe: false })),
  ];

  const seals = [];
  const glassGeos = [];
  const rainGeos = { wipe: [], rest: [] };
  for (const p of panes) {
    seals.push(buildSeal(p.point, p.nu, p.nv, p.out));
    const g = buildPane(p.point, p.scr, p.nu, p.nv, 0, p.out);
    glassGeos.push(g);
    const r = buildPane(p.point, p.scr, p.nu, p.nv, 0.0016, p.out);
    (p.wipe ? rainGeos.wipe : rainGeos.rest).push(r);
  }
  const sealMesh = new THREE.Mesh(mergeGeometries(seals), rubber);
  sealMesh.name = 'glassSeals';
  group.add(sealMesh);

  const glass = new THREE.Mesh(mergeGeometries(glassGeos), glassMat);
  glass.name = 'glass';
  glass.renderOrder = 5;
  group.add(glass);

  // --- rain layers (layer 1: never mirrored into the puddles) ---------------
  const mkUniforms = (wipe) => ({
    uTime: { value: 0 },
    uWipe: { value: new THREE.Vector4(WIPER.parkAngle, WIPER.sweep, WIPER.period, wipe ? 1 : 0) },
    uWipA: { value: new THREE.Vector4(WIP.pivots[0].x, WIP.pivots[0].y, WIP.r0, WIP.r1) },
    uWipB: { value: new THREE.Vector4(WIP.pivots[1].x, WIP.pivots[1].y, WIP.r0, WIP.r1) },
    uRain: { value: 1 },
    uSky: { value: 1 },
  });
  const rainU = { wipe: mkUniforms(true), rest: mkUniforms(false) };
  const rainWipe = new THREE.Mesh(mergeGeometries(rainGeos.wipe), makeRainMaterial(rainU.wipe));
  rainWipe.name = 'windscreenRain';
  const rainRest = new THREE.Mesh(mergeGeometries(rainGeos.rest), makeRainMaterial(rainU.rest));
  rainRest.name = 'glassRain';
  for (const m of [rainWipe, rainRest]) {
    m.layers.set(LAYER_NO_REFLECT);
    m.renderOrder = 6;
    group.add(m);
  }

  return { glassMat, rainU, glass, rainWipe, rainRest };
}

// ---------------------------------------------------------------------------
// wipers
// ---------------------------------------------------------------------------
function buildWipers(ctx, group) {
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.5, metalness: 0.1, flatShading: true });
  const armMat = new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.38, metalness: 0.75, flatShading: true });
  ctx.mats.applyWetness(rubber, { amount: 0.5, darken: 0.85, gloss: 0.22, up: 0.2 });
  ctx.mats.applyWetness(armMat, { amount: 0.5, darken: 0.85, gloss: 0.2, up: 0.2 });

  // blade: two stacked tubes (rubber + spine), re-seated on the glass each frame
  const N = WIP.stations;
  const corners = [
    [-0.005, 0.0008], [0.005, 0.0008], [0.005, 0.009], [-0.005, 0.009],
    [-0.0085, 0.009], [0.0085, 0.009], [0.0085, 0.0165], [-0.0085, 0.0165],
  ];
  const idx = [];
  for (let tube = 0; tube < 2; tube++) {
    for (let i = 0; i < N; i++) {
      const a = (i * 8) + tube * 4, b = ((i + 1) * 8) + tube * 4;
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) % 4;
        idx.push(a + k, b + k, a + k2, a + k2, b + k, b + k2);
      }
    }
  }
  const blades = [];
  const arms = [];
  const joints = [];
  const armGeo = new THREE.BoxGeometry(1, 0.007, 0.013).translate(0.5, 0, 0);
  const jointGeo = new THREE.BoxGeometry(0.04, 0.012, 0.02);
  const capGeo = [];
  for (const piv of WIP.pivots) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((N + 1) * 8 * 3), 3));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, rubber);
    mesh.frustumCulled = false;
    mesh.name = 'wiperBlade';
    group.add(mesh);
    blades.push({ mesh, piv });

    const arm = new THREE.Mesh(armGeo, armMat);
    arm.name = 'wiperArm';
    group.add(arm);
    arms.push(arm);

    const joint = new THREE.Mesh(jointGeo, armMat);
    joint.name = 'wiperJoint';
    group.add(joint);
    joints.push(joint);

    // pivot boss on the scuttle
    const cap = new THREE.CylinderGeometry(0.013, 0.017, 0.032, 14);
    const q = new THREE.Quaternion().setFromUnitVectors(AY, SCR.n);
    const p = scrPoint(piv.x, piv.y, new THREE.Vector3()).addScaledVector(SCR.n, 0.012);
    cap.applyQuaternion(q).translate(p.x, p.y, p.z);
    capGeo.push(cap);
  }
  const caps = new THREE.Mesh(mergeGeometries(capGeo), armMat);
  caps.name = 'wiperPivots';
  group.add(caps);

  return { blades, arms, joints, corners };
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _m = new THREE.Matrix4();

function seatWipers(wipers, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const px = -s, pw = c;
  const perp = _c.set(px, pw * SCR.dir.y, pw * SCR.dir.z);
  for (let bi = 0; bi < wipers.blades.length; bi++) {
    const { mesh, piv } = wipers.blades[bi];
    const pos = mesh.geometry.attributes.position.array;
    let o = 0;
    for (let i = 0; i <= WIP.stations; i++) {
      const r = WIP.r0 + ((WIP.r1 - WIP.r0) * i) / WIP.stations;
      scrPoint(piv.x + c * r, piv.y + s * r, _a);
      for (const [du, dn] of wipers.corners) {
        pos[o++] = _a.x + perp.x * du + SCR.n.x * dn;
        pos[o++] = _a.y + perp.y * du + SCR.n.y * dn;
        pos[o++] = _a.z + perp.z * du + SCR.n.z * dn;
      }
    }
    mesh.geometry.attributes.position.needsUpdate = true;

    // arm from the pivot boss to the middle of the blade
    const p0 = scrPoint(piv.x, piv.y, _a).addScaledVector(SCR.n, 0.03);
    const p1 = scrPoint(piv.x + c * WIP.rMid, piv.y + s * WIP.rMid, _b).addScaledVector(SCR.n, 0.023);
    const dir = p1.clone().sub(p0);
    const len = dir.length();
    dir.normalize();
    const up = SCR.n.clone().addScaledVector(dir, -SCR.n.dot(dir)).normalize();
    const side = new THREE.Vector3().crossVectors(dir, up);
    _m.makeBasis(dir, up, side);
    const arm = wipers.arms[bi];
    arm.position.copy(p0);
    arm.quaternion.setFromRotationMatrix(_m);
    arm.scale.set(len, 1, 1);
    const joint = wipers.joints[bi];
    joint.position.copy(p1);
    joint.quaternion.copy(arm.quaternion);
  }
}

// ---------------------------------------------------------------------------
export function build(ctx) {
  const group = new THREE.Group();
  group.name = 'lights';
  const tex = makeTextures();

  const lamps = buildLamps(ctx, tex, group);
  const glass = buildGlass(ctx, group);
  const wipers = buildWipers(ctx, group);

  // --- real lights ----------------------------------------------------------
  const hl = CAR.headlamp, lp = CAR.lightPod;
  const spots = [];
  for (const sx of [-1, 1]) {
    const s = new THREE.SpotLight(0xe6ecff, 0, 95, 0.5, 0.62, 1.35);
    s.position.set(sx * hl.x, hl.y, hl.z - 0.09);
    s.target.position.set(sx * 1.25, hl.y - 1.5, hl.z - 30);
    group.add(s, s.target);
    spots.push(s);
  }
  const podSpot = new THREE.SpotLight(0xd6e4ff, 0, 130, 0.42, 0.5, 1.2);
  podSpot.position.set(lp.x, lp.y, lp.z - 0.17);
  podSpot.target.position.set(lp.x, lp.y - 1.15, lp.z - 42);
  group.add(podSpot, podSpot.target);
  for (const s of [spots[0], podSpot]) {
    s.shadow.mapSize.set(1024, 1024);
    s.shadow.camera.near = 0.4;
    s.shadow.camera.far = 70;
    s.shadow.bias = -0.0006;
    s.shadow.normalBias = 0.02;
    s.castShadow = false;
  }

  // --- beams through the rain ------------------------------------------------
  // Two soft additive cones, one per lamp group. The rim term (normal against
  // view) fades the silhouette so the cone reads as lit air rather than a solid,
  // and the length term fades it out with distance from the lamp.
  const beamMat = (color) =>
    new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uGain: { value: 0 } },
      vertexShader: /* glsl */ `
        varying float vT;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          vT = uv.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalMatrix * normal;
          vView = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uGain;
        varying float vT;
        varying vec3 vN;
        varying vec3 vView;
        void main() {
          float rim = pow(abs(dot(normalize(vN), normalize(vView))), 1.7);
          float along = pow(vT, 1.9);
          // do not flood the frame when the camera sits inside the cone
          float nearFade = smoothstep(1.5, 7.0, length(vView));
          float a = min(rim * along * nearFade * uGain, 0.1);
          gl_FragColor = vec4(uColor * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
  const beamGeo = (radius, length) => {
    const g = new THREE.ConeGeometry(radius, length, 28, 1, true);
    g.translate(0, -length / 2, 0); // apex at the lamp
    g.rotateX(Math.PI / 2); // opening along -Z, the car's forward
    return g;
  };
  const beams = [];
  const addBeam = (x, y, z, radius, length, tilt, color) => {
    const m = new THREE.Mesh(beamGeo(radius, length), beamMat(color));
    m.position.set(x, y, z);
    m.rotation.x = -tilt;
    m.layers.set(LAYER_NO_REFLECT);
    m.renderOrder = 14;
    m.name = 'beam';
    group.add(m);
    beams.push(m);
    return m;
  };
  addBeam(0, hl.y, hl.z - 0.12, 2.5, 20, 0.045, 0xdfe8ff);
  addBeam(lp.x, lp.y, lp.z - 0.2, 2.1, 26, 0.03, 0xd6e4ff);

  ctx.car.root.add(group);
  ctx.car.lights = group;
  ctx.lights = { group, headSpots: spots, podSpot };

  S = { group, lamps, glass, wipers, spots, podSpot, beams, night: ctx.settings.time === 'night' };
  const onTime = (t) => {
    S.night = t === 'night';
    // only two shadow casters, and only at night
    spots[0].castShadow = S.night;
    podSpot.castShadow = S.night;
    glass.rainU.wipe.uSky.value = S.night ? 0.12 : 1;
    glass.rainU.rest.uSky.value = S.night ? 0.12 : 1;
  };
  ctx.events.on('time', onTime);
  ctx.events.on('lightPod', () => {});
  onTime(ctx.settings.time);
  update(0, ctx);
}

export function update(dt, ctx) {
  if (!S) return;
  const car = ctx.car;
  const night = S.night;
  const on = car.lightsOn === false ? 0 : 1;
  const pod = on && car.lightPod !== false && ctx.settings.lightPod ? 1 : 0;
  const braking = car.braking ? 1 : 0;

  // --- beams ---------------------------------------------------------------
  // dusk: the lamps read as lit through their lenses, so the beam itself can be
  // modest; at 85 cd the near verge blew out to white beside the start line
  const headI = on * (night ? 130 : 45);
  for (const s of S.spots) s.intensity = headI;
  S.podSpot.intensity = pod * (night ? 180 : 70);
  // the beams only show where the air is dark enough to see them
  if (S.beams) {
    S.beams[0].material.uniforms.uGain.value = on * (night ? 0.07 : 0.01);
    S.beams[1].material.uniforms.uGain.value = pod * (night ? 0.09 : 0.012);
    S.beams[0].visible = S.beams[1].visible = on > 0.01 || pod > 0.01;
  }

  // --- lamp glow: the reflector and the bulb carry it, the lens only hazes ---
  const glow = (mats, k) => {
    // dusk: the lamps must still read as lit, with a small halo; night: they are
    // the key light
    mats.reflector.emissiveIntensity = k * (night ? 1.25 : 0.95);
    mats.bulb.emissiveIntensity = k * (night ? 6.5 : 2.6);
    mats.lens.emissiveIntensity = k * (night ? 0.28 : 0.42);
  };
  glow(S.lamps.headMats, on);
  glow(S.lamps.podMats, pod);

  const tailK = on * (night ? 1.15 : 0.5);
  S.lamps.tailMat.emissiveIntensity = tailK;
  S.lamps.trayMat.emissiveIntensity = tailK * 0.35;
  S.lamps.brakeMat.emissiveIntensity = braking ? (night ? 4.2 : 2.4) : tailK;
  S.lamps.amberMat.emissiveIntensity = 0;

  // --- wipers and rain: pure functions of the game clock --------------------
  const t = ctx.clock.t;
  const ph = (((t % WIPER.period) + WIPER.period) % WIPER.period) / WIPER.period;
  const angle = WIPER.parkAngle + (0.5 - 0.5 * Math.cos(ph * Math.PI * 2)) * WIPER.sweep;
  seatWipers(S.wipers, angle);
  S.glass.rainU.wipe.uTime.value = t;
  S.glass.rainU.rest.uTime.value = t;
}
