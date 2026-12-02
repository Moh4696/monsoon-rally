// SS4 Mistvale Estate: the stage spline and everything derived from it.
//
// The road is authored like a road design: a list of segments with length,
// curvature (1/m, + = right turn) and grade (dy/ds). Curvature is smoothed into
// clothoid-like transitions, then heading, position and elevation are
// integrated at 1 m resolution. The elevation is then spread into a smooth
// field over the whole hillside so terrain, flora and props can all agree with
// the road without any of them needing to know about each other.
//
// Arc length `s` is metres from the START LINE. s runs from sMin (a closed
// service gate behind the start) to sMax (a stub beyond the finish gate).
//
// Conventions: +Y up. Heading h: direction = (cos h, 0, sin h). A positive
// curvature turns toward +Z when heading +X, i.e. it is a RIGHT turn.
// Lateral offset `d` is metres to the RIGHT of the centreline (negative left).

import { Vector3 } from 'three';
import { fbm2, ridged2, smoothstep, clamp } from './noise.js';

const DS = 1;

// --- authored segments ------------------------------------------------------
// w = road width in metres (default 5.6). tag marks a segment for features.
const SEGS = [
  { len: 140, curv: 0, grade: 0, w: 6.6, tag: 'prestart' },
  { len: 60, curv: 0, grade: 0.012, w: 6.6, tag: 'start' },
  { len: 80, curv: -1 / 260, grade: 0.015 },
  { len: 100, curv: 0, grade: 0.01, tag: 'ridge' },
  { len: 100, curv: 1 / 170, grade: 0.005 },
  { len: 80, curv: 0, grade: 0 },
  { len: 75, curv: -1 / 95, grade: 0 },
  { len: 165, curv: 0, grade: -0.005, tag: 'ridgeStraight' },
  { len: 80, curv: 1 / 150, grade: -0.01 },
  { len: 60, curv: 0, grade: -0.03 },
  { len: 40, curv: -1 / 200, grade: -0.05, tag: 'approach' },
  // three hairpins down the tea terraces (legs are parallel, stacked downhill)
  { turn: 180, r: 16, dir: 1, grade: -0.05, tag: 'hairpin1' },
  { len: 100, curv: 0, grade: -0.075, tag: 'terrace' },
  { turn: 180, r: 16, dir: -1, grade: -0.05, tag: 'hairpin2' },
  { len: 100, curv: 0, grade: -0.075, tag: 'terrace' },
  { turn: 180, r: 17, dir: 1, grade: -0.05, tag: 'hairpin3' },
  { len: 85, curv: 0, grade: -0.06, tag: 'terrace' },
  // long left sweeper that takes the road away from the ridge and down the hill
  { turn: 105, r: 85, dir: -1, grade: -0.03, tag: 'sweeper' },
  { len: 55, curv: 0, grade: -0.01 },
  { len: 60, curv: 0, grade: 0.02, tag: 'crestClimb' },
  { len: 40, curv: 0, grade: -0.055, tag: 'crestDrop' },
  { len: 80, curv: -1 / 110, grade: -0.04 },
  { len: 70, curv: 0, grade: -0.02 },
  { len: 60, curv: 1 / 160, grade: -0.01 },
  { len: 50, curv: 0, grade: 0, tag: 'splash' },
  { len: 60, curv: 0, grade: 0.01 },
  // narrow section under the silver oaks
  { len: 60, curv: -1 / 90, grade: 0, w: 3.9, tag: 'oaks' },
  { len: 80, curv: 0, grade: 0, w: 3.9, tag: 'oaks' },
  { len: 70, curv: 1 / 70, grade: -0.01, w: 3.9, tag: 'oaks' },
  { len: 90, curv: 0, grade: 0, w: 3.9, tag: 'shed' },
  { len: 60, curv: -1 / 80, grade: 0, w: 3.9, tag: 'oaks' },
  { len: 80, curv: 0, grade: 0, w: 4.2, tag: 'oaks' },
  { len: 70, curv: 1 / 130, grade: 0, w: 4.8 },
  { len: 60, curv: -1 / 100, grade: 0, w: 5.4 },
  { len: 230, curv: 0, grade: 0, w: 6.0, tag: 'finishStraight' },
  { len: 200, curv: 0, grade: 0, w: 6.0, tag: 'runout' },
  { len: 40, curv: 0, grade: 0, w: 5.0, tag: 'beyond' },
];

