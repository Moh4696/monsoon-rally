// Sky: procedural dome + the scene used for the PMREM environment.
// Placeholder: gradient dome with a dusk/night switch. The sky agent replaces
// this with cloud layers, a western glow and a moon.

import * as THREE from 'three';

let mat, dome, envScene, envDome;

const vert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const frag = /* glsl */ `
  uniform float uNight;
  uniform vec3 uSunDir;
  varying vec3 vDir;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  void main() {
    vec3 d = normalize(vDir);
    float h = clamp(d.y, -1.0, 1.0);
    // dusk: grey-blue rain sky with a warm band low in the west
    vec3 duskZen = vec3(0.10, 0.14, 0.19);
    vec3 duskHor = vec3(0.30, 0.34, 0.38);
    vec3 duskWarm = vec3(0.95, 0.52, 0.28);
    vec3 nightZen = vec3(0.008, 0.012, 0.02);
    vec3 nightHor = vec3(0.03, 0.04, 0.06);
    float sun = pow(max(dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0), 3.0);
    vec3 dusk = mix(duskHor, duskZen, smoothstep(0.0, 0.6, h));
    dusk += duskWarm * sun * smoothstep(0.35, -0.05, h) * 0.55;
    vec3 night = mix(nightHor, nightZen, smoothstep(0.0, 0.6, h));
    vec3 col = mix(dusk, night, uNight);
    // cloud deck
    vec2 uv = d.xz / max(0.08, abs(d.y) + 0.12) * 1.4;
    float c = noise(uv) * 0.55 + noise(uv * 2.7 + 4.0) * 0.3 + noise(uv * 6.1) * 0.15;
    col *= mix(1.0, 0.55 + 0.75 * c, smoothstep(-0.05, 0.3, h));
    // below the horizon: dark wet ground so reflections do not glow
    col = mix(col, vec3(0.02, 0.025, 0.03) * (1.0 - 0.6 * uNight), smoothstep(0.02, -0.12, h));
    gl_FragColor = vec4(col, 1.0);
  }`;

function makeDome(radius) {
  const m = new THREE.ShaderMaterial({
    uniforms: {
      uNight: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-0.8, 0.08, -0.35).normalize() },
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

export function build(ctx) {
  dome = makeDome(2200);
  ctx.scene.add(dome);
  envScene = new THREE.Scene();
  envDome = makeDome(50);
  envScene.add(envDome);
  mat = dome.material;
  ctx.sky = {
    dome,
    envScene,
    envIntensity: 1,
    sunDir: mat.uniforms.uSunDir.value,
    setTime(t) {
      const n = t === 'night' ? 1 : 0;
      dome.material.uniforms.uNight.value = n;
      envDome.material.uniforms.uNight.value = n;
      ctx.sky.envIntensity = t === 'night' ? 0.35 : 1;
      ctx.environment.refresh();
    },
  };
  ctx.events.on('time', (t) => ctx.sky.setTime(t));
}

export function update(dt, ctx) {
  if (!dome) return;
  dome.position.copy(ctx.camera.position);
}
