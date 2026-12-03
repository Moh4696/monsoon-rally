// Stage props: the start control (timing board, start clock, five-lamp countdown
// gantry), flying finish and stop boards, km boards, chevron boards, marker posts,
// tape on stakes, dry-stone walls with moss, the lit estate shed and the two gates.
//
// Everything is placed from ctx.stage.features and ctx.stage.sample(), so the same
// code builds the real stage and the lookdev mini stage. Static geometry is merged
// per material; posts, boards, tape and walls are also split into 100 m chunks along
// the stage so they frustum-cull. Every texture is painted here from code.

import * as THREE from 'three';
import { makeRng } from '../lib/rng.js';
import { makeCanvas, canvasTexture, pixelTexture, blobTexture } from '../lib/canvasTex.js';
import { patchMaterial } from '../lib/materials.js';
import { tileFbm2, smoothstep } from '../lib/noise.js';

const CHUNK = 100; // metres of stage per culling chunk
const FONT = '"Arial Black", "Helvetica Neue", Helvetica, Arial, sans-serif';
// approach corridors that must stay clear of other colliders (the impact tests)
const EXCL_WALL = [250, 320]; // 30 m before the impact wall, plus the wall itself

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _l = new THREE.Matrix4();
const _n3 = new THREE.Matrix3();
const ONE = new THREE.Vector3(1, 1, 1);
const P = {};
// what update() needs from build()
const state = { hudLamps: null, lenses: [], secHand: null, glow: null, setTime: null };

// ---------------------------------------------------------------------------
// geometry accumulation
// ---------------------------------------------------------------------------

class Batch {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.i = [];
    this.count = 0;
  }

  vert(x, y, z, nx, ny, nz, u, v) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.uv.push(u, v);
    return this.count++;
  }

  /** Add a BufferGeometry (position / normal / uv) transformed by `m`. */
  geo(g, m, flip = false) {
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv, ix = g.index;
    _n3.getNormalMatrix(m);
    const base = this.count;
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k).applyMatrix4(m);
      _v2.fromBufferAttribute(nor, k).applyMatrix3(_n3).normalize();
      if (flip) _v2.negate();
      this.vert(_v.x, _v.y, _v.z, _v2.x, _v2.y, _v2.z, uv ? uv.getX(k) : 0, uv ? uv.getY(k) : 0);
    }
    const n = ix ? ix.count : pos.count;
    for (let k = 0; k < n; k += 3) {
      const a = base + (ix ? ix.getX(k) : k);
      const b = base + (ix ? ix.getX(k + 1) : k + 1);
      const c = base + (ix ? ix.getX(k + 2) : k + 2);
      if (flip) this.i.push(a, c, b);
      else this.i.push(a, b, c);
    }
    return this;
  }

  /**
   * Quad a-b-c-d (any winding) with the UV rect (u0,v0)-(u1,v1); the winding is
   * flipped so the face points along `hint`.
   */
  quad(a, b, c, d, hint, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const C = [a, b, c, d];
    const UV = [u0, u1, u1, u0];
    const VV = [v0, v0, v1, v1];
    if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) {
      // reverse the winding; every corner keeps its own uv
      C.reverse();
      UV.reverse();
      VV.reverse();
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const i0 = this.vert(C[0][0], C[0][1], C[0][2], nx, ny, nz, UV[0], VV[0]);
    const i1 = this.vert(C[1][0], C[1][1], C[1][2], nx, ny, nz, UV[1], VV[1]);
    const i2 = this.vert(C[2][0], C[2][1], C[2][2], nx, ny, nz, UV[2], VV[2]);
    const i3 = this.vert(C[3][0], C[3][1], C[3][2], nx, ny, nz, UV[3], VV[3]);
    this.i.push(i0, i1, i2, i0, i2, i3);
    return this;
  }

  get triangles() {
    return this.i.length / 3;
  }

  mesh(material, name) {
    if (!this.count) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const m = new THREE.Mesh(g, material);
    m.name = name;
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    return m;
  }
}

// unit cube faces: normal, 4 corners (counter-clockwise seen from outside), uv axes
const BOX_FACES = [
  { n: [1, 0, 0], c: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]], u: 2, v: 1 },
  { n: [-1, 0, 0], c: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]], u: 2, v: 1 },
  { n: [0, 1, 0], c: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], u: 0, v: 2 },
  { n: [0, -1, 0], c: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], u: 0, v: 2 },
  { n: [0, 0, 1], c: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], u: 0, v: 1 },
  { n: [0, 0, -1], c: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], u: 0, v: 1 },
];

/**
 * Box of size (sx, sy, sz) centred on the origin of `m`.
 * uvm > 0: UVs in metres (one texture repeat every `uvm` metres);
 * rect:    every face maps onto this atlas rect; otherwise 0..1 per face.
 */
function addBox(b, m, sx, sy, sz, uvm = 0, rect = null) {
  const h = [sx / 2, sy / 2, sz / 2];
  const loc = [0, 0, 0];
  _n3.getNormalMatrix(m);
  for (const f of BOX_FACES) {
    const base = b.count;
    for (let k = 0; k < 4; k++) {
      const c = f.c[k];
      loc[0] = c[0] * h[0];
      loc[1] = c[1] * h[1];
      loc[2] = c[2] * h[2];
      _v.set(loc[0], loc[1], loc[2]).applyMatrix4(m);
      _v2.set(f.n[0], f.n[1], f.n[2]).applyMatrix3(_n3).normalize();
      let u, v;
      if (rect) {
        u = rect[0] + (rect[2] - rect[0]) * (k === 1 || k === 2 ? 1 : 0);
        v = rect[1] + (rect[3] - rect[1]) * (k >= 2 ? 1 : 0);
      } else if (uvm > 0) {
        u = loc[f.u] / uvm + 0.37;
        v = loc[f.v] / uvm + 0.61;
      } else {
        u = (loc[f.u] + h[f.u]) / (2 * h[f.u]);
        v = (loc[f.v] + h[f.v]) / (2 * h[f.v]);
      }
      b.vert(_v.x, _v.y, _v.z, _v2.x, _v2.y, _v2.z, u, v);
    }
    b.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

/** Quad whose corners and facing are given in the local space of matrix `m`. */
function fquad(b, m, a, c, d, e, hint, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
  const t = (p) => {
    _v.set(p[0], p[1], p[2]).applyMatrix4(m);
    return [_v.x, _v.y, _v.z];
  };
  const h = new THREE.Vector3(hint[0], hint[1], hint[2]).transformDirection(m);
  b.quad(t(a), t(c), t(d), t(e), [h.x, h.y, h.z], u0, v0, u1, v1);
}

/** Local transform inside a frame: translate then rotate (YXZ order). */
function local(f, x, y, z, ry = 0, rx = 0, rz = 0) {
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _l.compose(_p.set(x, y, z), _q, ONE);
  return f.m.clone().multiply(_l);
}

// ---------------------------------------------------------------------------
// textures
// ---------------------------------------------------------------------------

function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r);
  g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
}

function fitText(g, str, x, y, size, color, maxW = 0, weight = 900) {
  let s = size;
  g.font = `${weight} ${s}px ${FONT}`;
  const w = g.measureText(str).width;
  if (maxW && w > maxW) {
    s = Math.floor((s * maxW) / w);
    g.font = `${weight} ${s}px ${FONT}`;
  }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(str, x, y + s * 0.04);
  return s;
}

function checker(g, x, y, w, h, n, c1 = '#f2f0ea', c2 = '#141414') {
  const cw = w / n, ch = h / 2;
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < n; c++) {
      g.fillStyle = (r + c) % 2 ? c1 : c2;
      g.fillRect(x + c * cw, y + r * ch, cw + 0.6, ch + 0.6);
    }
  }
}

/** Rain streaks, grime and chipped paint over a painted board. */
function weather(g, w, h, rng, amt = 1) {
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, `rgba(22,18,14,${0.26 * amt})`);
  grd.addColorStop(0.22, 'rgba(22,18,14,0)');
  grd.addColorStop(0.78, 'rgba(22,18,14,0)');
  grd.addColorStop(1, `rgba(18,14,10,${0.42 * amt})`);
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < w / 12; i++) {
    const x = rng.next() * w, y0 = rng.next() * h * 0.25, len = h * (0.25 + rng.next() * 0.75);
    const a = (0.05 + rng.next() * 0.11) * amt;
    const lg = g.createLinearGradient(0, y0, 0, y0 + len);
    lg.addColorStop(0, `rgba(26,21,16,${a})`);
    lg.addColorStop(1, 'rgba(26,21,16,0)');
    g.fillStyle = lg;
    g.fillRect(x, y0, 2 + rng.next() * 5, len);
  }
  const chips = Math.round((w * h) / 8000);
  for (let i = 0; i < chips; i++) {
    const x = rng.next() * w, y = rng.next() * h, r = 1 + rng.next() * 3.5;
    g.fillStyle = `rgba(${90 + rng.next() * 40},${78 + rng.next() * 30},${66 + rng.next() * 20},${0.5 * amt})`;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.5 + rng.next()), rng.next() * 3, 0, 6.2832);
    g.fill();
  }
}

