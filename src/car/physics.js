// Varuna S16 physics: arcade-sim on wet gravel.
//
// Rigid body (position, orientation, linear and angular velocity) with four
// raycast wheels. Each wheel solves its suspension length against the ground,
// produces a spring/damper normal force, and then a tyre force from the
// contact-patch velocity: a gravel slip-angle curve laterally and a friction
// circle longitudinally. Weight transfer, wheelspin, lock-up and the handbrake
// all fall out of that. Trees, walls, the shed and the gate are resolved
// against the collider registry and are never passed through.
//
// Frame: see lib/carSpec.js (forward = -Z, right = +X). `steerAngle` is a
// rotation about +Y, so a negative value points the front wheels right.

import * as THREE from 'three';
import { CAR, WHEELS } from '../lib/carSpec.js';

const G = 9.81;
const MASS = CAR.mass;
const INERTIA = new THREE.Vector3(1450, 1650, 460); // pitch (X), yaw (Y), roll (Z)
const CG = CAR.cgHeight;
const SUB = 1 / 120;
const R = CAR.wheelRadius;

// drivetrain: total ratios (gear x final drive), wheel radius 0.32 m
const GEARS = [14.5, 10.0, 7.6, 6.3, 5.4];
const REVERSE = 13.0;
const TORQUE = [
  [900, 130],
  [2500, 200],
  [4500, 232],
  [6000, 214],
  [7200, 186],
  [8000, 120],
];
const IDLE = 950;
const LIMIT = 7200;
const EFF = 0.9;
const SPLIT_FRONT = 0.35; // AWD, rear biased
const BRAKE_FRONT = 5200; // N per wheel at full pedal
const BRAKE_REAR = 3000;
const DRAG = 0.9; // 0.5 * rho * CdA

const MU = { road: 0.92, puddle: 0.72, shoulder: 0.8, verge: 0.68, tea: 0.5, water: 0.55 };
// Rolling drag through mud, grass and water, N per (m/s) per wheel. It is
// capped as a fraction of the wheel load (DRAG_CAP) so that leaving the road
// never stops the car faster than the tyres can on the road.
const DRAGK = { road: 0, puddle: 14, shoulder: 18, verge: 85, tea: 210, water: 60 };
const DRAG_CAP = { puddle: 0.08, shoulder: 0.08, verge: 0.15, tea: 0.15, water: 0.25 };
// suspension bump stop (per wheel)
const BUMP_ZONE = 0.045; // m of travel before the stop takes over
const BUMP_K = 1.1e7; // N/m^2, progressive
const BUMP_C = 5200; // extra damping inside the stop, N s/m

// collision sample spheres around the body, car space (x, z)
const HULL = [
  [-0.8, -1.9], [0.8, -1.9], [-0.8, 1.85], [0.8, 1.85],
  [0, -2.0], [0, 1.95], [-0.84, -0.6], [0.84, -0.6], [-0.84, 0.6], [0.84, 0.6],
];
const HULL_R = 0.34;
const HULL_Y = 0.55;
// Collision response against stone, timber and bark. The car is not a rubber
// ball: it does not bounce back off a wall, the wall grabs the bodywork.
const SKIN = 0.03; // a hull point this close to a collider counts as touching
const MU_WALL = 0.85; // Coulomb friction along the wall, on the normal impulse
const RESTITUTION = 0.05; // only for a real hit; resting contact is dead
const SCRAPE = 9; // 1/s: exponential loss of along-wall speed while scraping
const SCRAPE_MAX = 38; // m/s^2 cap on that loss
const TOUCH_HOLD = 0.06; // s the scrape keeps acting after the last touch
// body points that must not sink into the ground (sill and roof corners)
const BODY_PTS = [
  [-0.8, 0.26, -1.95], [0.8, 0.26, -1.95], [-0.8, 0.26, 1.9], [0.8, 0.26, 1.9],
  [-0.7, 1.36, -0.4], [0.7, 1.36, -0.4], [-0.7, 1.36, 1.2], [0.7, 1.36, 1.2],
];

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
const right = new THREE.Vector3(), up = new THREE.Vector3(), fwd = new THREE.Vector3();
const F = new THREE.Vector3(), T = new THREE.Vector3();
const cg = new THREE.Vector3();
const rel = new THREE.Vector3(), mount = new THREE.Vector3(), wc = new THREE.Vector3();
const nrm = new THREE.Vector3(), wf = new THREE.Vector3(), wr = new THREE.Vector3();
const vc = new THREE.Vector3(), rc = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const S = {}, S2 = {};
const hit = {};
const prevCg = new THREE.Vector3();
const nearBuf = [];
const lastN = new THREE.Vector3(1, 0, 0);
let gear = 1;
let shiftTimer = 0;
let rpm = IDLE;
let steerAngle = 0;
let touchHold = 0;
let stats = null;

