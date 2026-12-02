// Varuna S16 wheels, tyres, brakes and suspension.
//
// Each wheel follows the physics state: the hub group sits at
// ctx.car.wheels[i].local, a steer group takes steerAngle, and a spin group
// takes -spinAngle. Geometry is built with outboard = +X and mirrored for the
// left-hand side, so the spin and steer conventions in AGENTS.md hold for all
// four wheels.
//
// The tyre has real tread depth: the carcass is a profile swept round the
// wheel and the tread band is displaced by a block pattern with two
// circumferential grooves and staggered lateral grooves.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR, WHEELS } from '../lib/carSpec.js';
import { applyWetness, patchMaterial } from '../lib/materials.js';
import { paintTexture, normalFromHeight } from '../lib/canvasTex.js';
import { tileFbm2 } from '../lib/noise.js';

const R = CAR.wheelRadius;
const HW = CAR.tyreWidth / 2;
const R_RIM = 0.196;

// tyre profile: [x, radius] from the inner bead round the tread to the outer bead
const PROFILE = (() => {
  const pts = [];
  const bead = 0.212;
  const side = [
    [-HW, bead],
    [-HW - 0.003, bead + 0.03],
    [-HW + 0.002, 0.268],
    [-HW + 0.008, 0.296],
    [-HW + 0.018, 0.311],
  ];
  for (const p of side) pts.push(p);
  const treadN = 26;
  for (let i = 0; i <= treadN; i++) {
    const t = i / treadN;
    const x = -HW + 0.024 + t * (CAR.tyreWidth - 0.048);
    const edge = Math.abs(t - 0.5) * 2;
    pts.push([x, R - 0.006 * edge * edge]);
  }
  for (const p of side.slice().reverse()) pts.push([-p[0], p[1]]);
  return pts;
})();

/** Groove mask 0..1 at an angle and lateral position: 1 is a groove. */
function groove(a, x) {
  const lat = Math.abs(x);
  if (lat > HW - 0.02) return 0;
  let d = 0;
  // two circumferential grooves
  if (Math.abs(lat - 0.03) < 0.0055) d = 1;
  // staggered lateral grooves, angled like a chevron
  const n = 26;
  const band = lat < 0.03 ? 0 : 1;
  const ph = (a / (Math.PI * 2)) * n + band * 0.5 + (lat > 0.03 ? (lat - 0.03) * 6 : 0);
  const f = ph - Math.floor(ph);
  if (f < 0.26) d = 1;
  return d;
}

function buildTyre() {
  const seg = 144;
  const np = PROFILE.length;
  const pos = new Float32Array((seg + 1) * np * 3);
  const uv = new Float32Array((seg + 1) * np * 2);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    for (let j = 0; j < np; j++) {
      const [x, r0] = PROFILE[j];
      const depth = 0.015 * groove(a, x);
      const r = r0 - depth;
      const k = i * np + j;
      pos[k * 3] = x;
      pos[k * 3 + 1] = Math.cos(a) * r;
      pos[k * 3 + 2] = Math.sin(a) * r;
      uv[k * 2] = i / seg;
      uv[k * 2 + 1] = j / (np - 1);
    }
  }
  const idx = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < np - 1; j++) {
      const a = i * np + j, b = a + 1, c = a + np, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildRim() {
  const parts = [];
  // barrel and outer lip
  const prof = [
    [HW - 0.005, R_RIM + 0.02],
    [HW - 0.002, R_RIM + 0.012],
    [HW - 0.012, R_RIM],
    [HW - 0.03, R_RIM - 0.012],
    [-HW + 0.03, R_RIM - 0.012],
    [-HW + 0.012, R_RIM],
    [-HW + 0.002, R_RIM + 0.012],
    [-HW + 0.005, R_RIM + 0.02],
  ].map(([x, r]) => new THREE.Vector2(r, x));
  const barrel = new THREE.LatheGeometry(prof, 40);
  barrel.rotateZ(Math.PI / 2);
  parts.push(barrel);
  // face: six spokes from the hub to the lip
  const faceX = HW - 0.03;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spoke = new THREE.BoxGeometry(0.03, R_RIM - 0.05, 0.05);
    spoke.translate(0, (R_RIM + 0.05) / 2 - 0.01, 0);
    spoke.rotateX(a);
    spoke.translate(faceX, 0, 0);
    parts.push(spoke);
    const gusset = new THREE.BoxGeometry(0.018, 0.05, 0.03);
    gusset.translate(0.012, R_RIM - 0.04, 0);
    gusset.rotateX(a + Math.PI / 6);
    gusset.translate(faceX, 0, 0);
    parts.push(gusset);
  }
  // hub face and centre cap
  const hub = new THREE.CylinderGeometry(0.075, 0.085, 0.03, 20);
  hub.rotateZ(Math.PI / 2);
  hub.translate(faceX + 0.005, 0, 0);
  parts.push(hub);
  const cap = new THREE.CylinderGeometry(0.032, 0.036, 0.02, 16);
  cap.rotateZ(Math.PI / 2);
  cap.translate(faceX + 0.025, 0, 0);
  parts.push(cap);
  // four wheel nuts
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const nut = new THREE.CylinderGeometry(0.011, 0.011, 0.02, 6);
    nut.rotateZ(Math.PI / 2);
    nut.translate(faceX + 0.022, Math.cos(a) * 0.055, Math.sin(a) * 0.055);
    parts.push(nut);
  }
  return mergeGeometries(parts.map((p) => p.toNonIndexed()));
}