/** One atlas for every painted face: boards, signs, the clock and the posts. */
function makeAtlas(rng, kmLabels) {
  const AW = 2048, AH = 2048, PAD = 10;
  const canvas = makeCanvas(AW, AH);
  const g = canvas.getContext('2d');
  g.fillStyle = '#23292b';
  g.fillRect(0, 0, AW, AH);
  const items = [];
  const add = (name, w, h, draw) => items.push({ name, w, h, draw });

  add('timing', 1408, 416, (c, w, h, r) => {
    c.fillStyle = '#123a31';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#d99a1c';
    c.fillRect(0, 0, 430, h);
    fitText(c, 'SS4', 215, 168, 250, '#12100e', 380);
    c.fillStyle = '#123a31';
    c.fillRect(0, 316, 430, 100);
    fitText(c, 'MISTVALE', 215, 364, 62, '#f1efe6', 380);
    fitText(c, 'ESTATE RALLY', 919, 58, 54, '#f1efe6', 860, 700);
    fitText(c, 'START', 919, 228, 250, '#f6f4ec', 880);
    checker(c, 430, 372, w - 430, 44, 22);
    c.strokeStyle = '#f1efe6';
    c.lineWidth = 10;
    c.strokeRect(14, 14, w - 28, h - 28);
    weather(c, w, h, r);
  });
  add('finish', 768, 352, (c, w, h, r) => {
    c.fillStyle = '#a81d17';
    c.fillRect(0, 0, w, h);
    checker(c, 0, h - 64, w, 64, 16);
    fitText(c, 'FINISH', w / 2, 128, 190, '#f6f4ec', w - 60);
    fitText(c, 'FLYING FINISH  ·  SS4', w / 2, 246, 42, '#f6f4ec', w - 90, 700);
    c.strokeStyle = '#f6f4ec';
    c.lineWidth = 8;
    c.strokeRect(10, 10, w - 20, h - 20);
    weather(c, w, h, r);
  });
  add('stop', 640, 400, (c, w, h, r) => {
    c.fillStyle = '#a31813';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#f6f4ec';
    c.lineWidth = 14;
    rrect(c, 18, 18, w - 36, h - 36, 26);
    c.stroke();
    fitText(c, 'STOP', w / 2, 162, 210, '#f6f4ec', w - 96);
    fitText(c, 'MISTVALE CONTROL', w / 2, 312, 44, '#f6f4ec', w - 96, 700);
    weather(c, w, h, r);
  });
  add('chevron', 448, 192, (c, w, h, r) => {
    c.fillStyle = '#b01d16';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#f4f2ea';
    for (let i = 0; i < 3; i++) {
      const x = 30 + i * 138;
      c.beginPath();
      c.moveTo(x, 18);
      c.lineTo(x + 52, 18);
      c.lineTo(x + 118, h / 2);
      c.lineTo(x + 52, h - 18);
      c.lineTo(x, h - 18);
      c.lineTo(x + 66, h / 2);
      c.closePath();
      c.fill();
    }
    c.strokeStyle = '#f4f2ea';
    c.lineWidth = 6;
    c.strokeRect(6, 6, w - 12, h - 12);
    weather(c, w, h, r, 0.8);
  });
  for (const label of kmLabels) {
    add('km' + label, 320, 224, (c, w, h, r) => {
      c.fillStyle = '#ebe9e0';
      c.fillRect(0, 0, w, h);
      c.strokeStyle = '#151515';
      c.lineWidth = 10;
      c.strokeRect(9, 9, w - 18, h - 18);
      fitText(c, label, w / 2, 90, 128, '#141414', w - 54);
      fitText(c, 'KM', w / 2, 178, 54, '#141414', w - 54, 700);
      weather(c, w, h, r, 0.9);
    });
  }
  add('clock', 320, 320, (c, w, h, r) => {
    const m = w / 2;
    c.fillStyle = '#1b1d1e';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#efece2';
    c.beginPath();
    c.arc(m, m, m - 8, 0, 6.2832);
    c.fill();
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * 6.2832, r0 = i % 5 === 0 ? m - 38 : m - 28;
      c.strokeStyle = '#17191a';
      c.lineWidth = i % 5 === 0 ? 6 : 2;
      c.beginPath();
      c.moveTo(m + Math.sin(a) * r0, m - Math.cos(a) * r0);
      c.lineTo(m + Math.sin(a) * (m - 14), m - Math.cos(a) * (m - 14));
      c.stroke();
    }
    for (let i = 1; i <= 12; i++) {
      const a = (i / 12) * 6.2832;
      fitText(c, String(i), m + Math.sin(a) * (m - 74), m - Math.cos(a) * (m - 74), 40, '#17191a', 0, 700);
    }
    fitText(c, 'MISTVALE', m, m + 56, 22, '#17191a', 0, 700);
    weather(c, w, h, r, 0.45);
  });
  add('gate', 512, 256, (c, w, h, r) => {
    c.fillStyle = '#e9e7de';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#a31813';
    c.lineWidth = 14;
    c.strokeRect(10, 10, w - 20, h - 20);
    fitText(c, 'ROAD CLOSED', w / 2, 96, 82, '#a31813', w - 64);
    fitText(c, 'ESTATE STAFF ONLY', w / 2, 184, 42, '#161616', w - 64, 700);
    weather(c, w, h, r);
  });
  add('shed', 640, 160, (c, w, h, r) => {
    c.fillStyle = '#e8e5d8';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = '#173d33';
    c.lineWidth = 8;
    c.strokeRect(8, 8, w - 16, h - 16);
    fitText(c, 'MISTVALE ESTATE', w / 2, 58, 68, '#173d33', w - 54);
    fitText(c, 'TEA STORES No. 2', w / 2, 122, 40, '#173d33', w - 54, 700);
    weather(c, w, h, r);
  });
  add('post', 96, 512, (c, w, h, r) => {
    c.fillStyle = '#e6e3d8';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#b3221a';
    c.fillRect(0, 34, w, 96);
    c.fillStyle = '#1c1c1c';
    c.fillRect(0, 140, w, 16);
    const lg = c.createLinearGradient(0, h * 0.4, 0, h);
    lg.addColorStop(0, 'rgba(60,40,26,0)');
    lg.addColorStop(1, 'rgba(60,40,26,0.8)');
    c.fillStyle = lg;
    c.fillRect(0, h * 0.4, w, h * 0.6);
    weather(c, w, h, r, 0.7);
  });
  add('back', 128, 128, (c, w, h, r) => {
    c.fillStyle = '#2c3a36';
    c.fillRect(0, 0, w, h);
    weather(c, w, h, r, 0.8);
  });
  add('white', 64, 64, (c, w, h, r) => {
    c.fillStyle = '#e4e1d6';
    c.fillRect(0, 0, w, h);
    weather(c, w, h, r, 0.6);
  });

  // shelf packing
  let cx = PAD, cy = PAD, rowH = 0;
  for (const it of items) {
    if (cx + it.w + PAD > AW) {
      cx = PAD;
      cy += rowH + PAD;
      rowH = 0;
    }
    it.x = cx;
    it.y = cy;
    cx += it.w + PAD;
    rowH = Math.max(rowH, it.h);
  }
  const rects = {};
  for (const it of items) {
    g.save();
    g.translate(it.x, it.y);
    g.beginPath();
    g.rect(0, 0, it.w, it.h);
    g.clip();
    it.draw(g, it.w, it.h, rng.fork(it.w + it.h * 7));
    g.restore();
    rects[it.name] = [it.x / AW, 1 - (it.y + it.h) / AH, (it.x + it.w) / AW, 1 - it.y / AH];
  }
  return { tex: canvasTexture(canvas, { aniso: 8, wrap: THREE.ClampToEdgeWrapping }), rects };
}

