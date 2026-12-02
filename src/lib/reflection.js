// Planar reflection for standing water.
//
// Puddles and the splash all sit at slightly different heights, so the pass
// mirrors the camera about ONE horizontal plane per frame: `planeY`, which the
// road module sets to the height of the water nearest the camera. Water close
// to that height gets a true mirror image of the car, lamps and trees; water at
// other heights fades back to the PMREM sky reflection (see
// applyPlanarReflection).
//
// Layer 1 is "never reflected": rain, particles and the water surface itself.

import * as THREE from 'three';
import { patchMaterial } from './materials.js';

export const LAYER_NO_REFLECT = 1;

export function createReflection(ctx, opts = {}) {
  const w = opts.width ?? 768, h = opts.height ?? 432;
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    samples: 0,
  });
  rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
  rt.texture.minFilter = THREE.LinearFilter;
  rt.texture.magFilter = THREE.LinearFilter;

  const vcam = new THREE.PerspectiveCamera();
  vcam.layers.set(0);
  const textureMatrix = new THREE.Matrix4();
  const plane = new THREE.Plane();
  const clip = new THREE.Vector4();
  const q = new THREE.Vector4();
  const n = new THREE.Vector3(0, 1, 0);
  const planePoint = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const view = new THREE.Vector3();
  const look = new THREE.Vector3();
  const target = new THREE.Vector3();
  const rot = new THREE.Matrix4();

  const state = {
    planeY: 0,
    enabled: true,
    valid: false,
    // render every Nth frame: the mirror image keeps the matrix it was rendered
    // with, so a one-frame-old reflection stays geometrically consistent
    interval: 1,
    frame: 0,
    strength: { value: 1 },
    texture: rt.texture,
    matrix: textureMatrix,
  };

  function render(force = false) {
    if (!state.enabled) {
      state.valid = false;
      return;
    }
    if (!force && state.interval > 1 && state.frame++ % state.interval !== 0 && state.valid) return;
    const camera = ctx.camera;
    camera.getWorldPosition(camPos);
    if (camPos.y < state.planeY + 0.02) return;
    planePoint.set(camPos.x, state.planeY, camPos.z);

    view.subVectors(planePoint, camPos).reflect(n).negate().add(planePoint);
    rot.extractRotation(camera.matrixWorld);
    look.set(0, 0, -1).applyMatrix4(rot).add(camPos);
    target.subVectors(planePoint, look).reflect(n).negate().add(planePoint);

    vcam.position.copy(view);
    vcam.up.set(0, 1, 0).applyMatrix4(rot).reflect(n);
    vcam.lookAt(target);
    vcam.near = camera.near;
    vcam.far = camera.far;
    vcam.updateMatrixWorld();
    vcam.projectionMatrix.copy(camera.projectionMatrix);

    textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    textureMatrix.multiply(vcam.projectionMatrix);
    textureMatrix.multiply(vcam.matrixWorldInverse);

    // oblique near plane so nothing below the water leaks into the mirror
    plane.setFromNormalAndCoplanarPoint(n, planePoint);
    plane.applyMatrix4(vcam.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = vcam.projectionMatrix;
    q.x = (Math.sign(clip.x) + pm.elements[8]) / pm.elements[0];
    q.y = (Math.sign(clip.y) + pm.elements[9]) / pm.elements[5];
    q.z = -1;
    q.w = (1 + pm.elements[10]) / pm.elements[14];
    clip.multiplyScalar(2 / clip.dot(q));
    pm.elements[2] = clip.x;
    pm.elements[6] = clip.y;
    pm.elements[10] = clip.z + 1 - 0.003;
    pm.elements[14] = clip.w;

    const r = ctx.renderer;
    const prevTarget = r.getRenderTarget();
    const prevXr = r.xr.enabled;
    r.xr.enabled = false;
    r.setRenderTarget(rt);
    r.clear();
    r.render(ctx.scene, vcam);
    r.setRenderTarget(prevTarget);
    r.xr.enabled = prevXr;
    state.valid = true;
  }

  return Object.assign(state, { render, target: rt });
}

/**
 * Patch a material so it adds the planar mirror image on top of its own
 * shading, weighted by a Fresnel term and by how close the fragment is to the
 * reflection plane (`uReflPlaneY`, set by the road module every frame).
 * opts.strength scales the mirror, opts.falloff is the height (m) over which
 * the mirror fades out for water at other heights.
 */
export function applyPlanarReflection(material, ctx, opts = {}) {
  const strength = opts.strength ?? 1;
  const falloff = opts.falloff ?? 0.35;
  const refl = ctx.reflection;
  patchMaterial(material, `planar-${strength}-${falloff}`, (shader) => {
    shader.uniforms.tRefl = { value: refl.texture };
    shader.uniforms.uReflMatrix = { value: refl.matrix };
    shader.uniforms.uReflStrength = refl.strength;
    shader.uniforms.uReflPlaneY = { value: 0 };
    material.userData.reflPlaneY = shader.uniforms.uReflPlaneY;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform mat4 uReflMatrix;
varying vec4 vReflCoord;
varying float vReflY;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
{
  vec4 wp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wp = instanceMatrix * wp;
  #endif
  wp = modelMatrix * wp;
  vReflY = wp.y;
  vReflCoord = uReflMatrix * wp;
}`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D tRefl;
uniform float uReflStrength;
uniform float uReflPlaneY;
varying vec4 vReflCoord;
varying float vReflY;`
      )
      .replace(
        '#include <opaque_fragment>',
        `{
  float reflK = uReflStrength * (1.0 - smoothstep(0.0, ${falloff.toFixed(3)}, abs(vReflY - uReflPlaneY)));
  if (reflK > 0.001) {
    vec3 refl = texture2DProj(tRefl, vReflCoord).rgb;
    float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 5.0);
    outgoingLight += refl * fres * reflK * ${strength.toFixed(3)};
  }
}
#include <opaque_fragment>`
      );
  });
  return material;
}