function engineTorque(r) {
  if (r <= TORQUE[0][0]) return TORQUE[0][1];
  for (let i = 1; i < TORQUE.length; i++) {
    if (r <= TORQUE[i][0]) {
      const t = (r - TORQUE[i - 1][0]) / (TORQUE[i][0] - TORQUE[i - 1][0]);
      return TORQUE[i - 1][1] + (TORQUE[i][1] - TORQUE[i - 1][1]) * t;
    }
  }
  return TORQUE[TORQUE.length - 1][1];
}

/** World-space inverse inertia applied to a vector. */
function applyIinv(v, out) {
  out.copy(v).applyQuaternion(invQuat);
  out.set(out.x / INERTIA.x, out.y / INERTIA.y, out.z / INERTIA.z);
  return out.applyQuaternion(carQuat);
}
const invQuat = new THREE.Quaternion();
const carQuat = new THREE.Quaternion();

function axes() {
  carQuat.copy(state.quat);
  invQuat.copy(carQuat).invert();
  right.set(1, 0, 0).applyQuaternion(carQuat);
  up.set(0, 1, 0).applyQuaternion(carQuat);
  fwd.set(0, 0, -1).applyQuaternion(carQuat);
}

/** Put the car on the road at arc length s, lateral offset d, at a speed. */
export function placeCar(ctx, s, d = 0, kmh = 0) {
  const p = ctx.stage.sample(s, S);
  const x = p.x + p.rx * d, z = p.z + p.rz * d;
  const y = ctx.heightAt(x, z);
  const f3 = v1.set(p.tx, p.grade, p.tz).normalize();
  const r3 = v2.crossVectors(f3, Y_AXIS).normalize();
  const u3 = v3.crossVectors(r3, f3);
  const m = new THREE.Matrix4().makeBasis(r3, u3, f3.clone().negate());
  state.quat.setFromRotationMatrix(m);
  state.pos.set(x, y, z);
  cg.copy(state.pos).addScaledVector(u3, CG);
  state.vel.copy(f3).multiplyScalar(kmh / 3.6);
  state.angVel.set(0, 0, 0);
  gear = 1;
  shiftTimer = 0;
  rpm = IDLE;
  steerAngle = 0;
  for (const w of state.wheels) {
    w.suspLen = CAR.suspRest;
    w.slip = 0;
    w.slipAngle = 0;
    w.spinRate = kmh / 3.6 / R;
    w.onGround = true;
    w.brakeHeat = 0;
    w.load = 0;
  }
  state.maxPenetration = 0;
  touchHold = 0;
  sync(ctx, 0);
}

/** Put the car at a world position with a yaw (rotation about +Y), at a speed. */
export function placeCarAt(ctx, x, z, yaw, kmh = 0) {
  const y = ctx.heightAt(x, z);
  state.quat.setFromAxisAngle(Y_AXIS, yaw);
  state.pos.set(x, y, z);
  axes();
  cg.copy(state.pos).addScaledVector(up, CG);
  state.vel.copy(fwd).multiplyScalar(kmh / 3.6);
  state.angVel.set(0, 0, 0);
  gear = 1;
  shiftTimer = 0;
  rpm = IDLE;
  steerAngle = 0;
  for (const w of state.wheels) {
    w.suspLen = CAR.suspRest;
    w.slip = 0;
    w.slipAngle = 0;
    w.spinRate = kmh / 3.6 / R;
    w.onGround = true;
    w.brakeHeat = 0;
    w.load = 0;
  }
  state.maxPenetration = 0;
  touchHold = 0;
  sync(ctx, 0);
}

