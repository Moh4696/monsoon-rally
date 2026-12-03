// Shared material helpers.
//
// The whole world is wet. Rather than every module inventing its own wetness,
// `applyWetness` patches a standard/physical material so that water darkens the
// albedo and tightens the specular wherever it would sit: up-facing surfaces,
// in the low spots of a noise mask. One global uniform drives all of them, so
// the look can be tuned from one place.

import * as THREE from 'three';
import { noiseTexture, normalFromHeight } from './canvasTex.js';
import { tileFbm2 } from './noise.js';

/**
 * Chain shader patches on a material. Several helpers (wetness, planar
 * reflection, ...) can then be applied to the same material without the last
 * one winning. `fn(shader)` mutates the shader object.
 */
export function patchMaterial(material, key, fn) {
  const list = material.userData.__patches || (material.userData.__patches = []);
  list.push({ key, fn });
  material.onBeforeCompile = (shader, renderer) => {
    for (const p of list) p.fn(shader, renderer);
  };
  material.customProgramCacheKey = () => list.map((p) => p.key).join('|');
  material.needsUpdate = true;
  return material;
}

export function createMaterials(ctx) {
  const wet = { value: 1 };
  const tex = {
    noise: noiseTexture(256, 8, 5, { aniso: 4 }),
    noiseFine: noiseTexture(256, 32, 4, { aniso: 4 }),
    grit: normalFromHeight(
      256,
      (u, v) => tileFbm2(u * 24, v * 24, 24, 4) * 0.5 + 0.5,
      1.6,
      { aniso: 4 }
    ),
  };
  const uniforms = {
    uWet: wet,
    uWetNoise: { value: tex.noise },
  };
  return { wet, tex, uniforms };
}

/**
 * Patch a MeshStandardMaterial / MeshPhysicalMaterial so it reads as wet.
 * opts.amount: 0..1 how much water sits on this material (default 0.7)
 * opts.darken: albedo multiplier when fully wet (default 0.55)
 * opts.gloss: roughness when fully wet (default 0.1)
 * opts.up: 0..1 how much the effect depends on the surface facing up (default 1)
 * opts.farRough: minimum roughness beyond opts.farNear metres, reached at
 *   opts.farFar. A wet surface seen from far away is a broad sheen, not a
 *   mirror: without this a low sun turns the far hillside into a field of
 *   white sparks and one huge grazing highlight.
 */
export function applyWetness(material, opts = {}) {
  const amount = { value: opts.amount ?? 0.7 };
  const darken = opts.darken ?? 0.55;
  const gloss = opts.gloss ?? 0.1;
  const up = opts.up ?? 1;
  const farRough = opts.farRough ?? null;
  const farNear = opts.farNear ?? 45;
  const farFar = opts.farFar ?? 220;
  material.userData.wet = { amount, darken, gloss, up };
  const farChunk =
    farRough == null
      ? ''
      : `
  roughnessFactor = mix(roughnessFactor, max(roughnessFactor, ${farRough.toFixed(3)}), smoothstep(${farNear.toFixed(1)}, ${farFar.toFixed(1)}, length(vViewPosition)));`;
  patchMaterial(material, `wet-${darken}-${gloss}-${up}-${farRough}-${farNear}-${farFar}`, (shader) => {
    shader.uniforms.uWet = shared.uWet;
    shader.uniforms.uWetNoise = shared.uWetNoise;
    shader.uniforms.uWetAmount = amount;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWetWorldPos;
varying vec3 vWetWorldNormal;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
{
  vec4 wetWP = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wetWP = instanceMatrix * wetWP;
  #endif
  wetWP = modelMatrix * wetWP;
  vWetWorldPos = wetWP.xyz;
  vWetWorldNormal = normalize(inverseTransformDirection(transformedNormal, viewMatrix));
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWet;
uniform float uWetAmount;
uniform sampler2D uWetNoise;
varying vec3 vWetWorldPos;
varying vec3 vWetWorldNormal;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
{
  float wetUp = mix(1.0, smoothstep(-0.15, 0.55, normalize(vWetWorldNormal).y), ${up.toFixed(3)});
  vec2 wetUv = vWetWorldPos.xz * 0.11;
  float wetN = texture2D(uWetNoise, wetUv).r * 0.6 + texture2D(uWetNoise, wetUv * 3.7).r * 0.4;
  float wetK = clamp(uWet * uWetAmount * wetUp * smoothstep(0.18, 0.62, wetN + uWetAmount * 0.45), 0.0, 1.0);
  diffuseColor.rgb *= mix(1.0, ${darken.toFixed(3)}, wetK);
  roughnessFactor = mix(roughnessFactor, min(roughnessFactor, ${gloss.toFixed(3)}), wetK);${farChunk}
}`
      );
  });
  return material;
}

const shared = { uWet: { value: 1 }, uWetNoise: { value: null } };

/** Wire the shared wetness uniforms. Called once by main.js. */
export function initMaterials(mats) {
  shared.uWet = mats.uniforms.uWet;
  shared.uWetNoise = mats.uniforms.uWetNoise;
  mats.applyWetness = applyWetness;
  return mats;
}