const DEFAULT_W = 5.6;

function boxSmooth(arr, half) {
  const n = arr.length;
  const out = new Float32Array(n);
  let acc = 0;
  // prefix sums
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + arr[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half), b = Math.min(n - 1, i + half);
    out[i] = (pre[b + 1] - pre[a]) / (b - a + 1);
  }
  return out;
}

function build(SEGS, sMin = -140, mini = false) {
  // ---- expand segments to 1 m arrays --------------------------------------
  const curvRaw = [], gradeRaw = [], widthRaw = [], tags = [];
  const segStart = [];
  let s = 0;
  let total = 0;
  for (const seg of SEGS) {
    const len = seg.turn ? (seg.turn * Math.PI * seg.r) / 180 : seg.len;
    const curv = seg.turn ? seg.dir / seg.r : seg.curv || 0;
    const n = Math.round(len / DS);
    segStart.push({ tag: seg.tag || null, s: sMin + total, seg });
    for (let i = 0; i < n; i++) {
      curvRaw.push(curv);
      gradeRaw.push(seg.grade || 0);
      widthRaw.push(seg.w ?? DEFAULT_W);
      tags.push(seg.tag || null);
    }
    total += n * DS;
  }
  const N = curvRaw.length;
  const sMax = sMin + total;

  // ---- smooth into transitions --------------------------------------------
  let CV = boxSmooth(Float32Array.from(curvRaw), 9);
  CV = boxSmooth(CV, 5);
  let GR = boxSmooth(Float32Array.from(gradeRaw), 16);
  GR = boxSmooth(GR, 8);
  let W = boxSmooth(Float32Array.from(widthRaw), 14);
  W = boxSmooth(W, 7);

  // ---- integrate ----------------------------------------------------------
  const X = new Float64Array(N), Z = new Float64Array(N), Y = new Float64Array(N);
  const HD = new Float64Array(N);
  // start heading: +X
  let h = 0, x = 0, z = 0, y = 0;
  for (let i = 0; i < N; i++) {
    HD[i] = h;
    X[i] = x;
    Z[i] = z;
    Y[i] = y;
    h += CV[i] * DS;
    x += Math.cos(h) * DS;
    z += Math.sin(h) * DS;
    y += GR[i] * DS;
  }

  const sOf = (i) => sMin + i * DS;
  const tagS = (tag, fallback = 0) => {
    const e = segStart.find((q) => q.tag === tag);
    return e ? e.s : fallback;
  };
  const tagEnd = (tag, fallback = sMax) => {
    let last = -1;
    for (let i = 0; i < segStart.length; i++) if (segStart[i].tag === tag) last = i;
    if (last < 0) return fallback;
    return segStart[last + 1] ? segStart[last + 1].s : sMax;
  };
  const tagLen = (tag) => {
    const e = segStart.find((q) => q.tag === tag);
    if (!e) return 0;
    const sg = e.seg;
    return sg.turn ? (sg.turn * Math.PI * sg.r) / 180 : sg.len;
  };

  // recentre so the start line (s = 0) sits at the world origin
  {
    const i0 = Math.round((0 - sMin) / DS);
    const ox = X[i0], oy = Y[i0], oz = Z[i0];
    for (let i = 0; i < N; i++) {
      X[i] -= ox;
      Y[i] -= oy;
      Z[i] -= oz;
    }
  }

  // ---- authored elevation features ---------------------------------------
  const crestS = tagS('crestDrop', 0) + 6;
  const splashS = tagS('splash', 0) + 25;
  for (let i = 0; i < N; i++) {
    const si = sOf(i);
    const dc = (si - crestS) / 13;
    if (!mini) Y[i] += 1.15 * Math.exp(-dc * dc); // blind crest with a small jump
    const ds = (si - splashS) / 9;
    Y[i] -= 0.42 * Math.exp(-ds * ds); // shallow ford
  }

  // ---- bank (cross slope, m per m, + = right side higher) -----------------
  const BANK = new Float32Array(N);
  for (let i = 0; i < N; i++) BANK[i] = clamp(-CV[i] * 1.5, -0.05, 0.05);

  // ---- features -----------------------------------------------------------
  const finishS = Math.round(tagS('finishStraight') + 115);
  const stopS = finishS + 60;
  const gateS = stopS + 200;
  const features = {
    startLine: 0,
    serviceGate: sMin + 6,
    ridge: { s0: 60, s1: tagS('approach') - 20 },
    ridgeStraight: { s0: tagS('ridgeStraight') + 15, s1: tagEnd('ridgeStraight') - 15 },
    hairpins: [
      { s: tagS('hairpin1') + tagLen('hairpin1') / 2, dir: 1 },
      { s: tagS('hairpin2') + tagLen('hairpin2') / 2, dir: -1 },
      { s: tagS('hairpin3') + tagLen('hairpin3') / 2, dir: 1 },
    ],
    terraces: { s0: tagS('hairpin1') - 30, s1: tagEnd('terrace') + 30 },
    sweeper: { s0: tagS('sweeper'), s1: tagEnd('sweeper') },
    crest: { s: crestS },
    splash: { s: splashS, halfLen: 8, depth: 0.12 },
    oaks: { s0: tagS('oaks') - 10, s1: tagEnd('oaks') + 20 },
    shed: { s: tagS('shed') + 45, side: -1, offset: 11 },
    splits: [900, 1800],
    finish: finishS,
    stop: stopS,
    gate: gateS,
    sMin,
    sMax,
  };

  // ---- spatial hash for nearest queries ----------------------------------
  const CELL = 12;
  const hash = new Map();
  const hkey = (ix, iz) => (ix * 73856093) ^ (iz * 19349663);
  for (let i = 0; i < N; i++) {
    const k = hkey(Math.floor(X[i] / CELL), Math.floor(Z[i] / CELL));
    let b = hash.get(k);
    if (!b) hash.set(k, (b = []));
    b.push(i);
  }

  const idxOf = (s) => clamp((s - sMin) / DS, 0, N - 1.0001);

  /** Interpolated road frame at arc length s. */
  function sample(s, out = {}) {
    const f = idxOf(s);
    const i = Math.floor(f), t = f - i, j = Math.min(N - 1, i + 1);
    out.s = s;
    out.x = X[i] + (X[j] - X[i]) * t;
    out.y = Y[i] + (Y[j] - Y[i]) * t;
    out.z = Z[i] + (Z[j] - Z[i]) * t;
    const hd = HD[i] + (HD[j] - HD[i]) * t;
    out.h = hd;
    out.tx = Math.cos(hd);
    out.tz = Math.sin(hd);
    // right-hand side of the direction of travel
    out.rx = -out.tz;
    out.rz = out.tx;
    out.curv = CV[i] + (CV[j] - CV[i]) * t;
    out.width = W[i] + (W[j] - W[i]) * t;
    out.halfWidth = out.width / 2;
    out.bank = BANK[i] + (BANK[j] - BANK[i]) * t;
    out.grade = GR[i] + (GR[j] - GR[i]) * t;
    out.tag = tags[i];
    return out;
  }

  /** Nearest point on the centreline: arc length + signed lateral offset. */
  function nearest(x, z, out = {}) {
    let best = -1, bd = Infinity;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        const b = hash.get(hkey(ix, iz));
        if (!b) continue;
        for (const i of b) {
          const dx = x - X[i], dz = z - Z[i];
          const d2 = dx * dx + dz * dz;
          if (d2 < bd) {
            bd = d2;
            best = i;
          }
        }
      }
    }
    let far = false;
    if (best < 0) {
      // coarse global scan (only used far from the road: terrain build, tools)
      far = true;
      for (let i = 0; i < N; i += 24) {
        const dx = x - X[i], dz = z - Z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bd) {
          bd = d2;
          best = i;
        }
      }
      const lo = Math.max(0, best - 24), hi = Math.min(N - 1, best + 24);
      for (let i = lo; i <= hi; i++) {
        const dx = x - X[i], dz = z - Z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bd) {
          bd = d2;
          best = i;
        }
      }
    }
    // refine on the two neighbouring segments
    let bestS = sOf(best), bestD2 = Infinity, bestD = 0;
    for (let k = Math.max(0, best - 1); k <= Math.min(N - 2, best); k++) {
      const ax = X[k], az = Z[k];
      const bx = X[k + 1] - ax, bz = Z[k + 1] - az;
      const l2 = bx * bx + bz * bz;
      let t = l2 > 0 ? ((x - ax) * bx + (z - az) * bz) / l2 : 0;
      t = clamp(t, 0, 1);
      const px = ax + bx * t, pz = az + bz * t;
      const dx = x - px, dz = z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = sOf(k) + t * DS;
        const hd = HD[k];
        // right vector = (-tz, tx)
        bestD = dx * -Math.sin(hd) + dz * Math.cos(hd);
      }
    }
    sample(bestS, out);
    out.d = bestD;
    out.dist = Math.sqrt(bestD2);
    out.far = far;
    return out;
  }

  /** Road surface height at arc length s, lateral offset d (metres right). */
  function roadY(s, d) {
    const f = idxOf(s);
    const i = Math.floor(f), t = f - i, j = Math.min(N - 1, i + 1);
    const y = Y[i] + (Y[j] - Y[i]) * t;
    const b = BANK[i] + (BANK[j] - BANK[i]) * t;
    const hw = (W[i] + (W[j] - W[i]) * t) / 2;
    const dd = clamp(d, -hw - 1.5, hw + 1.5);
    return y + dd * b;
  }

  // ---- smooth elevation field over the hillside ---------------------------
  // Gaussian-weighted average of the road elevation (sigma 18 m) so the ground
  // broadly follows the road, plus far-field shaping that only acts away from
  // the road: valleys either side of the ridge, the hillside above the
  // terraces, and large rolling relief for the backdrop.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < N; i++) {
    minX = Math.min(minX, X[i]);
    maxX = Math.max(maxX, X[i]);
    minZ = Math.min(minZ, Z[i]);
    maxZ = Math.max(maxZ, Z[i]);
  }
  const MARGIN = 280, GC = 4;
  const gx0 = Math.floor((minX - MARGIN) / GC) * GC, gz0 = Math.floor((minZ - MARGIN) / GC) * GC;
  const gw = Math.ceil((maxX + MARGIN - gx0) / GC) + 1, gh = Math.ceil((maxZ + MARGIN - gz0) / GC) + 1;
  const G = new Float32Array(gw * gh);

  // downhill direction of the terrace section (net progress of the zigzag)
  const t0 = Math.round(idxOf(features.terraces.s0)), t1 = Math.round(idxOf(features.terraces.s1));
  let px = X[t1] - X[t0], pz = Z[t1] - Z[t0];
  const pl = Math.hypot(px, pz) || 1;
  const downX = px / pl, downZ = pz / pl;

  // Coarse far-field grid (16 m): elevation, signed downhill offset, nearest
  // distance and nearest s. Cheap to build and smooth enough for everything
  // that happens away from the road.
  const CC = 16;
  const cw = Math.ceil((maxX + MARGIN - gx0) / CC) + 2, ch = Math.ceil((maxZ + MARGIN - gz0) / CC) + 2;
  const CE = new Float32Array(cw * ch), CD = new Float32Array(cw * ch);
  const CN = new Float32Array(cw * ch), CS = new Float32Array(cw * ch);
  const sub = [];
  for (let i = 0; i < N; i += 8) sub.push(i);
  const SIG = 18, SIG2 = 2 * SIG * SIG;
  const SIGD = 70, SIGD2 = 2 * SIGD * SIGD;
  const tmp = {};
  for (let iz = 0; iz < ch; iz++) {
    for (let ix = 0; ix < cw; ix++) {
      const wx = gx0 + ix * CC, wz = gz0 + iz * CC;
      let sw = 0, sy = 0, sdw = 0, sd = 0;
      for (const i of sub) {
        const dx = wx - X[i], dz = wz - Z[i];
        const d2 = dx * dx + dz * dz;
        if (d2 > 400 * 400) continue;
        const w = Math.exp(-d2 / SIG2);
        sw += w;
        sy += w * Y[i];
        const wd = Math.exp(-d2 / SIGD2);
        sdw += wd;
        sd += wd * (dx * downX + dz * downZ);
      }
      nearest(wx, wz, tmp);
      const o = iz * cw + ix;
      CE[o] = sw > 1e-12 ? sy / sw : tmp.y;
      CD[o] = sdw > 1e-12 ? sd / sdw : 0;
      CN[o] = tmp.dist;
      CS[o] = tmp.s;
    }
  }
  const bilinear = (A, w, h, fx, fz) => {
    fx = clamp(fx, 0, w - 1.001);
    fz = clamp(fz, 0, h - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz;
    const o = iz * w + ix;
    return (A[o] * (1 - tx) + A[o + 1] * tx) * (1 - tz) + (A[o + w] * (1 - tx) + A[o + w + 1] * tx) * tz;
  };

  // Fine grid (4 m). Near the road the elevation field is evaluated exactly from
  // the nearby road samples; elsewhere it is interpolated from the coarse grid.
  const BC = 32;
  const buckets = new Map();
  const bkey = (ix, iz) => (ix * 73856093) ^ (iz * 19349663);
  for (let i = 0; i < N; i += 4) {
    const k = bkey(Math.floor(X[i] / BC), Math.floor(Z[i] / BC));
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = []));
    b.push(i);
  }
  // per bucket: road samples within 100 m of the bucket centre
  const candCache = new Map();
  const candFor = (ix, iz) => {
    const k = bkey(ix, iz);
    let c = candCache.get(k);
    if (c) return c;
    c = [];
    const cx = (ix + 0.5) * BC, cz = (iz + 0.5) * BC;
    for (const i of sub) {
      const dx = X[i] - cx, dz = Z[i] - cz;
      if (dx * dx + dz * dz < 100 * 100) c.push(i);
    }
    candCache.set(k, c);
    return c;
  };

  for (let iz = 0; iz < gh; iz++) {
    for (let ix = 0; ix < gw; ix++) {
      const wx = gx0 + ix * GC, wz = gz0 + iz * GC;
      const cfx = (wx - gx0) / CC, cfz = (wz - gz0) / CC;
      let y;
      const c = candFor(Math.floor(wx / BC), Math.floor(wz / BC));
      if (c.length) {
        let sw = 0, sy = 0;
        for (const i of c) {
          const dx = wx - X[i], dz = wz - Z[i];
          const w = Math.exp(-(dx * dx + dz * dz) / SIG2);
          sw += w;
          sy += w * Y[i];
        }
        y = sw > 1e-12 ? sy / sw : bilinear(CE, cw, ch, cfx, cfz);
      } else {
        y = bilinear(CE, cw, ch, cfx, cfz);
      }
      const d = bilinear(CN, cw, ch, cfx, cfz);
      const ns = bilinear(CS, cw, ch, cfx, cfz);
      const downOff = bilinear(CD, cw, ch, cfx, cfz);
      // far-field shaping: only acts away from the road
      const gate = smoothstep(34, 150, d);
      // the whole estate is a hillside: it falls away downhill and climbs behind
      y += -0.17 * clamp(downOff, -280, 280) * gate;
      // a side valley behind the ridge, so the ridge reads as a ridge
      const ridgeW = smoothstep(features.ridge.s0 - 40, features.ridge.s0 + 60, ns) *
        (1 - smoothstep(features.ridge.s1 - 60, features.ridge.s1 + 40, ns));
      const upSide = smoothstep(0, 60, -downOff);
      const bump = smoothstep(20, 110, d) * (1 - smoothstep(150, 260, d));
      y -= 12 * ridgeW * upSide * bump;
      // rolling relief for the backdrop
      y += fbm2(wx / 260, wz / 260, 4) * 34 * smoothstep(60, 300, d) +
        (ridged2(wx / 520 + 3.1, wz / 520 - 1.7, 3) - 0.45) * 60 * smoothstep(140, 420, d);
      G[iz * gw + ix] = y;
    }
  }
  // remove any creases from the coarse interpolation
  for (let pass = 0; pass < 2; pass++) {
    const B = new Float32Array(G);
    for (let iz = 1; iz < gh - 1; iz++) {
      for (let ix = 1; ix < gw - 1; ix++) {
        const o = iz * gw + ix;
        B[o] = (G[o] * 4 + G[o - 1] + G[o + 1] + G[o - gw] + G[o + gw]) / 8;
      }
    }
    G.set(B);
  }

  /** Bilinear sample of the smooth elevation field. */
  function fieldY(x, z) {
    const fx = clamp((x - gx0) / GC, 0, gw - 1.001), fz = clamp((z - gz0) / GC, 0, gh - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz;
    const o = iz * gw + ix;
    return (G[o] * (1 - tx) + G[o + 1] * tx) * (1 - tz) + (G[o + gw] * (1 - tx) + G[o + gw + 1] * tx) * tz;
  }

  /**
   * Ground height with the road corridor blended in: exactly the road surface
   * across the carriageway, then a smooth blend out to the hillside field.
   * terrain.js adds its own detail on top of this outside the corridor.
   */
  const BLEND = 9;
  function baseHeight(x, z, info) {
    nearest(x, z, tmp);
    const hw = tmp.halfWidth;
    const ad = Math.abs(tmp.d);
    const ry = roadY(tmp.s, tmp.d);
    if (info) {
      info.s = tmp.s;
      info.d = tmp.d;
      info.dist = tmp.dist;
      info.halfWidth = hw;
      info.roadY = ry;
    }
    if (ad <= hw + 0.4) return ry;
    const w = smoothstep(hw + 0.4, hw + 0.4 + BLEND, ad);
    return ry + (fieldY(x, z) - ry) * w;
  }

  // ---- surface classification --------------------------------------------
  function surfaceAt(x, z, out = {}) {
    nearest(x, z, tmp);
    out.s = tmp.s;
    out.d = tmp.d;
    out.dist = tmp.dist;
    out.halfWidth = tmp.halfWidth;
    out.y = baseHeight(x, z, null);
    const ad = Math.abs(tmp.d);
    const f = features;
    if (Math.abs(tmp.s - f.splash.s) < f.splash.halfLen && ad < tmp.halfWidth + 1.5) out.type = 'water';
    else if (ad <= tmp.halfWidth) out.type = 'road';
    else if (ad <= tmp.halfWidth + 1.2) out.type = 'shoulder';
    else out.type = 'verge';
    return out;
  }

  // ---- pace notes --------------------------------------------------------
  const notes = [];
  {
    const R_FLAT = 230;
    let i = Math.round(idxOf(0));
    const end = Math.round(idxOf(features.finish));
    while (i < end) {
      const c = CV[i];
      if (Math.abs(c) < 1 / R_FLAT) {
        i++;
        continue;
      }
      const sign = Math.sign(c);
      let j = i;
      let maxC = 0;
      while (j < end && Math.sign(CV[j]) === sign && Math.abs(CV[j]) >= 1 / R_FLAT) {
        maxC = Math.max(maxC, Math.abs(CV[j]));
        j++;
      }
      const len = (j - i) * DS;
      if (len > 14) {
        const R = 1 / maxC;
        const dir = sign > 0 ? 'Right' : 'Left';
        let grade = '6';
        if (R < 17) grade = 'Hairpin';
        else if (R < 24) grade = '1';
        else if (R < 34) grade = '2';
        else if (R < 50) grade = '3';
        else if (R < 78) grade = '4';
        else if (R < 120) grade = '5';
        else if (R < 185) grade = '6';
        else grade = 'Flat';
        // modifiers
        const third = Math.max(2, Math.floor((j - i) / 3));
        const r1 = 1 / (Math.abs(CV[i + third]) || 1e-6);
        const r3 = 1 / (Math.abs(CV[j - third]) || 1e-6);
        let mod = '';
        if (grade !== 'Hairpin' && grade !== 'Flat') {
          if (r3 < r1 * 0.72) mod = ' tightens';
          else if (r3 > r1 * 1.4) mod = ' opens';
        }
        if (len > 95 && grade !== 'Hairpin') mod += ' long';
        const text = grade === 'Hairpin' ? `Hairpin ${dir.toLowerCase()}` : grade === 'Flat' ? `${dir} flat` : `${dir} ${grade}${mod}`;
        notes.push({ s: sOf(i), text });
      }
      i = j;
    }
    // authored feature calls, merged in order
    const extra = [
      { s: features.crest.s - 90, text: 'Crest, keep middle' },
      { s: features.splash.s - 90, text: 'Splash' },
      { s: features.oaks.s0 - 70, text: 'Narrow' },
      { s: features.finish - 140, text: 'Finish' },
    ];
    for (const e of extra) notes.push(e);
    notes.sort((a, b) => a.s - b.s);
  }

  // ---- validation (used by tools/drive.mjs) ------------------------------
  function validate() {
    let maxStep = 0, maxTurn = 0, minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < N; i++) {
      maxStep = Math.max(maxStep, Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1], Y[i] - Y[i - 1]));
      maxTurn = Math.max(maxTurn, Math.abs(HD[i] - HD[i - 1]));
      minY = Math.min(minY, Y[i]);
      maxY = Math.max(maxY, Y[i]);
    }
    // self clearance: closest approach between parts of the road far apart in s
    let minSelf = Infinity;
    for (let i = 0; i < N; i += 4) {
      for (let j = i + 80; j < N; j += 4) {
        const d = Math.hypot(X[i] - X[j], Z[i] - Z[j]);
        if (d < minSelf) minSelf = d;
      }
    }
    return {
      continuous: maxStep < 1.6 && maxTurn < 0.12,
      maxStep,
      maxTurnPerMetre: maxTurn,
      minSelfClearance: minSelf,
      length: total,
      sMin,
      sMax,
      minY,
      maxY,
      samples: N,
    };
  }

  return {
    sMin,
    sMax,
    length: total,
    ds: DS,
    N,
    features,
    notes,
    sample,
    nearest,
    roadY,
    fieldY,
    baseHeight,
    surfaceAt,
    validate,
    posAt(s, out = new Vector3()) {
      sample(s, tmp);
      return out.set(tmp.x, tmp.y, tmp.z);
    },
    bounds: { minX, maxX, minZ, maxZ, margin: MARGIN, cell: GC, gx0, gz0, gw, gh },
    // unit vector pointing downhill across the terrace section
    fallLine: { x: downX, z: downZ },
    arrays: { X, Y, Z, HD, CV, GR, W, BANK },
  };
}

