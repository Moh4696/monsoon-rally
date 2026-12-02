// Sky: a procedural dome with a layered rain cloud deck, a warm glow low in the
// west at dusk and a dark overcast sky at night, plus the scene the PMREM
// environment is built from (the same dome over a dark wet ground hemisphere),
// so paint, glass and puddles have something real to reflect.

import * as THREE from 'three';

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
  float fbm5(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
    return s;
  }
  float fbm3(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.11 + vec2(5.3, 21.7); a *= 0.5; }
    return s;
  }`;

const vert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const frag = /* glsl */ `
  uniform float uNight;
  uniform float uTime;
  uniform float uEnv;
  uniform vec3 uSunDir;
  uniform vec3 uHaze;
  varying vec3 vDir;
  ${NOISE}
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    float hc = clamp(h, 0.0, 1.0);
    vec2 dH = normalize(d.xz + vec2(1e-5, 0.0));
    vec2 sH = normalize(uSunDir.xz);
    float az = dot(dH, sH);
    // a broad warm arc along the western horizon with a brighter core
    float lobe = pow(max(0.5 + 0.5 * az, 0.0), 2.0);
    float core = pow(max(az, 0.0), 12.0);

    // --- clear-air gradient under the deck ---
    vec3 zen = mix(vec3(0.070, 0.100, 0.145), vec3(0.0040, 0.0060, 0.0110), uNight);
    vec3 mid = mix(vec3(0.150, 0.190, 0.235), vec3(0.0110, 0.0160, 0.0260), uNight);
    vec3 hor = mix(vec3(0.250, 0.285, 0.320), vec3(0.0200, 0.0280, 0.0400), uNight);
    vec3 col = mix(hor, mid, smoothstep(0.0, 0.26, hc));
    col = mix(col, zen, smoothstep(0.18, 0.80, hc));

    // --- cloud deck: a slow high layer and faster low scud ---
    float t = uTime * (1.0 - uEnv);
    vec2 uvA = d.xz / (hc + 0.15);
    vec2 uvB = d.xz / (hc + 0.32);
    float a = fbm5(uvA * 0.8 + vec2(t * 0.010, t * 0.004));
    float b = fbm3(uvB * 2.2 + vec2(-t * 0.028, t * 0.012) + 7.3);
    float dens = a * 0.68 + b * 0.32;
    float cover = smoothstep(0.36, 0.62, dens);
    float thick = smoothstep(0.50, 0.78, dens);

    vec3 cLight = mix(vec3(0.275, 0.305, 0.340), vec3(0.0170, 0.0230, 0.0330), uNight);
    vec3 cDark = mix(vec3(0.062, 0.075, 0.098), vec3(0.0035, 0.0050, 0.0085), uNight);
    vec3 cloud = mix(cLight, cDark, thick);
    // dusk: the cloud bases catch the last warm light on the sun side
    cloud += vec3(1.0, 0.50, 0.22) * lobe * 0.30 * (1.0 - thick * 0.7) * exp(-hc * 3.5) * (1.0 - uNight);
    // night: a moon behind the deck keeps the structure readable
    vec3 mDir = normalize(vec3(0.62, 0.36, 0.40));
    float mDot = max(dot(d, mDir), 0.0);
    float moon = pow(mDot, 26.0) * 0.060 + pow(mDot, 4.0) * 0.012;
    cloud += vec3(0.55, 0.66, 0.85) * moon * (1.0 - thick * 0.6) * uNight;
    col += vec3(0.55, 0.66, 0.85) * moon * 0.5 * (1.0 - cover) * uNight;

    float horizonFade = smoothstep(0.0, 0.10, hc);
    col = mix(col, cloud, cover * mix(0.35, 1.0, horizonFade));

    // --- warm glow in the gaps low in the west ---
    vec3 warm = mix(vec3(1.0, 0.38, 0.13), vec3(1.0, 0.55, 0.24), core);
    col += warm * (0.50 * lobe + 0.55 * core) * exp(-hc * 5.0) * (1.0 - 0.60 * cover) * 0.85 * (1.0 - uNight);

    // --- rain haze hugging the horizon, matched to the fog colour away from the
    //     sun and warmed up toward it ---
    vec3 hazeCol = mix(uHaze, vec3(0.62, 0.30, 0.14), lobe * 0.90 * (1.0 - uNight));
    col = mix(col, hazeCol, exp(-hc * 15.0) * 0.86);

    // --- below the horizon: haze for the visible dome, dark wet ground for the
    //     environment dome so reflections do not glow from underneath ---
    vec3 ground = mix(hazeCol, vec3(0.028, 0.033, 0.038) * (1.0 - 0.6 * uNight), uEnv);
    col = mix(col, ground, smoothstep(0.02, -0.07, h));

    col *= mix(1.0, 0.85, uEnv);
    gl_FragColor = vec4(col, 1.0);
  }`;

function makeDome(radius, env) {
  const m = new THREE.ShaderMaterial({
    uniforms: {
      uNight: { value: 0 },
      uTime: { value: 0 },
      uEnv: { value: env ? 1 : 0 },
      uSunDir: { value: new THREE.Vector3(0.836, 0.259, -0.483).normalize() },
      uHaze: { value: new THREE.Color().setRGB(0.2, 0.23, 0.26) },
    },
    vertexShader: vert,
    fragmentShader: frag,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), m);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

let dome, envScene, envDome;

export function build(ctx) {
  dome = makeDome(2200, false);
  ctx.scene.add(dome);
  envScene = new THREE.Scene();
  envDome = makeDome(50, true);
  envScene.add(envDome);

  ctx.sky = {
    dome,
    envScene,
    envIntensity: 1,
    sunDir: dome.material.uniforms.uSunDir.value,
    /** Match the horizon haze (and so the fog) to a colour; weather.js drives it. */
    setHaze(color) {
      dome.material.uniforms.uHaze.value.copy(color);
      envDome.material.uniforms.uHaze.value.copy(color);
    },
    setTime(t) {
      const n = t === 'night' ? 1 : 0;
      dome.material.uniforms.uNight.value = n;
      envDome.material.uniforms.uNight.value = n;
      ctx.sky.envIntensity = t === 'night' ? 1.0 : 0.9;
      ctx.environment.refresh();
    },
  };
  ctx.events.on('time', (t) => ctx.sky.setTime(t));
}

export function update(dt, ctx) {
  if (!dome) return;
  dome.position.copy(ctx.camera.position);
  dome.material.uniforms.uTime.value = ctx.clock.t;
}