function buildDisc() {
  const g = new THREE.CylinderGeometry(0.15, 0.15, 0.022, 32);
  g.rotateZ(Math.PI / 2);
  g.translate(HW - 0.085, 0, 0);
  return g;
}

function buildCaliper() {
  const parts = [];
  const body = new THREE.BoxGeometry(0.06, 0.09, 0.13);
  body.translate(HW - 0.085, 0.1, 0.05);
  parts.push(body);
  const bridge = new THREE.BoxGeometry(0.05, 0.05, 0.09);
  bridge.translate(HW - 0.085, 0.14, 0.02);
  parts.push(bridge);
  return mergeGeometries(parts);
}

function mirrorX(g) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, -p.getX(i));
  const idx = g.index;
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1);
      idx.setX(i, b);
      idx.setX(i + 1, a);
    }
  } else {
    // non-indexed: swap two vertices of every triangle
    for (let i = 0; i < p.count; i += 3) {
      for (const name of Object.keys(g.attributes)) {
        const at = g.attributes[name];
        const n = at.itemSize;
        for (let k = 0; k < n; k++) {
          const va = at.array[i * n + k], vb = at.array[(i + 1) * n + k];
          at.array[i * n + k] = vb;
          at.array[(i + 1) * n + k] = va;
        }
      }
    }
  }
  g.computeVertexNormals();
  return g;
}

