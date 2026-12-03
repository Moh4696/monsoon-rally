// Weather: the dusk key light and its soft shadows, a cool hemisphere fill,
// height fog and rain haze baked into every material, valley mist, the rain
// (a camera-locked volume of instanced streaks that the headlamps and the light
// pod light up) and the splashes where the drops land.
//
// Everything animated here runs on ctx.clock.t, so freezeClock reproduces a
// frame exactly. Rain, mist and splashes live on LAYER_NO_REFLECT so the planar
// mirror pass skips them.

import * as THREE from 'three';
import { LAYER_NO_REFLECT } from '../lib/reflection.js';
import { CAR } from '../lib/carSpec.js';
import { makeRng, hash2 } from '../lib/rng.js';

const RAIN_COUNT = 12000;
const RAIN_BOX = 26;
const SPLASH_COUNT = 320;
const CROWN_COUNT = 160;
const SPLASH_RANGE = 34;
const PUFF_COUNT = 90;
const PUFF_BOX = 320;
const LAMPS = 6;

const NOISE = /* glsl */ `
  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm4(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
    return s;
  }`;

// Lamp lighting shared by the rain and the splashes: 2 headlamps + 4 pod lamps.
const LAMP_GLSL = /* glsl */ `
  uniform vec3 uLampPos[${LAMPS}];
  uniform vec3 uLampDir[${LAMPS}];
  uniform float uLampPow[${LAMPS}];
  uniform float uLampCos[${LAMPS}];
  float lampLight(vec3 p) {
    float s = 0.0;
    for (int i = 0; i < ${LAMPS}; i++) {
      vec3 v = p - uLampPos[i];
      float d2 = dot(v, v);
      float c = dot(v, uLampDir[i]) / max(sqrt(d2), 0.001);
      float cone = smoothstep(uLampCos[i], uLampCos[i] + 0.10, c);
      s += uLampPow[i] * cone / (1.5 + 0.05 * d2);
    }
    return s;
  }`;

let key, hemi, fog, rain, rainMat, rings, crowns, splashMat, crownMat, sheets, sheetMat, puffs, puffMat;
let splashAttr, splashRate, splashOff;
let proxies = [];
let night = false;
let fogBaseY = -4;
let mistBaseY = -7;
let lampGain = 0.15;

const lampU = {
  uLampPos: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
  uLampDir: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3(0, 0, -1)) },
  uLampPow: { value: new Array(LAMPS).fill(0) },
  uLampCos: { value: [0.87, 0.87, 0.94, 0.94, 0.94, 0.94] },
  uLampColor: { value: new THREE.Color().setRGB(1.0, 0.93, 0.8) },
};
const camU = { uCam: { value: new THREE.Vector3() }, uPix: { value: 0.001 } };
const timeU = { uTime: { value: 0 } };

const v2 = new THREE.Vector2();
const v3 = new THREE.Vector3();
const v3b = new THREE.Vector3();
const fwd = new THREE.Vector3();

const mod = (a, n) => ((a % n) + n) % n;

/**
 * Height fog for every material: the fog depth handed to the fragment shader is
 * the real distance times an exponential-height integral, so the haze pools in
 * the valleys and thins out on the ridge. Only the two fog chunks change and no
 * new varying is introduced, so any material that includes them still compiles.
 */
function patchFogChunks(baseY, falloff, mixK) {
  const C = THREE.ShaderChunk;
  if (C.__monsoonHeightFog) return;
  C.__monsoonHeightFog = true;
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  {
    float fogL = length( mvPosition.xyz );
    vec3 fogWP = mvPosition.xyz * mat3( viewMatrix ) + cameraPosition;
    float fogH0 = max( cameraPosition.y - ( ${baseY.toFixed(2)} ), 0.0 );
    float fogT = clamp( ${falloff.toFixed(4)} * ( fogWP.y - cameraPosition.y ), -6.0, 6.0 );
    float fogInt = abs( fogT ) > 0.001 ? ( 1.0 - exp( - fogT ) ) / fogT : 1.0;
    float fogH = clamp( exp( - ${falloff.toFixed(4)} * fogH0 ) * fogInt, 0.0, 4.0 );
    vFogDepth = fogL * ( ${(1 - mixK).toFixed(3)} + ${mixK.toFixed(3)} * fogH );
  }
#endif`;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
}

