// Post stack: N8AO ambient occlusion, bloom, ACES tone mapping, FXAA, then a
// final pass with vignette and film grain. The composer works in linear HDR
// (half float) until OutputPass, so lamps and wet highlights can bloom without
// clipping first.

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { N8AOPass } from 'n8ao';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.34 },
    uGrain: { value: 0.035 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    varying vec2 vUv;
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 q = vUv - 0.5;
      float v = smoothstep(0.85, 0.25, length(q * vec2(1.0, 0.82)));
      c.rgb *= mix(1.0 - uVignette, 1.0, v);
      float g = hash(gl_FragCoord.xy + fract(uTime) * 517.0) - 0.5;
      c.rgb += g * uGrain * (1.0 - 0.6 * dot(c.rgb, vec3(0.333)));
      gl_FragColor = c;
    }`,
};

let composer, n8ao, bloom, grade, fxaa, output;

export function build(ctx) {
  const r = ctx.renderer;
  const size = new THREE.Vector2();
  r.getDrawingBufferSize(size);

  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    samples: 0,
  });
  composer = new EffectComposer(r, target);
  composer.setPixelRatio(1);
  composer.setSize(size.x, size.y);

  // N8AOPass renders the scene itself (N8AOPostPass is for the pmndrs composer).
  n8ao = new N8AOPass(ctx.scene, ctx.camera, size.x, size.y);
  n8ao.configuration.aoRadius = 1.1;
  n8ao.configuration.distanceFalloff = 0.8;
  n8ao.configuration.intensity = 2.4;
  n8ao.configuration.aoSamples = 12;
  n8ao.configuration.denoiseSamples = 4;
  n8ao.configuration.denoiseRadius = 8;
  n8ao.configuration.halfRes = true;
  n8ao.configuration.depthAwareUpsampling = true;
  n8ao.configuration.gammaCorrection = false; // OutputPass does the tone map + sRGB
  n8ao.configuration.color = new THREE.Color(0.02, 0.03, 0.04);
  composer.addPass(n8ao);

  bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.3, 0.7, 1.35);
  // Firefly clamp. The stock high-pass hands the blur whatever luminance it
  // finds, so one mirror-like pixel of the low sun (hundreds of nits) becomes a
  // ball of light. Clamping the high-pass input keeps lamps and wet highlights
  // glowing and stops a single specular from swallowing the frame.
  bloom.highPassUniforms.uClamp = { value: 2.4 };
  bloom.materialHighPassFilter.fragmentShader = /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 defaultColor;
    uniform float defaultOpacity;
    uniform float luminosityThreshold;
    uniform float smoothWidth;
    uniform float uClamp;
    varying vec2 vUv;
    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      float v = luminance(texel.xyz);
      texel.rgb *= v > uClamp ? uClamp / v : 1.0;
      v = min(v, uClamp);
      vec4 outputColor = vec4(defaultColor.rgb, defaultOpacity);
      float alpha = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v);
      gl_FragColor = mix(outputColor, texel, alpha);
    }`;
  bloom.materialHighPassFilter.needsUpdate = true;
  composer.addPass(bloom);

  output = new OutputPass();
  composer.addPass(output);

  fxaa = new ShaderPass(FXAAShader);
  fxaa.material.uniforms.resolution.value.set(1 / size.x, 1 / size.y);
  composer.addPass(fxaa);

  grade = new ShaderPass(GradeShader);
  composer.addPass(grade);

  ctx.post = { composer, n8ao, bloom, fxaa, grade, output };
  ctx.events.on('resize', ({ w, h, dpr }) => {
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    composer.setSize(bw, bh);
    fxaa.material.uniforms.resolution.value.set(1 / bw, 1 / bh);
  });
  ctx.events.on('time', (t) => {
    // dusk is exposed a touch brighter; night leans on the lamps
    r.toneMappingExposure = t === 'night' ? 1.15 : 1.0;
    bloom.strength = t === 'night' ? 0.48 : 0.3;
    n8ao.configuration.intensity = t === 'night' ? 2.0 : 2.4;
  });
}

export function update(dt, ctx) {
  if (!composer) return;
  if (ctx.noPost) {
    ctx.renderer.setRenderTarget(null);
    ctx.renderer.render(ctx.scene, ctx.camera);
    return;
  }
  grade.uniforms.uTime.value = ctx.clock.t;
  n8ao.camera = ctx.camera;
  composer.render(dt);
}