const state = { pos: null, quat: null, vel: null, angVel: null, wheels: null };

export function build(ctx) {
  const car = ctx.car;
  Object.assign(state, { pos: car.pos, quat: car.quat, vel: car.vel, angVel: car.angVel, wheels: car.wheels });
  car.place = (s, d, kmh) => placeCar(ctx, s, d, kmh);
  car.placeAt = (x, z, yaw, kmh) => placeCarAt(ctx, x, z, yaw, kmh);
  car.reset = () => {
    const info = ctx.stage.nearest(state.pos.x, state.pos.z, S2);
    placeCar(ctx, info.s, 0, 0);
  };
  stats = { steps: 0, maxPen: 0, maxSusp: 0, maxBody: 0, maxSuspAt: null, maxBodyAt: null, contacts: 0, tunnels: 0 };
  ctx.car.resetMetrics = () => resetMetrics(ctx);
  placeCar(ctx, ctx.stage.features.startLine - 2.3, 0, 0);
}

function sync(ctx, dt) {
  const car = ctx.car;
  axes();
  car.pos.copy(cg).addScaledVector(up, -CG);
  car.quat.copy(state.quat);
  car.root.position.copy(car.pos);
  car.root.quaternion.copy(car.quat);
  car.vel.copy(state.vel);
  car.angVel.copy(state.angVel);
  car.speed = state.vel.dot(fwd);
  car.kmh = Math.abs(car.speed) * 3.6;
  car.gear = gear;
  car.rpm = rpm;
  car.steerAngle = steerAngle;
  car.grounded = state.wheels.some((w) => w.onGround);
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i];
    w.local.set(WHEELS[i].x, CAR.strutTopY - w.suspLen, WHEELS[i].z);
    w.compression = 1 - (w.suspLen - CAR.suspMin) / (CAR.suspMax - CAR.suspMin);
    w.steerAngle = WHEELS[i].front ? steerAngle : 0;
    w.spinAngle += w.spinRate * dt;
    if (w.spinAngle > 1e4) w.spinAngle -= 1e4;
  }
  if (dt > 0 && car.grounded) {
    car.odo += state.vel.length() * dt;
    car.mud = Math.min(1, car.odo / 1400);
    car.airTime = car.grounded ? 0 : car.airTime + dt;
  }
  car.braking = car.brake > 0.05 || car.handbrake;
  car.maxPenetration = Math.max(car.maxPenetration, stats ? stats.maxPen : 0);
}

