// Lookdev pad: the wet gravel apron every asset is judged on when the game is
// opened with ?lookdev=<asset>. Laterite gravel with two ruts, loose stones and
// standing water that mirrors the asset through the planar reflection pass.

import * as THREE from 'three';
import { pixelTexture, normalFromHeight } from './canvasTex.js';
import { tileFbm2, smoothstep, clamp } from './noise.js';
import { applyWetness, patchMaterial } from './materials.js';
import { applyPlanarReflection, LAYER_NO_REFLECT } from './reflection.js';
import { makeRng } from './rng.js';

/**
 * Dusk light rig for lookdev scenes that do not include the weather module
 * (which owns the real lights). Same values as the game's dusk: a warm low key
 * from the west with soft shadows, a cool hemisphere fill and rain haze.
 */
export function createLookdevLights(ctx) {
  const key = new THREE.DirectionalLight(0xffb48a, 2.4);
  key.position.set(-34, 14, -16);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera;
  sc.left = -22;
  sc.right = 22;
  sc.top = 22;
  sc.bottom = -22;
  sc.near = 1;
  sc.far = 120;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.04;
  const hemi = new THREE.HemisphereLight(0x8fa4b4, 0x2a2118, 0.9);
  const fog = new THREE.FogExp2(0x2a3438, 0.0042);
  ctx.scene.add(key, key.target, hemi);
  ctx.scene.fog = fog;
  const setTime = (t) => {
    const night = t === 'night';
    key.intensity = night ? 0.06 : 2.4;
    key.color.set(night ? 0x7f93b0 : 0xffb48a);
    hemi.intensity = night ? 0.05 : 0.9;
    fog.color.set(night ? 0x06090c : 0x2a3438);
    fog.density = night ? 0.0052 : 0.0042;
  };
  ctx.events.on('time', setTime);
  setTime(ctx.settings.time);
  return { key, hemi, fog, setTime };
}

export function createLookdevPad(ctx) {
  const SIZE = 60;
  const group = new THREE.Group();
  group.name = 'lookdev-pad';

  // --- gravel (tiles every 6 m) ---
  const gravelAlbedo = pixelTexture(
    512,
    512,
    (u, v) => {
      const n = tileFbm2(u * 6, v * 6, 6, 5) * 0.5 + 0.5;
      const f = tileFbm2(u * 40, v * 40, 40, 3) * 0.5 + 0.5;
      return [0.4 + n * 0.17 + f * 0.09, 0.19 + n * 0.09 + f * 0.05, 0.125 + n * 0.05 + f * 0.03];
    },
    { repeat: [10, 10], aniso: 16 }
  );
  {
    // loose stones, drawn with the 2D canvas API (fast)
    const g = gravelAlbedo.image.getContext('2d');
    const rng = makeRng(77);
    for (let i = 0; i < 900; i++) {
      const x = rng.next() * 512, y = rng.next() * 512;
      const r = 1.5 + rng.next() * rng.next() * 9;
      const tone = 0.35 + rng.next() * 0.45;
      g.fillStyle = `rgb(${(150 * tone) | 0},${(132 * tone) | 0},${(120 * tone) | 0})`;
      const rot = rng.next() * 3.14;
      const squash = 0.6 + rng.next() * 0.4;
      for (const [ox, oy] of [[0, 0], [512, 0], [-512, 0], [0, 512], [0, -512]]) {
        g.beginPath();
        g.ellipse(x + ox, y + oy, r, r * squash, rot, 0, 6.2832);
        g.fill();
      }
    }
    gravelAlbedo.needsUpdate = true;
  }
  const gravelNormal = normalFromHeight(
    512,
    (u, v) => tileFbm2(u * 24, v * 24, 24, 4) * 0.5 + 0.5,
    3.4,
    { repeat: [10, 10], aniso: 16 }
  );
  const gravelMat = new THREE.MeshStandardMaterial({
    map: gravelAlbedo,
    normalMap: gravelNormal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.92,
    metalness: 0,
  });
  applyWetness(gravelMat, { amount: 0.8, darken: 0.6, gloss: 0.16 });
  // two darker, wetter wheel ruts along Z at x = +-0.75 m
  patchMaterial(gravelMat, 'pad-ruts', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
{
  float padRut = exp(-pow((abs(vWetWorldPos.x) - 0.75) / 0.36, 2.0));
  diffuseColor.rgb *= 1.0 - padRut * 0.32;
}`
    );
  });
  const padGeo = new THREE.PlaneGeometry(SIZE, SIZE, 1, 1);
  padGeo.rotateX(-Math.PI / 2);
  const pad = new THREE.Mesh(padGeo, gravelMat);
  pad.receiveShadow = true;
  group.add(pad);

  // --- standing water ---
  const mask = pixelTexture(
    1024,
    1024,
    (u, v) => {
      const x = (u - 0.5) * SIZE, z = (v - 0.5) * SIZE;
      const n = tileFbm2(u * 5 + 3.3, v * 5 - 1.2, 5, 4) * 0.5 + 0.5;
      const n2 = tileFbm2(u * 3 + 9.1, v * 3 + 2.2, 3, 3) * 0.5 + 0.5;
      const rut = Math.exp(-Math.pow((Math.abs(x) - 0.75) / 0.42, 2));
      // a deliberate puddle beside the car for the hero shot, plus rut water
      const hero = Math.exp(-(Math.pow((x + 2.7) / 2.3, 2) + Math.pow((z + 1.0) / 3.6, 2)));
      // alphaMap samples the green channel, so the mask goes in RGB
      const k = clamp(smoothstep(0.62, 0.8, n * 0.7 + rut * (0.1 + 0.5 * n2)) * 0.9 + hero * 1.2, 0, 1);
      return [k, k, k, 1];
    },
    { srgb: false, wrap: THREE.ClampToEdgeWrapping }
  );
  const ripple = normalFromHeight(
    256,
    (u, v) => tileFbm2(u * 16, v * 16, 16, 3) * 0.5 + 0.5,
    1.2,
    { repeat: [24, 24] }
  );
  const waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x0b0f12,
    roughness: 0.04,
    metalness: 0,
    transparent: true,
    alphaMap: mask,
    depthWrite: false,
    envMapIntensity: 0.9,
    normalMap: ripple,
    normalScale: new THREE.Vector2(0.12, 0.12),
  });
  applyPlanarReflection(waterMat, ctx, { strength: 1, falloff: 0.6 });
  const water = new THREE.Mesh(padGeo, waterMat);
  water.position.y = 0.006;
  water.layers.set(LAYER_NO_REFLECT);
  water.renderOrder = 2;
  group.add(water);

  return {
    group,
    size: SIZE,
    update(dt, c) {
      const t = c.clock.t;
      ripple.offset.set(t * 0.05, t * 0.031);
      if (waterMat.userData.reflPlaneY) waterMat.userData.reflPlaneY.value = c.reflection.planeY;
    },
  };
}