/** Tangent-space normal map from the red channel of a height canvas. */
function normalFromCanvas(c, strength = 4) {
  const w = c.width, h = c.height;
  const src = c.getContext('2d').getImageData(0, 0, w, h).data;
  const H0 = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) H0[i] = src[i * 4] / 255;
  const H = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) a += H0[((y + dy + h) % h) * w + ((x + dx + w) % w)];
      }
      H[y * w + x] = a / 9;
    }
  }
  const out = makeCanvas(w, h);
  const g = out.getContext('2d');
  const img = g.createImageData(w, h), d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w, xp = (x + 1) % w, ym = (y - 1 + h) % h, yp = (y + 1) % h;
      const dx = (H[y * w + xp] - H[y * w + xm]) * strength;
      const dy = (H[yp * w + x] - H[ym * w + x]) * strength;
      const il = 1 / Math.hypot(dx, dy, 1);
      const o = (y * w + x) * 4;
      d[o] = (-dx * il * 0.5 + 0.5) * 255;
      d[o + 1] = (dy * il * 0.5 + 0.5) * 255;
      d[o + 2] = (il * 0.5 + 0.5) * 255;
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return canvasTexture(out, { srgb: false, aniso: 8 });
}

/** Dry-stone walling: irregular courses, dark gaps, lichen. */
function makeDryStone(rng) {
  const W = 512, H = 512;
  const col = makeCanvas(W, H), hgt = makeCanvas(W, H);
  const g = col.getContext('2d'), gh = hgt.getContext('2d');
  g.fillStyle = '#241f1a';
  g.fillRect(0, 0, W, H);
  gh.fillStyle = '#000';
  gh.fillRect(0, 0, W, H);
  // irregular courses: a real wall is not seven equal rows of equal blocks
  const heights = [0.9, 1.2, 0.75, 1.05, 1.3, 0.85, 1.1, 0.8, 1.25, 0.9, 1.0];
  const total = heights.reduce((a, b) => a + b, 0);
  let y0 = 0;
  for (let r = 0; r < heights.length; r++) {
    const rh = (heights[r] / total) * H;
    let x = -rng.range(0, 70);
    while (x < W) {
      const big = rng.chance(0.22);
      const w = big ? rng.range(120, 190) : rng.range(42, 118), hh = rh - rng.range(4, 10);
      const yy = y0 + rng.range(1, 6);
      const tone = rng.range(0.2, 0.56), warm = rng.range(-0.05, 0.08);
      const cr = Math.round(255 * (tone + warm)), cg = Math.round(255 * tone), cb = Math.round(255 * (tone - warm * 1.3));
      const hv = Math.round(255 * (0.45 + rng.next() * 0.5));
      const rad = rng.range(6, 16);
      for (const ox of [0, W, -W]) {
        rrect(g, x + ox + rng.range(1, 4), yy, w - rng.range(4, 9), hh, rad);
        g.fillStyle = `rgb(${cr},${cg},${cb})`;
        g.fill();
        rrect(gh, x + ox + 3, yy + 1, w - 6, hh - 2, rad);
        gh.fillStyle = `rgb(${hv},${hv},${hv})`;
        gh.fill();
      }
      x += w;
    }
    y0 += rh;
  }
  for (let i = 0; i < 3200; i++) {
    const x = rng.next() * W, y = rng.next() * H;
    g.fillStyle = `rgba(${rng.chance(0.5) ? '255,248,235' : '12,10,8'},${0.04 + rng.next() * 0.07})`;
    g.fillRect(x, y, 2 + rng.next() * 10, 1 + rng.next() * 3);
  }
  for (let i = 0; i < 90; i++) {
    const x = rng.next() * W, y = rng.next() * H, r = 6 + rng.next() * 26;
    g.fillStyle = `rgba(${60 + rng.next() * 40},${80 + rng.next() * 40},${30 + rng.next() * 20},${0.16 + rng.next() * 0.3})`;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.5 + rng.next() * 0.6), rng.next() * 3, 0, 6.2832);
    g.fill();
  }
  // rain streaks running down the face
  for (let i = 0; i < 70; i++) {
    const x = rng.next() * W, y = rng.next() * H, len = 40 + rng.next() * 150;
    const grad = g.createLinearGradient(0, y, 0, y + len);
    grad.addColorStop(0, 'rgba(10,9,8,0)');
    grad.addColorStop(0.3, `rgba(10,9,8,${0.1 + rng.next() * 0.14})`);
    grad.addColorStop(1, 'rgba(10,9,8,0)');
    g.fillStyle = grad;
    g.fillRect(x, y, 2 + rng.next() * 5, len);
  }
  return { map: canvasTexture(col, { aniso: 8 }), normal: normalFromCanvas(hgt, 4.5) };
}

/** Dressed stone for the shed and the gate pillars: coursed blocks, dark joints. */
function makeDressed(rng) {
  const W = 512, H = 512;
  const col = makeCanvas(W, H), hgt = makeCanvas(W, H);
  const g = col.getContext('2d'), gh = hgt.getContext('2d');
  g.fillStyle = '#35322d';
  g.fillRect(0, 0, W, H);
  gh.fillStyle = '#282828';
  gh.fillRect(0, 0, W, H);
  const rows = 4, rh = H / rows, bw = W / 3;
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? bw / 2 : 0;
    for (let i = -1; i < 4; i++) {
      const x = i * bw + off, y = r * rh;
      const t = rng.range(0.46, 0.64), warm = rng.range(-0.02, 0.045);
      const cr = Math.round(255 * (t + warm)), cg = Math.round(255 * t), cb = Math.round(255 * (t - warm * 1.5));
      const hv = 150 + Math.round(rng.next() * 80);
      for (const ox of [0, W, -W]) {
        g.fillStyle = `rgb(${cr},${cg},${cb})`;
        g.fillRect(x + ox + 4, y + 4, bw - 8, rh - 8);
        gh.fillStyle = `rgb(${hv},${hv},${hv})`;
        gh.fillRect(x + ox + 5, y + 5, bw - 10, rh - 10);
      }
    }
  }
  for (let i = 0; i < 2800; i++) {
    const x = rng.next() * W, y = rng.next() * H;
    g.fillStyle = `rgba(${rng.chance(0.5) ? '255,250,240' : '18,16,12'},${0.03 + rng.next() * 0.05})`;
    g.fillRect(x, y, 2 + rng.next() * 16, 1 + rng.next() * 3);
  }
  for (let i = 0; i < 26; i++) {
    const x = rng.next() * W, y = rng.next() * H, r = 8 + rng.next() * 26;
    g.fillStyle = `rgba(${50 + rng.next() * 30},${70 + rng.next() * 30},${28 + rng.next() * 16},${0.14 + rng.next() * 0.2})`;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.5 + rng.next() * 0.7), rng.next() * 3, 0, 6.2832);
    g.fill();
  }
  return { map: canvasTexture(col, { aniso: 8 }), normal: normalFromCanvas(hgt, 4) };
}

/** Weathered timber: silver-grey grain, cracks. */
function makeTimber() {
  const W = 256, H = 256;
  const col = makeCanvas(W, H), hgt = makeCanvas(W, H);
  const g = col.getContext('2d'), gh = hgt.getContext('2d');
  const img = g.createImageData(W, H), ih = gh.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / W, v = y / H;
      const grain = tileFbm2(u * 48, 0.5, 48, 4) * 0.5 + 0.5;
      const fine = tileFbm2(u * 96 + 7.3, 0.25, 96, 3) * 0.5 + 0.5;
      const blot = tileFbm2(u * 5, v * 5, 5, 4) * 0.5 + 0.5;
      const crack = smoothstep(0.76, 0.9, tileFbm2(u * 24 + 3.1, v * 2, 24, 3) * 0.5 + 0.5);
      const k = (0.5 + grain * 0.32 + fine * 0.14) * (0.72 + blot * 0.5) * (1 - crack * 0.6);
      const o = (y * W + x) * 4;
      img.data[o] = Math.min(255, 255 * 0.44 * k);
      img.data[o + 1] = Math.min(255, 255 * 0.38 * k);
      img.data[o + 2] = Math.min(255, 255 * 0.32 * k);
      img.data[o + 3] = 255;
      const hv = 255 * (0.4 + grain * 0.35 + fine * 0.2) * (1 - crack * 0.7);
      ih.data[o] = ih.data[o + 1] = ih.data[o + 2] = hv;
      ih.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  gh.putImageData(ih, 0, 0);
  return { map: canvasTexture(col, { aniso: 8 }), normal: normalFromCanvas(hgt, 3.5) };
}

/** Galvanised sheet: zinc spangle with rust streaks. */
function makeTin() {
  return pixelTexture(
    256,
    256,
    (u, v) => {
      const n = tileFbm2(u * 16, v * 16, 16, 4) * 0.5 + 0.5;
      const sp = Math.floor(n * 7) / 7;
      const streak = smoothstep(0.6, 0.9, tileFbm2(u * 30 + 2.2, v * 2, 30, 3) * 0.5 + 0.5);
      const base = 0.36 + sp * 0.15;
      return [base * (1 - streak * 0.2) + streak * 0.12, base * (1 - streak * 0.45) + streak * 0.03, base * 1.03 * (1 - streak * 0.62)];
    },
    { aniso: 8 }
  );
}

