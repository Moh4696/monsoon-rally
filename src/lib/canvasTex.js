// Canvas / data texture helpers. Every texture in the game is generated here
// from code: no image files are loaded anywhere.

import * as THREE from 'three';
import { tileFbm2 } from './noise.js';
import { makeRng } from './rng.js';

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Wrap a canvas as a texture. opts: {srgb, repeat:[x,y], wrap, aniso, mip} */
export function canvasTexture(canvas, opts = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  const wrap = opts.wrap ?? THREE.RepeatWrapping;
  t.wrapS = t.wrapT = wrap;
  if (opts.repeat) t.repeat.set(opts.repeat[0], opts.repeat[1]);
  t.anisotropy = opts.aniso ?? 8;
  t.generateMipmaps = opts.mip !== false;
  t.minFilter = opts.mip === false ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Paint a texture with a 2D canvas callback: draw(ctx2d, w, h, rng). */
export function paintTexture(w, h, draw, opts = {}) {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  draw(g, w, h, makeRng(opts.seed ?? 1337));
  return canvasTexture(c, opts);
}

/** Per-pixel painter: fn(u, v, x, y) -> [r,g,b,a] in 0..1 (sRGB values). */
export function pixelTexture(w, h, fn, opts = {}) {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  const img = g.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const px = fn((x + 0.5) / w, (y + 0.5) / h, x, y);
      d[o] = Math.max(0, Math.min(255, px[0] * 255));
      d[o + 1] = Math.max(0, Math.min(255, px[1] * 255));
      d[o + 2] = Math.max(0, Math.min(255, px[2] * 255));
      d[o + 3] = px.length > 3 ? Math.max(0, Math.min(255, px[3] * 255)) : 255;
    }
  }
  g.putImageData(img, 0, 0);
  return canvasTexture(c, opts);
}

/**
 * Tileable fbm greyscale texture (R=G=B=noise). Handy as a roughness / dirt
 * mask. Returns a texture whose repeat is 1 across the surface by default.
 */
export function noiseTexture(size = 256, period = 8, octaves = 5, opts = {}) {
  return pixelTexture(
    size,
    size,
    (u, v) => {
      const n = tileFbm2(u * period, v * period, period, octaves) * 0.5 + 0.5;
      const c = Math.max(0, Math.min(1, n));
      return [c, c, c];
    },
    { srgb: false, ...opts }
  );
}

/**
 * Build a tangent-space normal map from a tileable height function
 * height(u, v) in [0,1]. strength ~ 1..6 for most surfaces.
 */
export function normalFromHeight(size, height, strength = 2, opts = {}) {
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) h[y * size + x] = height((x + 0.5) / size, (y + 0.5) / size);
  }
  const c = makeCanvas(size, size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size, xp = (x + 1) % size;
      const ym = (y - 1 + size) % size, yp = (y + 1) % size;
      const dx = (h[y * size + xp] - h[y * size + xm]) * strength * size * 0.5;
      const dy = (h[yp * size + x] - h[ym * size + x]) * strength * size * 0.5;
      const il = 1 / Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      d[o] = (-dx * il * 0.5 + 0.5) * 255;
      d[o + 1] = (dy * il * 0.5 + 0.5) * 255;
      d[o + 2] = (il * 0.5 + 0.5) * 255;
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return canvasTexture(c, { srgb: false, ...opts });
}

/** Float32 / Uint8 data texture. data length must be w*h*channels. */
export function dataTexture(w, h, data, opts = {}) {
  const channels = opts.channels ?? 4;
  let arr = data;
  if (!(data instanceof Uint8Array) && !(data instanceof Float32Array)) {
    arr = channels === 4 ? new Uint8Array(data) : new Uint8Array(data);
  }
  const t = new THREE.DataTexture(arr, w, h, channels === 4 ? THREE.RGBAFormat : THREE.RedFormat, THREE.UnsignedByteType);
  t.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = opts.wrap ?? THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = opts.mip === false ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = opts.mip !== false;
  t.anisotropy = opts.aniso ?? 4;
  t.needsUpdate = true;
  return t;
}

/** Cheap radial sprite (soft dot / streak / blob) for particles. */
export function blobTexture(size = 64, power = 2, opts = {}) {
  return pixelTexture(
    size,
    size,
    (u, v) => {
      const dx = (u - 0.5) * 2, dy = (v - 0.5) * 2;
      const r = Math.min(1, Math.hypot(dx, dy));
      const a = Math.pow(1 - r, power);
      return [1, 1, 1, a];
    },
    { srgb: false, wrap: THREE.ClampToEdgeWrapping, ...opts }
  );
}