let mudU = { value: 0 };
function mudPatch(mat, ctx, amount) {
  patchMaterial(mat, 'wheel-mud', (shader) => {
    shader.uniforms.uMud = mudU;
    shader.uniforms.uMudNoise = { value: ctx.mats.tex.noise };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWheelPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWheelPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uMud;\nuniform sampler2D uMudNoise;\nvarying vec3 vWheelPos;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
{
  float wN = texture2D(uMudNoise, vWheelPos.yz * 2.4).r * 0.6 + texture2D(uMudNoise, vWheelPos.yz * 7.0).r * 0.4;
  float wR = length(vWheelPos.yz) / ${R.toFixed(3)};
  float wK = clamp(uMud * ${amount.toFixed(2)} * (0.35 + 0.65 * smoothstep(0.7, 1.0, wR)) * smoothstep(0.2, 0.7, wN + uMud * 0.5), 0.0, 1.0);
  vec3 wCol = vec3(0.2, 0.11, 0.068) * (0.7 + 0.6 * wN);
  diffuseColor.rgb = mix(diffuseColor.rgb, wCol, wK);
  wheelMud = wK;
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.95, wheelMud);`
      )
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nfloat wheelMud = 0.0;');
  });
  return mat;
}

let wheels = [];

export function build(ctx) {
  const tyreTex = paintTexture(
    1024,
    256,
    (g, W, H) => {
      g.fillStyle = '#131415';
      g.fillRect(0, 0, W, H);
      // sidewall lettering (invented maker and pattern), repeated round the tyre
      g.fillStyle = '#55585a';
      g.font = '700 26px system-ui, Helvetica, Arial, sans-serif';
      g.textBaseline = 'middle';
      for (let i = 0; i < 4; i++) {
        const x = (i + 0.1) * (W / 4);
        g.fillText('VARUNA  GRAVEL  RALLY  205/65 R15', x, H * 0.1);
        g.fillText('VARUNA  GRAVEL  RALLY  205/65 R15', x, H * 0.9);
      }
      // a raised ring on each sidewall
      g.strokeStyle = '#2a2c2d';
      g.lineWidth = 3;
      for (const y of [0.05, 0.16, 0.84, 0.95]) {
        g.beginPath();
        g.moveTo(0, H * y);
        g.lineTo(W, H * y);
        g.stroke();
      }
    },
    { aniso: 8 }
  );
  const tyreN = normalFromHeight(256, (u, v) => tileFbm2(u * 24, v * 24, 24, 3) * 0.5 + 0.5, 1.2, { aniso: 4 });

  const tyreMat = mudPatch(
    new THREE.MeshStandardMaterial({ map: tyreTex, normalMap: tyreN, normalScale: new THREE.Vector2(0.4, 0.4), color: 0xffffff, roughness: 0.84, metalness: 0 }),
    ctx,
    1.0
  );
  applyWetness(tyreMat, { amount: 0.6, darken: 0.8, gloss: 0.25, up: 0.3 });
  const rimMat = mudPatch(new THREE.MeshStandardMaterial({ color: 0xd9d5c9, roughness: 0.38, metalness: 0.35 }), ctx, 0.8);
  applyWetness(rimMat, { amount: 0.5, darken: 0.85, gloss: 0.12, up: 0.3 });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x6a6d70, roughness: 0.35, metalness: 0.9, emissive: 0xff4a12, emissiveIntensity: 0 });
  const calMat = new THREE.MeshStandardMaterial({ color: 0xe09a1c, roughness: 0.45, metalness: 0.4 });
  applyWetness(calMat, { amount: 0.4 });
  const strutMat = new THREE.MeshStandardMaterial({ color: 0x1c1f21, roughness: 0.5, metalness: 0.6 });
  const springMat = new THREE.MeshStandardMaterial({ color: 0x0f6f72, roughness: 0.4, metalness: 0.5 });
  applyWetness(strutMat, { amount: 0.5 });
  applyWetness(springMat, { amount: 0.4 });

  const tyreGeo = buildTyre();
  const rimGeo = buildRim();
  const discGeo = buildDisc();
  const calGeo = buildCaliper();
  // one unit-length strut and spring, scaled every frame
  const strutGeo = new THREE.CylinderGeometry(0.024, 0.028, 1, 10);
  strutGeo.translate(0, 0.5, 0);
  const springGeo = (() => {
    const pts = [];
    const turns = 6, n = 90;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const a = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * 0.055, t, Math.sin(a) * 0.055));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 120, 0.009, 6, false);
  })();
  const armGeo = new THREE.BoxGeometry(1, 0.035, 0.07);
  armGeo.translate(0.5, 0, 0);

  wheels = [];
  for (let i = 0; i < 4; i++) {
    const W = WHEELS[i];
    const side = W.side;
    const hub = new THREE.Group();
    const steer = new THREE.Group();
    const spin = new THREE.Group();
    const tyre = new THREE.Mesh(side > 0 ? tyreGeo : mirrorX(tyreGeo.clone()), tyreMat);
    const rim = new THREE.Mesh(side > 0 ? rimGeo : mirrorX(rimGeo.clone()), rimMat);
    const disc = new THREE.Mesh(side > 0 ? discGeo : mirrorX(discGeo.clone()), discMat.clone());
    const cal = new THREE.Mesh(side > 0 ? calGeo : mirrorX(calGeo.clone()), calMat);
    tyre.castShadow = rim.castShadow = true;
    tyre.receiveShadow = rim.receiveShadow = true;
    spin.add(tyre, rim, disc);
    steer.add(spin, cal);
    hub.add(steer);
    ctx.car.root.add(hub);

    // suspension in car space: strut and spring from the hub up to the strut top
    const strut = new THREE.Mesh(strutGeo, strutMat);
    const spring = new THREE.Mesh(springGeo, springMat);
    const arm = new THREE.Mesh(armGeo, strutMat);
    const upright = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.22, 0.09), strutMat);
    strut.castShadow = spring.castShadow = true;
    ctx.car.root.add(strut, spring, arm, upright);
    wheels.push({ hub, steer, spin, disc, strut, spring, arm, upright, W });
  }
  ctx.car.wheelMeshes = wheels;
  ctx.car.wheelMud = mudU;
}

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
export function update(dt, ctx) {
  mudU.value = ctx.car.mud;
  for (let i = 0; i < 4; i++) {
    const w = ctx.car.wheels[i];
    const g = wheels[i];
    g.hub.position.copy(w.local);
    g.steer.rotation.y = w.steerAngle;
    g.spin.rotation.x = -w.spinAngle;
    // the disc glows faintly after heavy braking
    g.disc.material.emissiveIntensity = w.brakeHeat * w.brakeHeat * 0.55;

    // strut and spring: from the hub (w.local) up to the strut top
    const top = v1.set(g.W.x * 0.96, CAR.strutTopY, g.W.z);
    const hubP = v2.copy(w.local);
    const len = Math.max(0.08, top.y - hubP.y);
    g.strut.position.copy(hubP);
    g.strut.scale.set(1, len, 1);
    g.spring.position.copy(hubP);
    g.spring.scale.set(1, len * 0.82, 1);
    // lower arm: from the chassis pick-up out to the hub
    const inner = v1.set(g.W.side * 0.3, 0.3, g.W.z);
    g.arm.position.copy(inner);
    g.arm.scale.x = Math.abs(hubP.x - inner.x);
    g.arm.rotation.y = g.W.side > 0 ? 0 : Math.PI;
    g.arm.rotation.z = Math.atan2(hubP.y - 0.06 - inner.y, Math.abs(hubP.x - inner.x)) * (g.W.side > 0 ? 1 : -1);
    g.upright.position.set(hubP.x - g.W.side * 0.06, hubP.y + 0.03, hubP.z);
  }
}