/** Red and white barrier tape. */
function makeTape() {
  return pixelTexture(
    128,
    32,
    (u, v) => {
      const red = (u * 4 + v) % 1 < 0.5;
      const n = 0.88 + 0.12 * (tileFbm2(u * 8, v * 2, 8, 2) * 0.5 + 0.5);
      return red ? [0.78 * n, 0.09 * n, 0.07 * n] : [0.93 * n, 0.91 * n, 0.86 * n];
    },
    { aniso: 4 }
  );
}

function makeTextures(kmLabels) {
  const rng = makeRng(8842);
  return {
    atlas: makeAtlas(rng, kmLabels),
    dry: makeDryStone(rng.fork(11)),
    dressed: makeDressed(rng.fork(12)),
    timber: makeTimber(),
    tin: makeTin(),
    tape: makeTape(),
  };
}

// ---------------------------------------------------------------------------
// materials
// ---------------------------------------------------------------------------

/** Moss and algae: up-facing parts and the foot of a wall, driven by world noise. */
function mossPatch(material, ctx, key, gain) {
  patchMaterial(material, key, (shader) => {
    shader.uniforms.uMossNoise = { value: ctx.mats.tex.noise };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uMossNoise;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  vec3 mN = normalize(vWetWorldNormal);
  float m1 = texture2D(uMossNoise, vWetWorldPos.xz * 0.19 + vWetWorldPos.y * 0.11).r;
  float m2 = texture2D(uMossNoise, vWetWorldPos.xy * 0.83 + vWetWorldPos.z * 0.71).r;
  float mUp = smoothstep(0.15, 0.8, mN.y);
  float mBase = 1.0 - smoothstep(0.02, 0.3, vMapUv.y);
  float mK = smoothstep(0.5, 0.72, m1 * 0.6 + m2 * 0.4 + mUp * 0.17 + mBase * 0.22 + ${gain.toFixed(3)});
  vec3 mCol = mix(vec3(0.045, 0.08, 0.03), vec3(0.115, 0.16, 0.055), m2);
  diffuseColor.rgb = mix(diffuseColor.rgb, mCol, mK * 0.88);
}`
      );
  });
}

function makeMaterials(ctx, T) {
  const wet = (m, o) => ctx.mats.applyWetness(m, o);
  const A = T.atlas;

  const painted = new THREE.MeshStandardMaterial({ map: A.tex, roughness: 0.56, metalness: 0 });
  wet(painted, { amount: 0.75, darken: 0.62, gloss: 0.12 });

  const stone = new THREE.MeshStandardMaterial({
    map: T.dry.map,
    normalMap: T.dry.normal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.92,
    metalness: 0,
  });
  wet(stone, { amount: 0.55, darken: 0.72, gloss: 0.24 });
  mossPatch(stone, ctx, 'props-moss-dry', 0);

  const dressed = new THREE.MeshStandardMaterial({
    map: T.dressed.map,
    normalMap: T.dressed.normal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.88,
    metalness: 0,
  });
  wet(dressed, { amount: 0.65, darken: 0.6, gloss: 0.2 });
  mossPatch(dressed, ctx, 'props-moss-dressed', -0.1);

  const timber = new THREE.MeshStandardMaterial({
    map: T.timber.map,
    normalMap: T.timber.normal,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 0.87,
    metalness: 0,
  });
  wet(timber, { amount: 0.7, darken: 0.58, gloss: 0.18 });

  const tin = new THREE.MeshStandardMaterial({ map: T.tin, roughness: 0.56, metalness: 0.6 });
  wet(tin, { amount: 0.7, darken: 0.74, gloss: 0.2 });

  const steel = new THREE.MeshStandardMaterial({ color: 0x1d2325, roughness: 0.5, metalness: 0.5 });
  wet(steel, { amount: 0.8, darken: 0.7, gloss: 0.1 });

  const tape = new THREE.MeshStandardMaterial({ map: T.tape, roughness: 0.52, metalness: 0, side: THREE.DoubleSide });
  wet(tape, { amount: 0.85, darken: 0.7, gloss: 0.1 });

  const lenses = [];
  for (let i = 0; i < 5; i++) {
    const m = new THREE.MeshStandardMaterial({
      color: 0x2a0a08,
      roughness: 0.22,
      metalness: 0,
      emissive: 0xff1a0a,
      emissiveIntensity: 0,
    });
    wet(m, { amount: 0.9, darken: 0.8, gloss: 0.05 });
    lenses.push(m);
  }

  const pane = new THREE.MeshStandardMaterial({
    color: 0x241708,
    roughness: 0.3,
    metalness: 0,
    emissive: 0xffa850,
    emissiveIntensity: 1.1,
  });
  const bulb = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 0.98, 0.34) });

  return { painted, stone, dressed, timber, tin, steel, tape, lenses, pane, bulb };
}

// ---------------------------------------------------------------------------
// props
// ---------------------------------------------------------------------------

/** Corrugated sheet: `len` along X, sloping by `rise` over `run` along Z. */
function corrugatedSheet(len, run, rise, pitch, amp) {
  const cols = Math.max(8, Math.round((len / pitch) * 4));
  const pos = [], nor = [], uv = [], idx = [];
  const w = cols + 1;
  const slope = rise / run;
  for (let j = 0; j <= 1; j++) {
    const t = j;
    for (let i = 0; i <= cols; i++) {
      const x = -len / 2 + (len * i) / cols;
      const ph = (x / pitch) * Math.PI * 2;
      pos.push(x, -rise / 2 + rise * t + Math.sin(ph) * amp, -run / 2 + run * t);
      const k = (Math.cos(ph) * amp * Math.PI * 2) / pitch;
      const l = Math.hypot(k, 1, slope);
      nor.push(-k / l, 1 / l, -slope / l);
      uv.push(x / 1.3, t);
    }
  }
  for (let i = 0; i < cols; i++) {
    const a = i, b = i + 1, c = i + w, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export function build(ctx) {
  const st = ctx.stage;
  const f = st.features;
  const scene = ctx.scene;
  const ground = (x, z) => (ctx.heightAt ? ctx.heightAt(x, z) : 0);
  const rng = makeRng(8842);

  // the impact tree belongs to flora: keep its approach corridor clear of our colliders
  const tree = ctx.colliders.byName ? ctx.colliders.byName('impact_tree') : null;
  const treeS = tree ? st.nearest(tree.x, tree.z, P).s : null;
  const treeA = treeS == null ? null : treeS - 38, treeB = treeS == null ? null : treeS + 14;
  const inTreeZone = (s, side) => treeA != null && side > 0 && s > treeA && s < treeB;

  // km boards every 500 m of stage
  const kmBoards = [];
  for (let s = 500; s < f.finish - 80; s += 500) {
    if (s > EXCL_WALL[0] && s < EXCL_WALL[1]) continue;
    if (treeA != null && s > treeA && s < treeB) continue;
    kmBoards.push({ s, label: (s / 1000).toFixed(1) });
  }

  const T = makeTextures(kmBoards.map((k) => k.label));
  const M = makeMaterials(ctx, T);
  const R = T.atlas.rects;

  // --- batches: per-chunk (posts, boards, tape, walls) and one per structure ---
  const chunks = new Map();
  const chunkOf = (s) => {
    const k = Math.floor((s - st.sMin) / CHUNK);
    let c = chunks.get(k);
    if (!c) chunks.set(k, (c = { painted: new Batch(), stone: new Batch(), tape: new Batch() }));
    return c;
  };
  const G = {
    painted: new Batch(),
    tin: new Batch(),
    steel: new Batch(),
    timber: new Batch(),
    dressed: new Batch(),
  };

  const frameAt = (s, d, lift = 0, yaw = 0) => {
    st.sample(s, P);
    const x = P.x + P.rx * d, z = P.z + P.rz * d;
    const y = ground(x, z) + lift;
    return {
      s,
      d,
      x,
      y,
      z,
      h: P.h,
      hw: P.halfWidth,
      tx: P.tx,
      tz: P.tz,
      rx: P.rx,
      rz: P.rz,
      m: new THREE.Matrix4().makeRotationY(-P.h + yaw).setPosition(x, y, z),
    };
  };
  const world = (m, x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(m);

  /** A painted board on posts, facing the approaching driver. */
  const signBoard = (s, side, off, rect, bw, bh, yb, opts = {}) => {
    const fr = frameAt(s, side * (fr0(s).halfWidth + off));
    const b = chunkOf(s).painted;
    const two = bw > 1.25;
    for (const z of two ? [-bw / 2 + 0.16, bw / 2 - 0.16] : [0]) {
      addBox(b, local(fr, 0.07, yb / 2 + bh / 2 - 0.25, z), 0.09, yb + bh + 0.5, 0.09, 0, R.post);
    }
    addBox(b, local(fr, 0, yb + bh / 2, 0), 0.04, bh, bw, 0, R.back);
    const x = -0.024;
    const u0 = rect[0], v0 = rect[1], u1 = rect[2], v1 = rect[3];
    const flip = opts.flip ? 1 : 0;
    fquad(
      b,
      fr.m,
      [x, yb, -bw / 2],
      [x, yb, bw / 2],
      [x, yb + bh, bw / 2],
      [x, yb + bh, -bw / 2],
      [-1, 0, 0],
      flip ? u1 : u0,
      v0,
      flip ? u0 : u1,
      v1
    );
    // a steel angle frame keeps the edges from looking like paper
    addBox(b, local(fr, -0.01, yb + bh + 0.02, 0), 0.07, 0.05, bw + 0.08, 0, R.back);
    addBox(b, local(fr, -0.01, yb - 0.02, 0), 0.07, 0.05, bw + 0.08, 0, R.back);
    const a = world(fr.m, 0.05, 0, -bw / 2), c = world(fr.m, 0.05, 0, bw / 2);
    ctx.colliders.addWall(a.x, a.z, c.x, c.z, 0.24, fr.y - 1, fr.y + yb + bh + 0.2, opts.name || 'board');
    return fr;
  };
  const fr0 = (s) => {
    st.sample(s, P);
    return P;
  };

  /** Tape on stakes across the verge, from lateral d0 out to d1 (metres from the edge). */
  const tapeRun = (s, side, d0, d1, sEnd = s) => {
    const n = Math.max(2, Math.round(Math.hypot(d1 - d0, sEnd - s) / 1.9) + 1);
    const hw = fr0(s).halfWidth;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const fr = frameAt(s + (sEnd - s) * t, side * (hw + d0 + (d1 - d0) * t));
      pts.push(fr);
      const lean = rng.range(-0.07, 0.07), lean2 = rng.range(-0.07, 0.07);
      addBox(chunkOf(fr.s).painted, local(fr, 0, 0.42, 0, 0, lean, lean2), 0.065, 1.4, 0.065, 0, R.post);
      ctx.colliders.add({ type: 'capsule', x: fr.x, z: fr.z, r: 0.06, y0: fr.y - 1, y1: fr.y + 1.15, name: 'tape_stake' });
    }
    const tape = chunkOf(s).tape;
    for (const h of [0.98, 0.5]) {
      let u = 0;
      for (let i = 0; i < n - 1; i++) {
        const A = pts[i], B = pts[i + 1];
        const len = Math.hypot(B.x - A.x, B.z - A.z);
        const sag = 0.06 + rng.next() * 0.09;
        const sub = 5;
        const dx = (B.x - A.x) / sub, dz = (B.z - A.z) / sub, dy = (B.y - A.y) / sub;
        const hint = [-(B.z - A.z), 0, B.x - A.x];
        for (let k = 0; k < sub; k++) {
          const t0 = k / sub, t1 = (k + 1) / sub;
          const y0 = A.y + h + dy * k - sag * 4 * t0 * (1 - t0);
          const y1 = A.y + h + dy * (k + 1) - sag * 4 * t1 * (1 - t1);
          const x0 = A.x + dx * k, z0 = A.z + dz * k, x1 = A.x + dx * (k + 1), z1 = A.z + dz * (k + 1);
          const u0 = u + (len * t0) / 0.55, u1 = u + (len * t1) / 0.55;
          tape.quad([x0, y0 - 0.045, z0], [x1, y1 - 0.045, z1], [x1, y1 + 0.045, z1], [x0, y0 + 0.045, z0], hint, u0, 0, u1, 1);
        }
        u += len / 0.55;
      }
    }
  };

  // -------------------------------------------------------------------------
  // start control: gantry with the timing board, five countdown lamps, clock, tape
  // -------------------------------------------------------------------------
  {
    const fr = frameAt(f.startLine, 0);
    const D = fr.hw + 1.15;
    const post = (z) => {
      addBox(G.tin, local(fr, 0, 2.4, z), 0.2, 5.5, 0.2, 1.3);
      addBox(G.dressed, local(fr, 0, 0.02, z), 0.52, 0.6, 0.52, 1.7);
      const w = world(fr.m, 0, 0, z);
      ctx.colliders.add({ type: 'capsule', x: w.x, z: w.z, r: 0.2, y0: fr.y - 1, y1: fr.y + 5.1, name: 'start_post' });
    };
    post(-D);
    post(D);
    // lattice truss between the posts
    const span = 2 * D, yb = 3.25, yt = 3.65;
    addBox(G.tin, local(fr, 0, yb, 0), 0.09, 0.09, span, 1.3);
    addBox(G.tin, local(fr, 0, yt, 0), 0.09, 0.09, span, 1.3);
    const bays = Math.max(4, Math.round(span / 0.62));
    for (let i = 0; i <= bays; i++) {
      const z = -D + (span * i) / bays;
      addBox(G.tin, local(fr, 0, (yb + yt) / 2, z), 0.05, yt - yb, 0.05, 1.3);
      if (i < bays) {
        const dz = span / bays, L = Math.hypot(yt - yb, dz);
        const sgn = i % 2 ? 1 : -1;
        addBox(G.tin, local(fr, 0, (yb + yt) / 2, z + dz / 2, 0, -sgn * Math.atan2(yt - yb, dz), 0), 0.04, 0.04, L, 1.3);
      }
    }
    // timing board above the truss
    const bw = 4.2, bh = 1.25, by = 3.78;
    addBox(G.painted, local(fr, -0.06, by + bh / 2, 0), 0.05, bh, bw, 0, R.back);
    fquad(
      G.painted,
      fr.m,
      [-0.089, by, -bw / 2],
      [-0.089, by, bw / 2],
      [-0.089, by + bh, bw / 2],
      [-0.089, by + bh, -bw / 2],
      [-1, 0, 0],
      R.timing[0],
      R.timing[1],
      R.timing[2],
      R.timing[3]
    );
    addBox(G.tin, local(fr, -0.07, by + bh + 0.03, 0), 0.09, 0.06, bw + 0.1, 1.3);
    addBox(G.tin, local(fr, -0.07, by - 0.03, 0), 0.09, 0.06, bw + 0.1, 1.3);
    for (const z of [-1.5, 0, 1.5]) addBox(G.timber, local(fr, 0.0, by + bh / 2, z), 0.07, bh - 0.06, 0.1, 0.8);
    for (const z of [-1.5, 1.5]) addBox(G.tin, local(fr, 0.0, 3.72, z), 0.06, 0.2, 0.06, 1.3);

    // five-lamp countdown bar hanging under the truss
    const ly = 2.42;
    addBox(G.steel, local(fr, -0.1, ly, 0), 0.3, 0.46, 3.0);
    for (const z of [-1.25, 1.25]) addBox(G.steel, local(fr, -0.1, (ly + 0.23 + yb) / 2, z), 0.05, yb - ly - 0.23, 0.05);
    const bezel = new THREE.CylinderGeometry(0.178, 0.178, 0.06, 18);
    bezel.rotateZ(Math.PI / 2);
    const dome = new THREE.SphereGeometry(0.142, 18, 10);
    dome.scale(0.36, 1, 1);
    for (let i = 0; i < 5; i++) {
      const z = (i - 2) * 0.55;
      G.steel.geo(bezel, local(fr, -0.27, ly, z));
      addBox(G.steel, local(fr, -0.42, ly + 0.2, z, 0, 0, 0.12), 0.34, 0.025, 0.4);
      const lens = new THREE.Mesh(dome, M.lenses[i]);
      lens.name = 'countdown_lamp';
      lens.applyMatrix4(local(fr, -0.3, ly, z));
      lens.castShadow = false;
      scene.add(lens);
      state.lenses = state.lenses || [];
      state.lenses.push(lens);
    }

    // start clock on the left post
    const cz = -D + 0.46, cy = 1.98;
    addBox(G.steel, local(fr, 0.02, cy, -D + 0.24), 0.05, 0.05, 0.44);
    const drum = new THREE.CylinderGeometry(0.39, 0.39, 0.16, 24);
    drum.rotateZ(Math.PI / 2);
    G.tin.geo(drum, local(fr, -0.02, cy, cz));
    const face = new THREE.CircleGeometry(0.355, 28);
    {
      const uv = face.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, R.clock[0] + uv.getX(k) * (R.clock[2] - R.clock[0]), R.clock[1] + uv.getY(k) * (R.clock[3] - R.clock[1]));
      }
    }
    face.rotateY(-Math.PI / 2);
    G.painted.geo(face, local(fr, -0.103, cy, cz));
    const hand = (len, wid, x, ang) =>
      addBox(G.steel, local(fr, x, cy + (Math.cos(ang) * len) / 2, cz + (Math.sin(ang) * len) / 2, 0, ang, 0), 0.006, len, wid);
    hand(0.2, 0.03, -0.108, ((5 + 42 / 60) / 12) * Math.PI * 2);
    hand(0.29, 0.022, -0.114, (42 / 60) * Math.PI * 2);
    const pivot = new THREE.Group();
    pivot.applyMatrix4(local(fr, -0.12, cy, cz));
    const sec = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.34, 0.01), M.steel);
    sec.position.set(0, 0.11, 0);
    pivot.add(sec);
    scene.add(pivot);
    state.secHand = sec;

    // tape across both verges, running forward and out
    for (const side of [-1, 1]) tapeRun(f.startLine + 0.3, side, 1.4, 4.6, f.startLine + 6.2);
  }

  // -------------------------------------------------------------------------
  // finish and stop boards, tape at the finish
  // -------------------------------------------------------------------------
  for (const side of [-1, 1]) {
    signBoard(f.finish, side, 1.35, R.finish, 2.2, 1.0, 1.85, { name: 'finish_board' });
    tapeRun(f.finish + 0.5, side, 2.0, 7.2, f.finish + 2.4);
    signBoard(f.stop, side, 1.35, R.stop, 1.6, 1.0, 1.55, { name: 'stop_board' });
  }

  // -------------------------------------------------------------------------
  // km boards
  // -------------------------------------------------------------------------
  for (const k of kmBoards) signBoard(k.s, -1, 1.15, R['km' + k.label], 1.1, 0.78, 1.35, { name: 'km_board' });

  // -------------------------------------------------------------------------
  // chevron boards on the outside of the hairpins and the sweeper
  // -------------------------------------------------------------------------
  const chevrons = (sA, sB, dir, spacing) => {
    const side = -dir;
    for (let s = sA; s <= sB; s += spacing) {
      st.sample(s, P);
      if (Math.abs(P.curv) < 1 / 160 || Math.sign(P.curv) !== dir) continue;
      if (s > EXCL_WALL[0] && s < EXCL_WALL[1]) continue;
      if (inTreeZone(s, 1) || inTreeZone(s, -1)) continue;
      signBoard(s, side, 2.3, R.chevron, 1.25, 0.52, 1.05, { name: 'chevron', flip: dir < 0 });
    }
  };
  for (const hp of f.hairpins || []) chevrons(hp.s - 21, hp.s + 21, hp.dir, 7);
  if (f.sweeper && f.sweeper.s1 - f.sweeper.s0 > 40) {
    const len = f.sweeper.s1 - f.sweeper.s0;
    st.sample(f.sweeper.s0 + len / 2, P);
    if (Math.abs(P.curv) > 1 / 200) chevrons(f.sweeper.s0 + len * 0.22, f.sweeper.s1 - len * 0.22, Math.sign(P.curv), 12);
  }

  // -------------------------------------------------------------------------
  // dry-stone walls
  // -------------------------------------------------------------------------
  const wallRuns = [];
  const buildWall = (s0, s1, side, off, name = 'wall') => {
    s0 = Math.max(s0, st.sMin + 3);
    s1 = Math.min(s1, st.sMax - 3);
    if (s1 - s0 < 4) return;
    wallRuns.push({ s0, s1, side });
    const step = 0.6;
    const n = Math.max(1, Math.round((s1 - s0) / step));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const s = s0 + ((s1 - s0) * i) / n;
      st.sample(s, P);
      const d = side * Math.max(off, P.halfWidth + 1.35);
      const x = P.x + P.rx * d, z = P.z + P.rz * d;
      pts.push({ s, x, z, y: ground(x, z), rx: P.rx, rz: P.rz });
    }
    const wob = (s) => (Math.sin(s * 1.7) * 0.5 + Math.sin(s * 0.61 + 2) * 0.5) * 0.05;
    const WB = 0.27, WT = 0.19;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[i + 1];
      const ch = chunkOf((a.s + b.s) / 2).stone;
      const ta = 1.02 + wob(a.s), tb = 1.02 + wob(b.s);
      const ua = a.s / 1.5, ub = b.s / 1.5;
      for (const sg of [-1, 1]) {
        ch.quad(
          [a.x + a.rx * sg * WB, a.y - 0.3, a.z + a.rz * sg * WB],
          [b.x + b.rx * sg * WB, b.y - 0.3, b.z + b.rz * sg * WB],
          [b.x + b.rx * sg * WT, b.y + tb, b.z + b.rz * sg * WT],
          [a.x + a.rx * sg * WT, a.y + ta, a.z + a.rz * sg * WT],
          [a.rx * sg, 0, a.rz * sg],
          ua,
          0,
          ub,
          1
        );
      }
      ch.quad(
        [a.x - a.rx * WT, a.y + ta, a.z - a.rz * WT],
        [b.x - b.rx * WT, b.y + tb, b.z - b.rz * WT],
        [b.x + b.rx * WT, b.y + tb, b.z + b.rz * WT],
        [a.x + a.rx * WT, a.y + ta, a.z + a.rz * WT],
        [0, 1, 0],
        ua,
        0.86,
        ub,
        0.98
      );
      // coping stone
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const hc = 0.12 + rng.next() * 0.1;
      const m = new THREE.Matrix4()
        .makeRotationY(-Math.atan2(b.z - a.z, b.x - a.x))
        .setPosition((a.x + b.x) / 2, (a.y + ta + b.y + tb) / 2 + hc * 0.32, (a.z + b.z) / 2);
      m.multiply(new THREE.Matrix4().makeRotationZ(rng.range(-0.09, 0.09)));
      addBox(ch, m, len * (0.86 + rng.next() * 0.1), hc, 0.32 + rng.next() * 0.08, 3.0);
      // the odd stone that has fallen off the wall
      if (rng.chance(0.12)) {
        const sg = rng.sign();
        const m2 = new THREE.Matrix4()
          .makeRotationY(rng.next() * 6)
          .setPosition(
            (a.x + b.x) / 2 + a.rx * sg * (0.45 + rng.next() * 0.25),
            (a.y + b.y) / 2 + 0.06,
            (a.z + b.z) / 2 + a.rz * sg * (0.45 + rng.next() * 0.25)
          );
        addBox(ch, m2, 0.2 + rng.next() * 0.14, 0.14 + rng.next() * 0.08, 0.18 + rng.next() * 0.1, 3.0);
      }
    }
    // colliders: one box per 12 m of wall
    const pieces = Math.max(1, Math.round((s1 - s0) / 12));
    for (let i = 0; i < pieces; i++) {
      const a = pts[Math.round((i * n) / pieces)], b = pts[Math.round(((i + 1) * n) / pieces)];
      ctx.colliders.addWall(a.x, a.z, b.x, b.z, 0.62, Math.min(a.y, b.y) - 1, Math.max(a.y, b.y) + 1.25, name);
    }
  };

  // the impact wall: 30 m of stone on the ridge, 4.2 m left of the centreline
  if (st.sMax > 330) buildWall(285, 315, -1, 4.2, 'impact_wall');
  // walls along the ridge, clear of both impact approaches
  if (f.ridge && f.ridge.s1 - f.ridge.s0 > 60) {
    for (const side of [-1, 1]) {
      buildWall(f.ridge.s0 + 6, EXCL_WALL[0] - 6, side, 4.2);
      buildWall(EXCL_WALL[1] + 6, f.ridge.s1 - 280, side, 4.2);
    }
  }
  // ...and beside the ridge straight (the tree side stays clear)
  if (f.ridgeStraight && f.ridgeStraight.s1 - f.ridgeStraight.s0 > 8) {
    buildWall(f.ridgeStraight.s0 + 10, f.ridgeStraight.s1, -1, 4.2);
    buildWall(Math.max(f.ridgeStraight.s0 + 10, treeB != null ? treeB + 4 : -1e9), f.ridgeStraight.s1, 1, 4.2);
  }
  // ...and beside the oak section
  if (f.oaks && f.oaks.s1 - f.oaks.s0 > 12) {
    for (const side of [-1, 1]) buildWall(f.oaks.s0 + 5, f.oaks.s1 - 5, side, 4.2);
  }
  const inWall = (s, side) => wallRuns.some((w) => w.side === side && s > w.s0 - 3 && s < w.s1 + 3);

  // -------------------------------------------------------------------------
  // marker posts along both verges
  // -------------------------------------------------------------------------
  {
    const step = st.length > 400 ? 30 : 10;
    for (let s = st.sMin + 14; s < st.sMax - 5; s += step) {
      for (const side of [-1, 1]) {
        if (Math.abs(s - f.startLine) < 3) continue;
        if (Math.abs(s - f.finish) < 4 || Math.abs(s - f.stop) < 4) continue;
        if (s > f.gate - 6 || s < f.serviceGate + 6) continue;
        if (f.splash && Math.abs(s - f.splash.s) < f.splash.halfLen + 1) continue;
        if (s > EXCL_WALL[0] && s < EXCL_WALL[1]) continue;
        if (inTreeZone(s, side)) continue;
        if (inWall(s, side)) continue;
        const fr = frameAt(s, side * (fr0(s).halfWidth + 1.0));
        addBox(chunkOf(s).painted, local(fr, 0, 0.4, 0, rng.range(-0.25, 0.25), rng.range(-0.035, 0.035), rng.range(-0.035, 0.035)), 0.11, 1.3, 0.11, 0, R.post);
        ctx.colliders.add({ type: 'capsule', x: fr.x, z: fr.z, r: 0.09, y0: fr.y - 1, y1: fr.y + 1.05, name: 'post' });
      }
    }
  }

  // -------------------------------------------------------------------------
  // the two gates: a closed barrier across the road
  // -------------------------------------------------------------------------
  const buildGate = (s, name) => {
    const fr = frameAt(s, 0);
    const W = fr.hw + 1.3;
    for (const sg of [-1, 1]) {
      addBox(G.dressed, local(fr, 0, 0.85, sg * W), 0.56, 2.3, 0.56, 1.7);
      addBox(G.dressed, local(fr, 0, 2.07, sg * W), 0.7, 0.14, 0.7, 1.7);
      addBox(G.dressed, local(fr, 0, 0.1, sg * W), 0.74, 0.5, 0.74, 1.7);
    }
    const z0 = -W + 0.34, z1 = W - 0.34, zc = (z0 + z1) / 2, len = z1 - z0;
    for (const y of [0.34, 0.6, 0.86, 1.12, 1.38]) addBox(G.steel, local(fr, 0, y, zc), 0.055, 0.055, len);
    for (const z of [z0 + 0.03, zc, z1 - 0.03]) addBox(G.steel, local(fr, 0, 0.86, z), 0.06, 1.1, 0.06);
    const dy = 1.04, dzz = len - 0.1;
    addBox(G.steel, local(fr, 0.03, 0.86, zc, 0, -Math.atan2(dy, dzz), 0), 0.045, 0.045, Math.hypot(dy, dzz));
    // hinges on the left pillar, chain and padlock on the right
    for (const y of [0.5, 1.24]) addBox(G.steel, local(fr, 0, y, z0 - 0.1), 0.09, 0.09, 0.3);
    for (let i = 0; i < 5; i++) addBox(G.steel, local(fr, 0.02, 0.92 + Math.sin(i * 1.3) * 0.04, z1 + 0.02 + i * 0.06), 0.035, 0.05, 0.07);
    addBox(G.steel, local(fr, 0.02, 0.8, z1 - 0.02), 0.07, 0.11, 0.09);
    // tin sign
    addBox(G.painted, local(fr, -0.045, 0.98, zc), 0.02, 0.56, 1.12, 0, R.back);
    fquad(
      G.painted,
      fr.m,
      [-0.058, 0.7, zc - 0.56],
      [-0.058, 0.7, zc + 0.56],
      [-0.058, 1.26, zc + 0.56],
      [-0.058, 1.26, zc - 0.56],
      [-1, 0, 0],
      R.gate[0],
      R.gate[1],
      R.gate[2],
      R.gate[3]
    );
    ctx.colliders.add({ type: 'box', x: fr.x, z: fr.z, hx: W + 0.35, hz: 0.3, angle: fr.h + Math.PI / 2, y0: fr.y - 1, y1: fr.y + 1.9, name });
  };
  buildGate(f.gate, 'gate');
  buildGate(f.serviceGate, 'serviceGate');

  // -------------------------------------------------------------------------
  // the estate shed: dressed stone, corrugated tin, timber doors, sodium lamp
  // -------------------------------------------------------------------------
  {
    const sd = f.shed;
    const side = sd.side < 0 ? -1 : 1;
    let fr = frameAt(sd.s, side * sd.offset, 0, side > 0 ? Math.PI : 0);
    const HX = 3.5, HZ = 2.5, HF = 3.25, HB = 2.6;
    // floor at the lowest ground under the footprint
    let fy = Infinity;
    for (const [lx, lz] of [[0, 0], [HX, HZ], [-HX, HZ], [HX, -HZ], [-HX, -HZ]]) {
      const w = world(fr.m, lx, 0, lz);
      fy = Math.min(fy, ground(w.x, w.z));
    }
    fr = { ...fr, y: fy, m: fr.m.clone().setPosition(fr.x, fy, fr.z) };
    const m = fr.m;
    const D = G.dressed;
    const wall = (x, y, z, sx, sy, sz) => addBox(D, local(fr, x, y, z), sx, sy, sz, 1.7);
    // plinth course
    addBox(D, local(fr, 0, -0.25, 0), 2 * HX + 0.16, 0.9, 2 * HZ + 0.16, 1.7);
    // back wall and the two gable walls (mono-pitch: the road side is the high one)
    wall(0, (HB - 0.8) / 2, -HZ + 0.16, 2 * HX, HB + 0.8, 0.32);
    for (const sx of [-1, 1]) {
      const x = sx * (HX - 0.16);
      for (const inner of [0, 1]) {
        const xx = x + sx * (inner ? -0.32 : 0);
        fquad(D, m, [xx, -0.8, -HZ], [xx, -0.8, HZ], [xx, HF + 0.17, HZ], [xx, HB + 0.17, -HZ], [sx * (inner ? -1 : 1), 0, 0], 0, 0, (2 * HZ) / 1.7, (HF + 0.8) / 1.7);
      }
    }
    // front wall around the door (x -1.2..1.2) and the window (x 1.9..2.9)
    const zf = HZ - 0.16;
    wall((-HX - 1.2) / 2, (HF - 0.8) / 2, zf, HX - 1.2, HF + 0.8, 0.32);
    wall((1.2 + 1.9) / 2, (HF - 0.8) / 2, zf, 0.7, HF + 0.8, 0.32);
    wall((2.9 + HX) / 2, (HF - 0.8) / 2, zf, HX - 2.9, HF + 0.8, 0.32);
    wall(0, (HF + 2.2) / 2, zf, 2.4, HF - 2.2, 0.32);
    wall(2.4, (1.1 - 0.8) / 2, zf, 1.0, 1.9, 0.32);
    wall(2.4, (HF + 1.9) / 2, zf, 1.0, HF - 1.9, 0.32);
    // door: two leaves of vertical boards with ledges, braces and strap hinges
    const dz = HZ - 0.24;
    for (const sx of [-1, 1]) {
      const x = sx * 0.6;
      addBox(G.timber, local(fr, x, 1.09, dz), 1.18, 2.18, 0.06, 0.8);
      for (const y of [0.28, 1.09, 1.9]) addBox(G.timber, local(fr, x, y, dz + 0.045), 1.14, 0.13, 0.035, 0.8);
      addBox(G.timber, local(fr, x, 1.09, dz + 0.045, 0, sx * 0.72, 0), 0.11, 1.42, 0.035, 0.8);
      for (const y of [0.45, 1.75]) addBox(G.steel, local(fr, sx * 1.02, y, dz + 0.07), 0.42, 0.06, 0.02);
    }
    addBox(G.steel, local(fr, 0, 1.05, dz + 0.08), 0.26, 0.07, 0.03);
    addBox(G.steel, local(fr, 0, 0.95, dz + 0.09), 0.07, 0.1, 0.04);
    addBox(G.timber, local(fr, 0, 2.3, HZ - 0.1), 2.7, 0.2, 0.42, 0.8);
    addBox(D, local(fr, 0, 0.05, HZ + 0.22), 2.7, 0.16, 0.5, 1.7);
    // window: timber frame, mullions and a warm pane
    const wz = HZ - 0.2;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.8), M.pane);
    pane.name = 'shed_window';
    pane.applyMatrix4(local(fr, 2.4, 1.5, wz));
    scene.add(pane);
    for (const [x, y, sx, sy] of [[2.4, 1.14, 1.12, 0.08], [2.4, 1.86, 1.12, 0.08], [1.94, 1.5, 0.08, 0.8], [2.86, 1.5, 0.08, 0.8], [2.4, 1.5, 0.04, 0.76], [2.4, 1.5, 0.96, 0.04]]) {
      addBox(G.timber, local(fr, x, y, wz + 0.05), sx, sy, 0.07, 0.8);
    }
    addBox(D, local(fr, 2.4, 1.06, HZ + 0.03), 1.2, 0.08, 0.2, 1.7);
    // estate sign on the front wall
    addBox(G.painted, local(fr, -2.35, 1.72, HZ + 0.015), 1.7, 0.44, 0.03, 0, R.back);
    fquad(
      G.painted,
      m,
      [-3.2, 1.5, HZ + 0.034],
      [-1.5, 1.5, HZ + 0.034],
      [-1.5, 1.94, HZ + 0.034],
      [-3.2, 1.94, HZ + 0.034],
      [0, 0, 1],
      R.shed[0],
      R.shed[1],
      R.shed[2],
      R.shed[3]
    );
    // corrugated mono-pitch roof with rafters showing under the eave
    const roof = corrugatedSheet(2 * HX + 0.7, 2 * HZ + 0.95, HF - HB + 0.14, 0.11, 0.017);
    const rm = local(fr, 0, (HF + HB) / 2 + 0.2, 0.03);
    G.tin.geo(roof, rm);
    G.tin.geo(roof, rm, true);
    const slope = Math.atan2(HF - HB + 0.14, 2 * HZ + 0.95);
    for (const x of [-3.2, -1.6, 0, 1.6, 3.2]) {
      addBox(G.timber, local(fr, x, (HF + HB) / 2 + 0.09, 0.03, 0, -slope, 0), 0.09, 0.15, 2 * HZ + 0.9, 0.8);
    }
    addBox(G.timber, local(fr, 0, HF + 0.12, HZ + 0.42, 0, -slope, 0), 2 * HX + 0.7, 0.06, 0.1, 0.8);
    addBox(G.tin, local(fr, 0, HF + 0.2, HZ + 0.5, 0, -slope, 0), 2 * HX + 0.72, 0.03, 0.12, 1.3);
    // lean-to on the gable end: tin roof on two posts, timber stack, two drums
    for (const z of [-1.6, 1.6]) {
      addBox(G.timber, local(fr, -HX - 2.2, 1.0, z), 0.13, 2.4, 0.13, 0.8);
      const w = world(m, -HX - 2.2, 0, z);
      ctx.colliders.add({ type: 'capsule', x: w.x, z: w.z, r: 0.1, y0: fy - 1, y1: fy + 2.3, name: 'shed_post' });
    }
    addBox(G.timber, local(fr, -HX - 2.2, 2.2, 0), 0.12, 0.14, 3.5, 0.8);
    addBox(G.tin, local(fr, -HX - 1.15, 2.5, 0, 0, 0, 0.16), 2.7, 0.035, 3.8, 1.3);
    addBox(G.timber, local(fr, -HX - 1.3, 0.38, -0.7, 0.1, 0, 0), 1.5, 0.5, 1.0, 0.8);
    addBox(G.timber, local(fr, -HX - 1.25, 0.72, -0.7, 0.16, 0, 0), 1.4, 0.18, 0.9, 0.8);
    {
      const w = world(m, -HX - 1.3, 0, -0.7);
      ctx.colliders.add({ type: 'box', x: w.x, z: w.z, hx: 0.8, hz: 0.55, angle: fr.h + (side > 0 ? Math.PI : 0), y0: fy - 1, y1: fy + 0.9, name: 'shed_stack' });
    }
    const drumG = new THREE.CylinderGeometry(0.29, 0.29, 0.88, 16);
    for (const [x, z] of [[-HX - 1.2, 0.9], [-HX - 1.85, 1.15]]) {
      G.tin.geo(drumG, local(fr, x, 0.44, z));
      const w = world(m, x, 0, z);
      ctx.colliders.add({ type: 'capsule', x: w.x, z: w.z, r: 0.3, y0: fy - 1, y1: fy + 0.9, name: 'shed_drum' });
    }
    // sodium lamp on a bracket over the door
    const lx = 0.9, lz = HZ + 0.78, lyy = 3.0;
    addBox(G.steel, local(fr, lx, lyy + 0.1, HZ + 0.4), 0.045, 0.045, 0.86);
    addBox(G.steel, local(fr, lx, lyy - 0.12, HZ + 0.26, 0, 0.75, 0), 0.035, 0.035, 0.7);
    const shade = new THREE.CylinderGeometry(0.06, 0.24, 0.17, 16);
    G.tin.geo(shade, local(fr, lx, lyy, lz));
    const disc = new THREE.CircleGeometry(0.225, 16);
    disc.rotateX(Math.PI / 2);
    const lampDisc = new THREE.Mesh(disc, M.bulb);
    lampDisc.name = 'shed_lamp_disc';
    lampDisc.applyMatrix4(local(fr, lx, lyy - 0.088, lz));
    scene.add(lampDisc);
    const bulbG = new THREE.SphereGeometry(0.07, 12, 8);
    const bulbMesh = new THREE.Mesh(bulbG, M.bulb);
    bulbMesh.name = 'shed_lamp_bulb';
    bulbMesh.applyMatrix4(local(fr, lx, lyy - 0.11, lz));
    scene.add(bulbMesh);

    const lp = world(m, lx, lyy - 0.16, lz);
    const lamp = new THREE.SpotLight(0xff9a3c, 1, 42, 1.25, 0.75, 1.6);
    lamp.position.copy(lp);
    lamp.target.position.copy(world(m, lx, 0, lz + 5.2));
    scene.add(lamp, lamp.target);
    ctx.shedLamp = lamp;

    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: blobTexture(64, 2.2),
        color: 0xff9438,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0.5,
      })
    );
    glow.name = 'shed_lamp_glow';
    glow.position.copy(lp);
    scene.add(glow);
    state.glow = glow;

    ctx.colliders.add({ type: 'box', x: fr.x, z: fr.z, hx: HX, hz: HZ, angle: fr.h, y0: fy - 2, y1: fy + 3.3, name: 'shed' });

    state.setTime = (t) => {
      const night = t === 'night';
      lamp.intensity = night ? 640 : 120;
      M.pane.emissiveIntensity = night ? 1.5 : 0.8;
      glow.material.opacity = night ? 0.55 : 0.22;
      glow.scale.setScalar(night ? 3.4 : 1.9);
    };
    ctx.events.on('time', state.setTime);
    state.setTime(ctx.settings.time);
  }

  // -------------------------------------------------------------------------
  // meshes
  // -------------------------------------------------------------------------
  let tris = 0;
  const emit = (batch, material, name) => {
    const mesh = batch.mesh(material, name);
    if (!mesh) return;
    tris += batch.triangles;
    scene.add(mesh);
  };
  for (const [k, c] of chunks) {
    emit(c.painted, M.painted, `props_boards_${k}`);
    emit(c.stone, M.stone, `props_walls_${k}`);
    emit(c.tape, M.tape, `props_tape_${k}`);
  }
  emit(G.painted, M.painted, 'props_signs');
  emit(G.tin, M.tin, 'props_tin');
  emit(G.steel, M.steel, 'props_steel');
  emit(G.timber, M.timber, 'props_timber');
  emit(G.dressed, M.dressed, 'props_dressed');

  ctx.props = { ready: true, triangles: tris, lamps: 5 };
}

export function update(dt, ctx) {
  const s = ctx.props && ctx.props.ready ? state : null;
  if (!s) return;
  // the physical lamps follow the HUD countdown (the DOM lamps); in lookdev,
  // where there is no game module, they sit in the "hold" state
  let lit = [true, true, true, true, true], green = false;
  if (ctx.game && typeof document !== 'undefined') {
    const els = s.hudLamps || (s.hudLamps = Array.from(document.querySelectorAll('#count .lamp')));
    if (els.length === 5) {
      green = els[0].classList.contains('green');
      lit = els.map((e) => e.classList.contains('red') || e.classList.contains('green'));
    }
  }
  for (let i = 0; i < 5; i++) {
    const m = s.lenses[i].material;
    const on = lit[i];
    m.emissive.setHex(green ? 0x22e85a : 0xff1a0a);
    m.emissiveIntensity = on ? (green ? 1.5 : 1.8) : 0;
  }
  if (s.secHand) s.secHand.rotation.x = ((ctx.clock.t % 60) / 60) * Math.PI * 2;
}
