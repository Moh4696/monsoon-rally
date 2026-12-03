// Cameras: chase, bonnet, cockpit, bumper, plus the slow "photo" orbit that
// takes over when the car has been stopped for four seconds.
//
// ctx.settings.camera holds the mode. A debug view (ctx.debugView = {pos,
// target, fov}) overrides everything, which is how the named screenshots are
// framed.

import * as THREE from 'three';
import { CAR } from './lib/carSpec.js';
import { idleFor } from './input.js';

const MODES = ['chase', 'bonnet', 'cockpit', 'bumper'];
const cam = new THREE.PerspectiveCamera();
const pos = new THREE.Vector3();
const look = new THREE.Vector3();
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const carUp = new THREE.Vector3(0, 1, 0);
const hv = new THREE.Vector3();
const hd = new THREE.Vector3();
const worldUp = new THREE.Vector3(0, 1, 0);
let chasePos = new THREE.Vector3();
let chaseLook = new THREE.Vector3();
let chaseInit = false;
let chaseHeading = 0;
let orbitAngle = 0.6;
let photoActive = false;
let shake = 0;

export function build(ctx) {
  ctx.camera = ctx.camera || cam;
  ctx.events.on('action', (a) => {
    if (a !== 'camera') return;
    const i = MODES.indexOf(ctx.settings.camera);
    ctx.settings.camera = MODES[(i + 1) % MODES.length];
    photoActive = false;
    ctx.events.emit('camera', ctx.settings.camera);
  });
}

function carBasis(ctx) {
  const q = ctx.car.quat;
  tmp.set(1, 0, 0).applyQuaternion(q); // right
  tmp2.set(0, 0, -1).applyQuaternion(q); // forward
  return { right: tmp, fwd: tmp2, up: carUp.set(0, 1, 0).applyQuaternion(q) };
}

export function update(dt, ctx) {
  const c = ctx.camera;
  const car = ctx.car;

  // --- debug view override ---
  if (ctx.debugView) {
    const v = ctx.debugView;
    c.fov = v.fov ?? 50;
    c.position.copy(v.pos);
    if (v.roll) c.up.set(Math.sin(v.roll), Math.cos(v.roll), 0).applyQuaternion(v.quat || new THREE.Quaternion());
    else c.up.set(0, 1, 0);
    c.lookAt(v.target);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    ctx.cameraShake = 0;
    return;
  }

  // --- photo orbit when parked ---
  const st = ctx.game ? ctx.game.state : 'running';
  const stopped = Math.abs(car.speed) < 0.4 && ctx.clock.t - (ctx.lastInputTime ?? 0) > 4 && st !== 'countdown';
  if (stopped && ctx.settings.camera !== 'photo') {
    photoActive = true;
    ctx.events.emit('camera', 'photo');
  } else if (photoActive && !stopped) {
    photoActive = false;
    ctx.events.emit('camera', ctx.settings.camera);
  }

  const mode = photoActive ? 'photo' : ctx.settings.camera;
  ctx.cameraMode = mode;
  const b = carBasis(ctx);
  const speedK = Math.min(1, Math.abs(car.speed) / 45);

  if (mode === 'chase') {
    // Follow the car's heading with a little lag, so the car rotates in frame
    // through corners instead of the camera being bolted to its tail.
    hv.set(b.fwd.x, 0, b.fwd.z);
    if (hv.lengthSq() < 1e-6) hv.set(0, 0, -1);
    hv.normalize();
    const wantH = Math.atan2(hv.z, hv.x);
    if (!chaseInit) chaseHeading = wantH;
    let dh = wantH - chaseHeading;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    chaseHeading += dh * (1 - Math.exp(-dt * 4.2));
    hd.set(Math.cos(chaseHeading), 0, Math.sin(chaseHeading));
    // close and low, the way a rally game frames the car: a distant high camera
    // makes the same scene read as a tech demo
    const dist = 4.5 + speedK * 1.2;
    const height = 1.5 + speedK * 0.25;
    pos.copy(car.pos).addScaledVector(hd, -dist).addScaledVector(worldUp, height);
    look.copy(car.pos).addScaledVector(hd, 2.8).addScaledVector(worldUp, 0.75);
    if (!chaseInit) {
      chasePos.copy(pos);
      chaseLook.copy(look);
      chaseInit = true;
    }
    const k = 1 - Math.exp(-dt * 9);
    const kl = 1 - Math.exp(-dt * 12);
    chasePos.lerp(pos, k);
    chaseLook.lerp(look, kl);
    // keep the follow camera out of the hillside
    const g = ctx.heightAt(chasePos.x, chasePos.z) + 0.7;
    if (chasePos.y < g) chasePos.y = g;
    c.position.copy(chasePos);
    c.up.set(0, 1, 0);
    c.lookAt(chaseLook);
    c.fov = 52 + speedK * 12;
  } else if (mode === 'photo') {
    orbitAngle += dt * 0.11;
    pos.copy(car.pos).addScaledVector(b.fwd, Math.cos(orbitAngle) * 5.6).addScaledVector(b.right, Math.sin(orbitAngle) * 5.6);
    pos.y = car.pos.y + 1.25;
    const g = ctx.heightAt(pos.x, pos.z) + 0.5;
    if (pos.y < g) pos.y = g;
    c.position.copy(pos);
    c.up.set(0, 1, 0);
    look.copy(car.pos).addScaledVector(worldUp, 0.55);
    c.lookAt(look);
    c.fov = 38;
    chaseInit = false;
  } else {
    // in-car views ride on the body
    const local = mode === 'bonnet' ? CAR.bonnetCam : mode === 'bumper' ? CAR.bumperCam : CAR.driverEye;
    pos.set(local.x, local.y, local.z).applyQuaternion(car.quat).add(car.pos);
    const pitch = mode === 'cockpit' ? -0.045 : mode === 'bonnet' ? -0.07 : -0.02;
    tmp.copy(pos).addScaledVector(b.fwd, 10).addScaledVector(b.up, 10 * pitch);
    c.position.copy(pos);
    c.up.copy(b.up);
    c.lookAt(tmp);
    c.fov = mode === 'cockpit' ? 62 : mode === 'bonnet' ? 60 : 68;
    chaseInit = false;
  }

  // a little road shake through the body at speed on rough ground
  const rough = (car.wheels[0].slip + car.wheels[1].slip + car.wheels[2].slip + car.wheels[3].slip) * 0.25;
  shake = Math.min(1, rough * 0.6 + speedK * 0.15);
  if (shake > 0.01 && mode !== 'photo') {
    const t = ctx.clock.t * 37;
    c.position.x += Math.sin(t * 1.3) * 0.006 * shake;
    c.position.y += Math.sin(t * 1.7 + 1) * 0.008 * shake;
  }
  ctx.cameraShake = shake;
  c.updateProjectionMatrix();
  c.updateMatrixWorld();
}