function stageMinY(stage) {
  try {
    let mn = Infinity;
    const p = {};
    for (let s = stage.sMin; s <= stage.sMax; s += 20) {
      stage.sample(s, p);
      if (p.y < mn) mn = p.y;
    }
    return Number.isFinite(mn) ? mn : 0;
  } catch (e) {
    return 0;
  }
}

function groundY(ctx, x, z) {
  const h = ctx.heightAt ? ctx.heightAt(x, z) : 0;
  return Number.isFinite(h) ? h : 0;
}

function quadGeometry(count, seedFn) {
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.attributes.position = quad.attributes.position;
  geo.attributes.uv = quad.attributes.uv;
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) seeds[i] = seedFn();
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.instanceCount = count;
  return geo;
}

export function build(ctx) {
  const scene = ctx.scene;
  const rng = makeRng(4242);

  // --- fog: rain haze everywhere, pooled in the valleys by the height term ---
  const roadMin = stageMinY(ctx.stage);
  fogBaseY = roadMin - 3;
  mistBaseY = roadMin - 2;
  patchFogChunks(fogBaseY, 0.07, 0.7);
  fog = new THREE.FogExp2(0x000000, 0.0028);
  scene.fog = fog;

  // --- key light: low western sky, soft shadows that follow the car ---
  key = new THREE.DirectionalLight(0xffffff, 4.2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 260;
  const sc = key.shadow.camera;
  sc.left = -40;
  sc.right = 40;
  sc.top = 40;
  sc.bottom = -40;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.05;
  key.shadow.radius = 2.5;
  scene.add(key);
  scene.add(key.target);

  hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1.5);
  scene.add(hemi);

  // --- night stand-in lamps, only used when lights.js is not in the scene ---
  const mkProxy = (intensity, angle, penumbra) => {
    const s = new THREE.SpotLight(0xfff0d6, intensity, 80, angle, penumbra, 2);
    s.castShadow = false;
    s.visible = false;
    scene.add(s);
    scene.add(s.target);
    proxies.push(s);
    return s;
  };
  mkProxy(220, 0.55, 0.7);
  mkProxy(220, 0.55, 0.7);
  mkProxy(360, 0.42, 0.6);

  // --- rain: a camera-locked volume of instanced streaks ---
  const rainGeo = quadGeometry(RAIN_COUNT, () => rng.next());
  rainMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeU.uTime,
      uCam: camU.uCam,
      uPix: camU.uPix,
      uBox: { value: RAIN_BOX },
      uColor: { value: new THREE.Color().setRGB(0.62, 0.68, 0.74) },
      uOpacity: { value: 0.32 },
      ...lampU,
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime, uBox, uPix;
      uniform vec3 uCam;
      varying float vA;
      varying float vLit;
      varying vec2 vUv;
      ${LAMP_GLSL}
      void main() {
        vUv = uv;
        float speed = 9.5 + aSeed.w * 4.5;
        vec3 fall = normalize(vec3(0.13, -1.0, 0.05));
        vec3 p = aSeed.xyz * uBox + fall * (uTime * speed);
        vec3 c = uCam + vec3(0.0, uBox * 0.18, 0.0);
        p = mod(p - c, uBox) - uBox * 0.5 + c;
        vec3 toCam = uCam - p;
        float dist = length(toCam);
        vec3 side = normalize(cross(fall, toCam / max(dist, 0.001)));
        float len = (0.36 + aSeed.w * 0.42) * min(1.0, dist * 0.2);
        float w = 0.006 + 0.007 * fract(aSeed.w * 7.31);
        float wEff = max(w, uPix * dist * 1.25);
        vec3 wp = p + fall * (position.y * len) + side * (position.x * wEff);
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        vA = smoothstep(1.2, 4.5, dist) * (1.0 - smoothstep(uBox * 0.36, uBox * 0.5, dist)) * (w / wEff);
        vLit = min(lampLight(p), 1.2);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uLampColor;
      uniform float uOpacity;
      varying float vA;
      varying float vLit;
      varying vec2 vUv;
      void main() {
        float across = 1.0 - abs(vUv.x - 0.5) * 2.0;
        float along = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
        float a = across * along * vA;
        gl_FragColor = vec4(uColor + uLampColor * vLit, clamp(a * (uOpacity + vLit * 0.75), 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  rain = new THREE.Mesh(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.layers.set(LAYER_NO_REFLECT);
  rain.renderOrder = 20;
  scene.add(rain);

  // --- splashes: rings on the ground and a small crown, placed around the camera ---
  const mkSplash = (count, mat) => {
    const geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index;
    geo.attributes.position = quad.attributes.position;
    geo.attributes.uv = quad.attributes.uv;
    geo.setAttribute('aSplash', splashAttr);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) seeds[i] = rng.next();
    geo.setAttribute('aSSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    geo.instanceCount = count;
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.layers.set(LAYER_NO_REFLECT);
    m.renderOrder = 4;
    scene.add(m);
    return m;
  };
  splashAttr = new THREE.InstancedBufferAttribute(new Float32Array(SPLASH_COUNT * 4), 4);
  splashAttr.setUsage(THREE.DynamicDrawUsage);
  splashRate = new Float32Array(SPLASH_COUNT);
  splashOff = new Float32Array(SPLASH_COUNT);
  for (let i = 0; i < SPLASH_COUNT; i++) {
    splashRate[i] = 1.5 + rng.next() * 1.6;
    splashOff[i] = rng.next();
  }
  const splashUniforms = () => ({
    uCam: camU.uCam,
    uPix: camU.uPix,
    uColor: { value: new THREE.Color().setRGB(0.72, 0.77, 0.82) },
    uOpacity: { value: 0.5 },
    ...lampU,
  });
  splashMat = new THREE.ShaderMaterial({
    uniforms: splashUniforms(),
    vertexShader: /* glsl */ `
      attribute vec4 aSplash;
      attribute float aSSeed;
      uniform vec3 uCam;
      uniform float uPix;
      varying vec2 vUv;
      varying float vPh;
      varying float vFade;
      varying float vLit;
      ${LAMP_GLSL}
      void main() {
        vUv = uv;
        vPh = aSplash.w;
        vec3 c = aSplash.xyz;
        float dist = length(c - uCam);
        float size = (0.10 + 0.13 * aSSeed) * (1.0 + dist * 0.05) * (0.3 + 0.7 * vPh);
        float px = size / max(uPix * dist, 1e-5);
        size = max(size, 3.2 * uPix * dist);
        vFade = smoothstep(1.2, 3.5, px) * (1.0 - smoothstep(13.0, 17.0, dist)) * smoothstep(0.4, 1.3, dist);
        vLit = min(lampLight(c + vec3(0.0, 0.05, 0.0)), 1.4);
        vec3 wp = c + vec3(position.x, 0.0, position.y) * size;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uLampColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying float vPh;
      varying float vFade;
      varying float vLit;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float ring = smoothstep(0.55, 0.80, r) * (1.0 - smoothstep(0.84, 1.0, r));
        float inner = (1.0 - smoothstep(0.0, 0.6, r)) * 0.4 * (1.0 - vPh);
        float a = (ring + inner) * pow(1.0 - vPh, 1.2) * vFade;
        gl_FragColor = vec4(uColor + uLampColor * vLit, clamp(a * (uOpacity + vLit * 0.5), 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  crownMat = new THREE.ShaderMaterial({
    uniforms: splashUniforms(),
    vertexShader: /* glsl */ `
      attribute vec4 aSplash;
      attribute float aSSeed;
      uniform vec3 uCam;
      varying vec2 vUv;
      varying float vPh;
      varying float vLit;
      varying float vFade;
      ${LAMP_GLSL}
      void main() {
        vUv = uv;
        vPh = aSplash.w;
        vec3 c = aSplash.xyz;
        float dist = length(c - uCam);
        float grow = 0.35 + 0.65 * min(vPh * 2.6, 1.0);
        float w = (0.022 + 0.022 * aSSeed) * (1.0 + dist * 0.035) * grow;
        float hgt = (0.032 + 0.03 * fract(aSSeed * 5.7)) * (1.0 + dist * 0.03) * grow;
        vFade = (1.0 - smoothstep(8.0, 13.0, dist)) * smoothstep(1.0, 2.2, dist);
        vLit = min(lampLight(c + vec3(0.0, 0.05, 0.0)), 1.4);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += vec2(position.x * w, (position.y + 0.5) * hgt);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uLampColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying float vPh;
      varying float vLit;
      varying float vFade;
      void main() {
        float a = (1.0 - abs(vUv.x - 0.5) * 2.0) * smoothstep(0.0, 0.2, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
        a *= clamp(1.0 - vPh * 2.6, 0.0, 1.0) * vFade;
        gl_FragColor = vec4(uColor + uLampColor * vLit, clamp(a * (uOpacity + vLit * 0.5), 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  rings = mkSplash(SPLASH_COUNT, splashMat);
  crowns = mkSplash(CROWN_COUNT, crownMat);

  // --- valley mist: flat sheets of low cloud plus soft puffs ---
  {
    const SIZE = 900;
    const ys = [0, 5, 11];
    const pos = [];
    const idx = [];
    ys.forEach((y, li) => {
      const b = li * 4;
      pos.push(-SIZE / 2, y, -SIZE / 2, SIZE / 2, y, -SIZE / 2, SIZE / 2, y, SIZE / 2, -SIZE / 2, y, SIZE / 2);
      idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    sheetMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: timeU.uTime,
        uCam: camU.uCam,
        uMistY: { value: mistBaseY },
        uColor: { value: new THREE.Color().setRGB(0.42, 0.46, 0.5) },
        uOpacity: { value: 0.34 },
      },
      vertexShader: /* glsl */ `
        uniform float uMistY;
        varying vec3 vW;
        void main() {
          vec3 p = vec3(position.x, position.y + uMistY, position.z);
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vW = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uCam;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec3 vW;
        ${NOISE}
        void main() {
          vec2 p = vW.xz * 0.011 + vec2(uTime * 0.010, uTime * 0.004) + vW.y * 0.37;
          float n = fbm4(p) * 0.7 + fbm4(p * 3.1 + 11.0) * 0.3;
          float a = smoothstep(0.18, 0.8, n);
          float r = length(vW.xz - uCam.xz);
          a *= 1.0 - smoothstep(230.0, 430.0, r);
          a *= smoothstep(8.0, 30.0, r);
          a *= smoothstep(1.0, 6.0, abs(uCam.y - vW.y));
          // mist is a volume, not a floor: seen from above the sheet has to thin
          // out, or it reads as a white lake in the valley
          vec3 toSheet = normalize(vW - uCam);
          a *= 1.0 - 0.8 * smoothstep(0.12, 0.5, abs(toSheet.y));
          gl_FragColor = vec4(uColor, a * uOpacity);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    sheets = new THREE.Mesh(geo, sheetMat);
    sheets.frustumCulled = false;
    sheets.layers.set(LAYER_NO_REFLECT);
    sheets.renderOrder = 5;
    scene.add(sheets);
  }
  {
    const geo = quadGeometry(PUFF_COUNT, () => rng.next());
    puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: timeU.uTime,
        uCam: camU.uCam,
        uBox: { value: PUFF_BOX },
        uMistY: { value: mistBaseY },
        uColor: { value: new THREE.Color().setRGB(0.42, 0.46, 0.5) },
        uOpacity: { value: 0.3 },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime, uBox, uMistY;
        uniform vec3 uCam;
        varying vec2 vUv;
        varying float vA;
        varying float vSeed;
        void main() {
          vUv = uv;
          vSeed = aSeed.w;
          vec3 p = vec3(aSeed.x, 0.0, aSeed.z) * uBox;
          p.x += uTime * 0.9;
          p.z += uTime * 0.35;
          p.xz = mod(p.xz - uCam.xz, uBox) - uBox * 0.5 + uCam.xz;
          p.y = uMistY + aSeed.y * 16.0 - 1.0;
          float size = 60.0 + aSeed.w * 70.0;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float dist = length(mv.xyz);
          mv.xy += position.xy * vec2(size, size * 0.30);
          vA = smoothstep(22.0, 62.0, dist) * (1.0 - smoothstep(uBox * 0.34, uBox * 0.5, dist));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying float vA;
        varying float vSeed;
        ${NOISE}
        void main() {
          vec2 q = vUv - 0.5;
          float r = length(q) * 2.0;
          float fall = 1.0 - smoothstep(0.10, 1.0, r);
          float n = fbm4(vUv * vec2(4.0, 1.6) + vSeed * 20.0 + vec2(uTime * 0.02, 0.0));
          float a = fall * fall * smoothstep(0.20, 0.66, n + fall * 0.5) * vA;
          gl_FragColor = vec4(uColor, a * uOpacity);
        }`,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    puffs = new THREE.Mesh(geo, puffMat);
    puffs.frustumCulled = false;
    puffs.layers.set(LAYER_NO_REFLECT);
    puffs.renderOrder = 6;
    scene.add(puffs);
  }

  ctx.weather = {
    key,
    hemi,
    fog,
    rain,
    mist: { sheets, puffs, baseY: mistBaseY },
    setTime(t) {
      night = t === 'night';
      key.intensity = night ? 0.95 : 3.1;
      key.color.setRGB(night ? 0.24 : 1.0, night ? 0.33 : 0.62, night ? 0.5 : 0.38);
      key.castShadow = !night;
      hemi.intensity = night ? 1.6 : 1.95;
      hemi.color.setRGB(night ? 0.16 : 0.36, night ? 0.21 : 0.45, night ? 0.32 : 0.56);
      hemi.groundColor.setRGB(night ? 0.03 : 0.06, night ? 0.035 : 0.045, night ? 0.05 : 0.035);
      fog.color.setRGB(night ? 0.036 : 0.2, night ? 0.046 : 0.23, night ? 0.066 : 0.26);
      fog.density = night ? 0.0036 : 0.0028;
      rainMat.uniforms.uColor.value.setRGB(night ? 0.2 : 0.62, night ? 0.25 : 0.68, night ? 0.33 : 0.74);
      rainMat.uniforms.uOpacity.value = night ? 0.2 : 0.32;
      for (const m of [splashMat, crownMat]) {
        m.uniforms.uColor.value.setRGB(night ? 0.2 : 0.72, night ? 0.25 : 0.77, night ? 0.33 : 0.82);
      }
      splashMat.uniforms.uOpacity.value = night ? 0.28 : 0.62;
      crownMat.uniforms.uOpacity.value = night ? 0.2 : 0.4;
      for (const m of [sheetMat, puffMat]) {
        m.uniforms.uColor.value.setRGB(night ? 0.05 : 0.5, night ? 0.065 : 0.54, night ? 0.09 : 0.58);
      }
      sheetMat.uniforms.uOpacity.value = night ? 0.42 : 0.46;
      puffMat.uniforms.uOpacity.value = night ? 0.45 : 0.8;
      lampGain = night ? 1 : 0.05;
      if (ctx.sky && ctx.sky.setHaze) ctx.sky.setHaze(fog.color);
    },
  };
  ctx.events.on('time', (t) => ctx.weather.setTime(t));
}

/** Lamp positions and beam directions in world space, from the car transform. */
function updateLamps(ctx) {
  const car = ctx.car;
  const root = car.root;
  const on = car.lightsOn !== false;
  const pod = on && (car.lightPod || ctx.settings.lightPod);
  const gain = lampGain;
  const put = (i, x, y, z, power) => {
    v3.set(x, y, z).applyQuaternion(root.quaternion).add(root.position);
    lampU.uLampPos.value[i].copy(v3);
    v3b.set(0, -0.05, -1).normalize().applyQuaternion(root.quaternion);
    lampU.uLampDir.value[i].copy(v3b);
    lampU.uLampPow.value[i] = power * gain;
  };
  const hl = CAR.headlamp;
  put(0, -hl.x, hl.y, hl.z - 0.02, on ? 4.5 : 0);
  put(1, hl.x, hl.y, hl.z - 0.02, on ? 4.5 : 0);
  const lp = CAR.lightPod;
  for (let i = 0; i < 4; i++) put(2 + i, (i - 1.5) * lp.spacing, lp.y, lp.z - 0.04, pod ? 5 : 0);

  // stand-in lamps for scenes without lights.js (the weather lookdev)
  const own = !ctx.modules || !ctx.modules.lights;
  fwd.set(0, -0.05, -1).normalize().applyQuaternion(root.quaternion);
  for (let i = 0; i < proxies.length; i++) {
    const s = proxies[i];
    s.visible = own && night;
    if (!s.visible) continue;
    const src = lampU.uLampPos.value[i < 2 ? i : 2];
    s.position.copy(src);
    s.target.position.copy(src).addScaledVector(fwd, 20);
    s.target.updateMatrixWorld();
  }
}

function updateSplashes(ctx) {
  const t = ctx.clock.t;
  const cam = ctx.camera.position;
  const arr = splashAttr.array;
  for (let i = 0; i < SPLASH_COUNT; i++) {
    const u = t * splashRate[i] + splashOff[i];
    const cyc = Math.floor(u);
    const x = mod(hash2(i, cyc, 11) * SPLASH_RANGE - cam.x, SPLASH_RANGE) - SPLASH_RANGE * 0.5 + cam.x;
    const z = mod(hash2(i, cyc, 23) * SPLASH_RANGE - cam.z, SPLASH_RANGE) - SPLASH_RANGE * 0.5 + cam.z;
    arr[i * 4] = x;
    arr[i * 4 + 1] = groundY(ctx, x, z) + 0.012;
    arr[i * 4 + 2] = z;
    arr[i * 4 + 3] = u - cyc;
  }
  splashAttr.needsUpdate = true;
}

export function update(dt, ctx) {
  if (!rain) return;
  const cam = ctx.camera;
  timeU.uTime.value = ctx.clock.t;
  camU.uCam.value.copy(cam.position);
  ctx.renderer.getDrawingBufferSize(v2);
  camU.uPix.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, v2.y);

  updateLamps(ctx);
  updateSplashes(ctx);

  sheets.position.set(cam.position.x, 0, cam.position.z);
  sheets.updateMatrixWorld();

  // keep the shadow frustum on the car, leading it a little along its heading
  const sun = ctx.sky ? ctx.sky.sunDir : v3.set(0.836, 0.259, -0.483).normalize();
  const car = ctx.car;
  fwd.set(0, 0, -1).applyQuaternion(car.root.quaternion);
  const lead = Math.min(18, Math.abs(car.speed || 0) * 0.6);
  key.target.position.copy(car.root.position).addScaledVector(fwd, lead);
  key.position.copy(key.target.position).addScaledVector(sun, 120);
  key.target.updateMatrixWorld();
}