function step(ctx, h) {
  const car = ctx.car;
  const inp = ctx.input;
  axes();
  prevCg.copy(cg);
  F.set(0, -MASS * G, 0);
  T.set(0, 0, 0);

  const vLongCar = state.vel.dot(fwd);
  const speed = state.vel.length();

  // --- controls ---
  const maxSteer = 0.6 - 0.42 * Math.min(1, speed / 45);
  steerAngle += (-inp.steer * maxSteer - steerAngle) * Math.min(1, h * 14);
  let throttle = inp.throttle;
  let brake = inp.brake;
  if (gear === -1) {
    if (throttle > 0.05) gear = 1;
    else {
      const t = throttle;
      throttle = brake;
      brake = t;
    }
  } else if (brake > 0.1 && throttle < 0.05 && Math.abs(vLongCar) < 0.7) {
    gear = -1;
    throttle = brake;
    brake = 0;
  }
  car.throttle = throttle;
  car.brake = brake;
  car.handbrake = inp.handbrake;

  // --- drivetrain ---
  const ratio = gear === -1 ? REVERSE : GEARS[gear - 1];
  let driven = 0;
  for (let i = 0; i < 4; i++) driven += state.wheels[i].spinRate * R * (WHEELS[i].front ? SPLIT_FRONT : 1 - SPLIT_FRONT) * 0.5;
  let wheelRpm = (driven / R) * (60 / (2 * Math.PI));
  if (shiftTimer > 0) shiftTimer -= h;
  else if (gear > 0) {
    if (wheelRpm * ratio > 6800 && gear < GEARS.length && throttle > 0.3) {
      gear++;
      shiftTimer = 0.22;
    } else if (wheelRpm * ratio < 3100 && gear > 1) {
      gear--;
      shiftTimer = 0.18;
    }
  }
  const targetRpm = Math.min(LIMIT + 200, Math.max(IDLE, wheelRpm * ratio));
  rpm += (targetRpm - rpm) * Math.min(1, h * 12);
  let torque = engineTorque(rpm) * throttle - (1 - throttle) * 34 * (rpm / 7000);
  if (rpm > LIMIT) torque = Math.min(torque, 0);
  if (shiftTimer > 0) torque *= 0.25;
  const driveForce = (torque * ratio * EFF) / R; // total at the wheels, + = forward
  const driveSign = gear === -1 ? -1 : 1;

  // --- wheels ---
  let grounded = 0;
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i];
    const W = WHEELS[i];
    rel.set(W.x, CAR.strutTopY - CG, W.z).applyQuaternion(carQuat);
    mount.copy(cg).add(rel);
    let L = w.suspLen;
    let t = 0;
    for (let it = 0; it < 2; it++) {
      wc.copy(mount).addScaledVector(up, -L);
      ctx.surfaceAt(wc.x, wc.z, S);
      const e = 0.35;
      const hx = ctx.heightAt(wc.x + e, wc.z) - ctx.heightAt(wc.x - e, wc.z);
      const hz = ctx.heightAt(wc.x, wc.z + e) - ctx.heightAt(wc.x, wc.z - e);
      nrm.set(-hx / (2 * e), 1, -hz / (2 * e)).normalize();
      t = (nrm.y * (wc.y - S.y)) / Math.max(0.2, nrm.dot(up));
      if (it === 0) L += t - R;
    }
    const want = L;
    if (want > CAR.suspMax) {
      // wheel hangs at full droop: no contact
      w.suspLen += (CAR.suspMax - w.suspLen) * Math.min(1, h * 30);
      w.onGround = false;
      w.load = 0;
      w.slip = 0;
      w.slipAngle = 0;
      w.inWater = false;
      w.spinRate *= 1 - h * 0.6;
      continue;
    }
    L = Math.max(CAR.suspMin, want);
    w.suspLen = L;
    w.onGround = true;
    grounded++;
    if (want < CAR.suspMin) {
      const over = CAR.suspMin - want;
      if (over > stats.maxPen) stats.maxPen = over;
      if (over > stats.maxSusp) {
        stats.maxSusp = over;
        stats.maxSuspAt = { s: S.s, d: S.d, kmh: speed * 3.6, type: S.type, wheel: i };
      }
    }
    w.surface = S.type;
    w.inWater = S.type === 'water';

    // normal force
    tmp.copy(state.vel).add(tmp2.crossVectors(state.angVel, rel));
    const compRate = -tmp.dot(up);
    const comp = CAR.suspRest - L;
    let fs = CAR.springRate * (comp + 0.085);
    // bump stop: a stiff rubber buffer over the last few centimetres of travel,
    // so the body is held up on landings instead of the tyre sinking into the
    // ground on its bump travel
    const over = comp - (CAR.suspRest - CAR.suspMin - BUMP_ZONE);
    if (over > 0) fs += BUMP_K * over * over;
    let fd = (compRate > 0 ? CAR.damperBump : CAR.damperRebound) * compRate;
    if (over > 0 && compRate > 0) fd += BUMP_C * compRate * Math.min(1, over / BUMP_ZONE);
    const N = Math.max(0, fs + fd);
    w.load = N;
    w.contact.copy(wc).addScaledVector(up, -R);

    // tyre axes on the ground plane
    const a = W.front ? steerAngle : 0;
    wf.copy(fwd).multiplyScalar(Math.cos(a)).addScaledVector(right, -Math.sin(a));
    wf.addScaledVector(nrm, -wf.dot(nrm)).normalize();
    wr.crossVectors(wf, nrm).normalize();
    rc.copy(w.contact).sub(cg);
    vc.copy(state.vel).add(tmp2.crossVectors(state.angVel, rc));
    const vLong = vc.dot(wf);
    const vLat = vc.dot(wr);

    const mu = (MU[S.type] ?? 0.8) * (W.front ? 1 : 0.97);
    const maxF = mu * N;
    const alpha = Math.atan2(vLat, Math.max(0.6, Math.abs(vLong)));
    w.slipAngle = alpha;
    const curve = Math.sin(1.5 * Math.atan(5.5 * alpha));
    const low = Math.min(1, Math.max(0, (speed - 1.5) / 2.5));
    let flat = -maxF * curve * low + -Math.max(-maxF, Math.min(maxF, vLat * 9000)) * (1 - low);

    // longitudinal demand
    const share = W.front ? SPLIT_FRONT * 0.5 : (1 - SPLIT_FRONT) * 0.5;
    let fx = driveForce * share * driveSign;
    let locked = false;
    if (W.front) fx -= Math.sign(vLong) * Math.min(brake * BRAKE_FRONT, Math.abs(vLong) * 6000);
    else {
      if (brake > 0) fx -= Math.sign(vLong) * Math.min(brake * BRAKE_REAR, Math.abs(vLong) * 6000);
      if (inp.handbrake) {
        fx = -Math.sign(vLong) * Math.min(maxF * 0.9, Math.abs(vLong) * 5000);
        flat *= 0.42;
        locked = Math.abs(vLong) > 0.5;
      }
    }
    // friction circle
    let slip = 0;
    const mag = Math.hypot(fx, flat);
    if (mag > maxF && maxF > 0) {
      const k = maxF / mag;
      slip = 1 - k;
      fx *= k;
      flat *= k;
    }
    w.slip = Math.min(1, slip * 1.6 + Math.min(1, Math.abs(alpha) / 0.45) * 0.6);

    // wheel spin (visual + audio + rpm)
    let surf = vLong;
    if (locked) surf = 0;
    else if (slip > 0.02 && Math.abs(driveForce * share) > Math.abs(brake * (W.front ? BRAKE_FRONT : BRAKE_REAR))) {
      surf = vLong + Math.sign(fx || 1) * slip * 16;
    } else if (slip > 0.02 && brake > 0.2) {
      surf = vLong * (1 - Math.min(1, slip * 1.4));
    }
    w.spinRate += (surf / R - w.spinRate) * Math.min(1, h * 25);

    // apply
    v1.copy(nrm).multiplyScalar(N).addScaledVector(wf, fx).addScaledVector(wr, flat);
    F.add(v1);
    T.add(tmp2.crossVectors(rc, v1));

    // surface drag
    const dk = DRAGK[S.type] ?? 0;
    if (dk > 0) {
      const vmag = vc.length();
      if (vmag > 0.05) {
        const f = Math.min(dk * vmag, (DRAG_CAP[S.type] ?? 0.22) * N);
        v1.copy(vc).multiplyScalar(-f / vmag);
        F.add(v1);
      }
    }
    // brake heat
    const heatIn = brake * Math.min(1, Math.abs(vLong) / 20) * (W.front ? 1 : 0.7) * 1.4;
    w.brakeHeat = Math.min(1, Math.max(0, w.brakeHeat + (heatIn - 0.12) * h));
  }
  car.brakeHeat = (state.wheels[0].brakeHeat + state.wheels[1].brakeHeat) * 0.5;

  // --- aero + rolling resistance ---
  if (speed > 0.01) {
    F.addScaledVector(state.vel, -DRAG * speed);
    F.addScaledVector(fwd, -Math.sign(vLongCar) * 0.014 * MASS * G * Math.min(1, speed));
  }

  // --- body points against the ground (sill, roof) ---
  for (const bp of BODY_PTS) {
    rel.set(bp[0], bp[1] - CG, bp[2]).applyQuaternion(carQuat);
    tmp.copy(cg).add(rel);
    const g = ctx.heightAt(tmp.x, tmp.z);
    const pen = g - tmp.y;
    if (pen > 0) {
      tmp2.copy(state.vel).add(v3.crossVectors(state.angVel, rel));
      const f = Math.max(0, pen * 90000 - tmp2.y * 7000);
      v1.set(0, f, 0);
      F.add(v1);
      T.add(v3.crossVectors(rel, v1));
      if (pen > 0.02) {
        if (pen > stats.maxPen) stats.maxPen = pen;
        if (pen > stats.maxBody) {
          stats.maxBody = pen;
          ctx.stage.nearest(tmp.x, tmp.z, S2);
          stats.maxBodyAt = { s: S2.s, d: S2.d, kmh: speed * 3.6, point: bp };
        }
      }
    }
  }

  // --- integrate ---
  state.vel.addScaledVector(F, h / MASS);
  tmp.copy(T).applyQuaternion(invQuat);
  tmp.set(tmp.x / INERTIA.x, tmp.y / INERTIA.y, tmp.z / INERTIA.z).applyQuaternion(carQuat);
  state.angVel.addScaledVector(tmp, h);
  // mild angular damping keeps the body from ringing
  state.angVel.multiplyScalar(1 - h * 0.35);
  cg.addScaledVector(state.vel, h);
  {
    const hx = state.angVel.x * h * 0.5, hy = state.angVel.y * h * 0.5, hz = state.angVel.z * h * 0.5;
    const qx = state.quat.x, qy = state.quat.y, qz = state.quat.z, qw = state.quat.w;
    state.quat.set(
      qx + hx * qw + hy * qz - hz * qy,
      qy + hy * qw + hz * qx - hx * qz,
      qz + hz * qw + hx * qy - hy * qx,
      qw - hx * qx - hy * qy - hz * qz
    ).normalize();
  }

  // --- colliders ---
  // A hull point within SKIN of a collider counts as touching, so a car pressed
  // against a wall stays in contact instead of chattering in and out of it.
  // One grid query per substep decides whether any of this is needed at all;
  // on the open road the whole block is skipped.
  let touching = false;
  if (ctx.colliders.query(cg.x, cg.z, 3.0, nearBuf).length > 0) {
    if (speed * h > 0.2) {
      // Anti-tunnelling: at speed a hull point can move further than a wall is
      // thick in one substep. If a point has jumped across a face, undo the move
      // and resolve from where the substep started.
      for (const p of HULL) {
        rel.set(p[0], HULL_Y - CG, p[1]).applyQuaternion(carQuat);
        tmp.copy(cg).add(rel);
        tmp2.copy(prevCg).add(rel);
        if (tmp.distanceToSquared(tmp2) < 0.04) continue;
        if (ctx.colliders.sphereHit(tmp.x, tmp.y, tmp.z, HULL_R + SKIN, hit)) break;
        const mx = (tmp.x + tmp2.x) * 0.5, my = (tmp.y + tmp2.y) * 0.5, mz = (tmp.z + tmp2.z) * 0.5;
        if (ctx.colliders.sphereHit(mx, my, mz, HULL_R + SKIN, hit)) {
          cg.copy(prevCg);
          touching = true;
          lastN.set(hit.nx, 0, hit.nz);
          stats.tunnels++;
          break;
        }
      }
    }
    for (let it = 0; it < 4; it++) {
      let worst = 0, wx = 0, wy = 0, wz = 0, nx = 0, nz = 0, wname = null;
      for (const p of HULL) {
        rel.set(p[0], HULL_Y - CG, p[1]).applyQuaternion(carQuat);
        tmp.copy(cg).add(rel);
        if (ctx.colliders.sphereHit(tmp.x, tmp.y, tmp.z, HULL_R + SKIN, hit) && hit.depth > worst) {
          worst = hit.depth;
          wx = tmp.x;
          wy = tmp.y;
          wz = tmp.z;
          nx = hit.nx;
          nz = hit.nz;
          wname = hit.collider.name || null;
        }
      }
      if (worst <= 0) break;
      touching = true;
      lastN.set(nx, 0, nz);
      // only the real overlap is pushed out; the skin is a contact margin
      const push = Math.max(0, worst - SKIN);
      cg.x += nx * push;
      cg.z += nz * push;
      rc.set(wx - cg.x, wy - cg.y, wz - cg.z);
      v1.set(nx, 0, nz);
      vc.copy(state.vel).add(tmp2.crossVectors(state.angVel, rc));
      const vn = vc.dot(v1);
      if (vn < 0) {
        tmp.crossVectors(rc, v1);
        applyIinv(tmp, v2);
        const denom = 1 / MASS + tmp2.crossVectors(v2, rc).dot(v1);
        const e = vn < -1.5 ? RESTITUTION : 0;
        const j = (-(1 + e) * vn) / denom;
        state.vel.addScaledVector(v1, j / MASS);
        state.angVel.addScaledVector(v2, j);
        // Coulomb friction along the wall
        v3.copy(vc).addScaledVector(v1, -vn);
        const vt = v3.length();
        if (vt > 0.05) {
          v3.multiplyScalar(1 / vt);
          const jt = Math.min(MU_WALL * j, vt * MASS * 0.5);
          state.vel.addScaledVector(v3, -jt / MASS);
          tmp.crossVectors(rc, v3);
          applyIinv(tmp, v2);
          state.angVel.addScaledVector(v2, -jt);
        }
        car.lastImpact = { speed: -vn, time: ctx.clock.t, name: wname };
      }
    }
  }
  if (touching) {
    touchHold = TOUCH_HOLD;
    stats.contacts++;
  }
  if (touchHold > 0) {
    touchHold -= h;
    // Scraping: stone and timber drag the bodywork hard along the surface, so
    // a glancing blow scrubs the speed off instead of letting the car slide on.
    // Only the along-wall part is touched, so the car can still steer away.
    const vn = state.vel.dot(lastN);
    tmp.copy(state.vel).addScaledVector(lastN, -vn);
    const vt = tmp.length();
    if (vt > 0.05) {
      const dec = Math.min(SCRAPE * vt, SCRAPE_MAX) * h;
      state.vel.addScaledVector(tmp, -Math.min(1, dec / vt));
    }
    state.angVel.multiplyScalar(1 - Math.min(1, h * 3));
  }

  // --- safety net: never leave the world ---
  const g = ctx.heightAt(cg.x, cg.z);
  if (cg.y < g - 1.5 || !isFinite(cg.x + cg.y + cg.z)) {
    const info = ctx.stage.nearest(cg.x, cg.z, S2);
    placeCar(ctx, info.s, 0, 0);
  }
  stats.steps++;
}

export function update(dt, ctx) {
  if (!state.pos) return;
  if (dt > 0) {
    const n = Math.min(8, Math.max(1, Math.ceil(dt / SUB)));
    const h = dt / n;
    for (let i = 0; i < n; i++) step(ctx, h);
  }
  sync(ctx, dt);
}

/** Physics counters for the debug tools. */
export function getStats() {
  return stats;
}

/** Zero the penetration / impact counters (drive.mjs calls this between tests). */
export function resetMetrics(ctx) {
  stats.maxPen = 0;
  stats.maxSusp = 0;
  stats.maxBody = 0;
  stats.maxSuspAt = null;
  stats.maxBodyAt = null;
  ctx.car.maxPenetration = 0;
  ctx.car.lastImpact = { speed: 0, time: -1, name: null };
}
