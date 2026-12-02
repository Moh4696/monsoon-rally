// Weather: rain, mist, the dusk key light and the night lamps' fill.
// Placeholder: camera-locked instanced rain streaks, exponential fog, one
// shadow-casting directional light that follows the car, a hemisphere fill.

import * as THREE from 'three';
import { LAYER_NO_REFLECT } from '../lib/reflection.js';

let rain, rainMat, key, hemi, fog;

export function build(ctx) {
  const scene = ctx.scene;

  // --- fog ---
  fog = new THREE.FogExp2(0x2a3438, 0.0042);
  scene.fog = fog;

  // --- key light: low western sky, soft shadows that follow the car ---
  key = new THREE.DirectionalLight(0xffb48a, 2.4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 220;
  const sc = key.shadow.camera;
  sc.left = -45;
  sc.right = 45;
  sc.top = 45;
  sc.bottom = -45;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.04;
  scene.add(key);
  scene.add(key.target);

  hemi = new THREE.HemisphereLight(0x8fa4b4, 0x2a2118, 0.9);
  scene.add(hemi);

  // --- rain: a camera-locked volume of instanced streaks ---
  const COUNT = 5000;
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.attributes.position = quad.attributes.position;
  geo.attributes.uv = quad.attributes.uv;
  const seeds = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT * 4; i++) seeds[i] = Math.random();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.instanceCount = COUNT;
  rainMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: 26 },
      uColor: { value: new THREE.Color(0.62, 0.68, 0.74) },
      uOpacity: { value: 0.3 },
      uLight: { value: new THREE.Vector3() },
      uLightPow: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime, uBox;
      uniform vec3 uCam;
      varying float vA;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        float speed = 9.0 + aSeed.w * 5.0;
        vec3 p = vec3(aSeed.x, aSeed.y, aSeed.z) * uBox;
        p.y -= uTime * speed;
        p.x += uTime * 1.6; // wind
        p = mod(p - uCam, uBox) - uBox * 0.5 + uCam;
        p.y = mod(p.y, uBox) + uCam.y - uBox * 0.45;
        vec3 toCam = normalize(uCam - p);
        vec3 dir = normalize(vec3(0.16, -1.0, 0.0));
        vec3 side = normalize(cross(dir, toCam));
        float len = 0.34 + aSeed.w * 0.3;
        vec3 wp = p + dir * (position.y * len) + side * (position.x * 0.012);
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        float d = length(mv.xyz);
        vA = smoothstep(0.6, 2.5, d) * (1.0 - smoothstep(uBox * 0.35, uBox * 0.5, d));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vA;
      varying vec2 vUv;
      void main() {
        float a = (1.0 - abs(vUv.x - 0.5) * 2.0) * smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.6, vUv.y);
        gl_FragColor = vec4(uColor, a * vA * uOpacity);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
  rain = new THREE.Mesh(geo, rainMat);
  rain.frustumCulled = false;
  rain.layers.set(LAYER_NO_REFLECT);
  rain.renderOrder = 20;
  scene.add(rain);

  ctx.weather = {
    key,
    hemi,
    fog,
    rain,
    setTime(t) {
      const night = t === 'night';
      key.intensity = night ? 0.06 : 2.4;
      key.color.set(night ? 0x7f93b0 : 0xffb48a);
      hemi.intensity = night ? 0.05 : 0.9;
      fog.color.set(night ? 0x06090c : 0x2a3438);
      fog.density = night ? 0.0052 : 0.0042;
      rainMat.uniforms.uColor.value.set(night ? 0.5 : 0.62, night ? 0.56 : 0.68, night ? 0.66 : 0.74);
      rainMat.uniforms.uOpacity.value = night ? 0.18 : 0.3;
    },
  };
  ctx.events.on('time', (t) => ctx.weather.setTime(t));
}

export function update(dt, ctx) {
  if (!rain) return;
  const t = ctx.clock.t;
  rainMat.uniforms.uTime.value = t;
  rainMat.uniforms.uCam.value.copy(ctx.camera.position);
  // keep the shadow frustum centred on the car
  const car = ctx.car.pos;
  const sun = ctx.sky ? ctx.sky.sunDir : new THREE.Vector3(-0.8, 0.3, -0.35);
  key.target.position.copy(car);
  key.position.copy(car).addScaledVector(sun, 90);
  key.target.updateMatrixWorld();
}