export const STAGE = build(SEGS, -140);

/**
 * A short straight piece of the same road, used as the ground for every
 * lookdev scene. Same API, same conventions, 120 m long, flat, 5.6 m wide, with
 * a shallow ford at s = 40 so the splash can be judged too.
 */
const MINI_SEGS = [
  { len: 40, curv: 0, grade: 0, w: 5.6, tag: 'prestart' },
  { len: 10, curv: 0, grade: 0, w: 5.6, tag: 'start' },
  { len: 30, curv: 0, grade: 0, w: 5.6, tag: 'splash' },
  { len: 40, curv: 0, grade: 0, w: 5.6, tag: 'finishStraight' },
];
export function buildMiniStage() {
  const st = build(MINI_SEGS, -40, true);
  st.features.startLine = 0;
  st.features.splash = { s: 35, halfLen: 8, depth: 0.12 };
  st.features.crest = { s: 20 };
  st.features.ridge = { s0: 0, s1: 0 };
  st.features.hairpins = [];
  st.features.splits = [30];
  st.features.finish = 70;
  st.features.stop = 76;
  st.features.gate = 78;
  st.features.ridgeStraight = { s0: 0, s1: 20 };
  st.features.oaks = { s0: 40, s1: 70 };
  st.features.terraces = { s0: -1e3, s1: -999 };
  st.features.shed = { s: 55, side: -1, offset: 11 };
  st.features.mini = true;
  return st;
}
export default STAGE;
