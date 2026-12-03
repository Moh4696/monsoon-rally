// Debug API (window.debugAPI): named views, lookdev views, clock control, car
// placement, the autopilot and the measurements tools/drive.mjs needs.
//
// Everything here is deterministic: setView resets the game clock, steps the
// simulation at a fixed dt for a fixed number of frames, then freezes.

import * as THREE from 'three';
import { CAR, WHEELS } from './lib/carSpec.js';

let ctx = null;
const V = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3();
const P = {}, A = {};

const LOOKDEV_CAR_VIEWS = {
  front34: { pos: [-2.5, 1.2, -3.9], target: [0, 0.55, 0], fov: 40 },
  rear34: { pos: [2.7, 1.35, 4.0], target: [0, 0.55, 0], fov: 40 },
  side: { pos: [5.2, 0.95, 0], target: [0, 0.6, 0], fov: 36 },
  top: { pos: [0.01, 7.2, 0], target: [0, 0, 0], fov: 40 },
  macro: { pos: [-1.55, 0.42, -1.8], target: [-0.75, 0.32, -1.225], fov: 55 },
};
const LOOKDEV_WORLD_VIEWS = {
  wide: { pos: [-14, 6.5, -16], target: [6, 0.6, 0], fov: 45 },
  low: { pos: [-6, 0.5, -3.2], target: [10, 0.4, 0.6], fov: 42 },
  close: { pos: [-2.2, 0.55, -1.6], target: [2.5, 0.1, 0.4], fov: 42 },
  night: { pos: [-9, 1.6, -7], target: [8, 0.8, 0], fov: 45 },
};

function carLocal(x, y, z) {
  return V.set(x, y, z).applyQuaternion(ctx.car.quat).add(ctx.car.pos);
}

function relView(pos, target, fov) {
  return {
    pos: carLocal(pos[0], pos[1], pos[2]).clone(),
    target: carLocal(target[0], target[1], target[2]).clone(),
    fov,
  };
}

/** Step the simulation deterministically without rendering. */
function warmup(seconds, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) ctx.advance(dt);
}

function setTime(t) {
  if (ctx.settings.time !== t) {
    ctx.settings.time = t;
    ctx.events.emit('time', t);
  }
}

function stagePoint(s, d, up = 0) {
  ctx.stage.sample(s, P);
  const x = P.x + P.rx * d, z = P.z + P.rz * d;
  return new THREE.Vector3(x, ctx.heightAt(x, z) + up, z);
}

// --- named views -----------------------------------------------------------
// Each view: setup(ctx) then a warm-up of `warm` seconds at 1/60, then freeze.
const VIEWS = {
  chase: {
    warm: 1.5,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place((f.ridgeStraight.s0 + f.ridgeStraight.s1) / 2, 0, 70);
      c.settings.camera = 'chase';
      c.inputOverride = { throttle: 0.35, brake: 0, steer: 0, handbrake: false };
    },
  },
  cockpit: {
    warm: 1.885, // lands the wipers mid-sweep
    setup(c) {
      setTime('dusk');
      c.car.place(c.stage.features.crest.s - 150, 0, 96);
      c.car.odo = 900;
      c.settings.camera = 'cockpit';
      c.inputOverride = { throttle: 0.8, brake: 0, steer: 0, handbrake: false };
    },
  },
  hero_front: {
    warm: 0.5,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place((f.ridgeStraight.s0 + f.ridgeStraight.s1) / 2 - 20, 0.9, 0);
      c.car.odo = 700;
      c.settings.lightPod = true;
      c.events.emit('lightPod', true);
      c.inputOverride = { throttle: 0, brake: 0, steer: 0.25, handbrake: false };
      c.debugView = relView([-2.9, 0.62, -4.4], [-0.2, 0.62, 0.1], 38);
    },
  },
  wheel_macro: {
    warm: 0.4,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place((f.ridgeStraight.s0 + f.ridgeStraight.s1) / 2 - 20, 0.9, 0);
      c.car.odo = 700;
      c.inputOverride = { throttle: 0, brake: 0, steer: 0.3, handbrake: false };
      const w = WHEELS[0];
      c.debugView = relView([w.x - 1.02, 0.42, w.z - 0.6], [w.x - 0.02, 0.3, w.z], 40);
    },
  },
  splash: {
    warm: 1.0,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place(f.splash.s - 18, 0, 78);
      c.car.odo = 1100;
      c.inputOverride = { throttle: 0.7, brake: 0, steer: 0, handbrake: false };
      const side = (c.road && c.road.splashCamSide) ?? 5.5;
      // stand well back on the downstream bank so the whole car, the pool and
      // the rooster tail are in frame
      const cam = stagePoint(f.splash.s + 11.5, side + 1.2, 1.15);
      const tgt = stagePoint(f.splash.s + 4, 0, 0.6);
      c.debugView = { pos: cam, target: tgt, fov: 42 };
    },
  },
  hairpin_wide: {
    warm: 0.3,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place(f.hairpins[0].s - 60, 0, 0);
      c.inputOverride = { throttle: 0, brake: 0, steer: 0, handbrake: false };
      // stand above and behind the first hairpin and look down the fall line
      const h0 = stagePoint(f.hairpins[0].s, 0, 0);
      const h2 = stagePoint(f.hairpins[2].s, 0, 0);
      const dir = h2.clone().sub(h0).setY(0).normalize();
      const a = h0.clone().addScaledVector(dir, -46).add(new THREE.Vector3(0, 17, 0));
      const b = h2.clone().addScaledVector(dir, 50).add(new THREE.Vector3(0, -4, 0));
      c.debugView = { pos: a, target: b, fov: 44 };
    },
  },
  foliage_close: {
    warm: 0.3,
    setup(c) {
      setTime('dusk');
      const f = c.stage.features;
      c.car.place(f.terraces.s0 + 90, 0, 0);
      c.inputOverride = { throttle: 0, brake: 0, steer: 0, handbrake: false };
      const an = c.flora && c.flora.anchor;
      if (an) {
        c.debugView = { pos: an.cam.clone(), target: an.look.clone(), fov: 40 };
      } else {
        const p = stagePoint(f.terraces.s0 + 90, -(c.stage.sample(f.terraces.s0 + 90, P).halfWidth + 3.4), 1.0);
        const q = stagePoint(f.terraces.s0 + 90, -(c.stage.sample(f.terraces.s0 + 90, P).halfWidth + 1.9), 1.2);
        c.debugView = { pos: q, target: p, fov: 40 };
      }
    },
  },
  night_pod: {
    warm: 1.2,
    setup(c) {
      setTime('night');
      const f = c.stage.features;
      c.car.place(f.oaks.s0 + 60, 0, 62);
      c.car.odo = 1200;
      c.settings.lightPod = true;
      c.events.emit('lightPod', true);
      c.inputOverride = { throttle: 0.4, brake: 0, steer: 0, handbrake: false };
    },
    after(c) {
      c.debugView = relView([-4.2, 0.9, -9.6], [0, 0.5, 0.5], 40);
    },
  },
};

// --- autopilot -------------------------------------------------------------
export function autopilotStep(targetKmh) {
  const car = ctx.car;
  const st = ctx.stage;
  st.nearest(car.pos.x, car.pos.z, A);
  const speed = Math.abs(car.speed);
  const look = 6 + speed * 0.5;
  st.sample(A.s + look, P);
  const dx = P.x - car.pos.x, dz = P.z - car.pos.z;
  V.set(0, 0, -1).applyQuaternion(car.quat);
  V2.set(1, 0, 0).applyQuaternion(car.quat);
  const err = Math.atan2(dx * V2.x + dz * V2.z, dx * V.x + dz * V.z);
  // speed limit from the curvature ahead
  let maxC = 1e-4;
  for (let s = A.s + 4; s < A.s + 12 + speed * 2.2; s += 4) {
    st.sample(s, P);
    maxC = Math.max(maxC, Math.abs(P.curv));
  }
  let vT = Math.sqrt((0.5 * 9.81) / maxC);
  if (targetKmh != null) vT = Math.min(vT, targetKmh / 3.6);
  vT = Math.min(vT, 46);
  const dv = vT - speed;
  ctx.inputOverride = {
    steer: Math.max(-1, Math.min(1, err * 2.4)),
    throttle: Math.max(0, Math.min(1, dv * 0.45 + 0.1)),
    brake: Math.max(0, Math.min(1, -dv * 0.35)),
    handbrake: false,
  };
}

function api() {
  return {
    /** Named screenshot view. Returns false for an unknown name. */
    setView(name) {
      if (!ctx) return false;
      ctx.settings.hud = false;
      document.getElementById('hud').classList.add('hidden');
      ctx.debugView = null;
      ctx.autopilot = null;
      ctx.inputOverride = null;
      ctx.clock.frozen = false;
      ctx.clock.t = 0;
      ctx.events.emit('viewChange', name);
      if (ctx.car.resetMetrics) ctx.car.resetMetrics();
      if (ctx.lookdev) {
        // the weather asset has the car present but is framed with the world views
        const carViews = ctx.lookdev.car && ctx.lookdev.asset !== 'weather';
        const set = carViews ? LOOKDEV_CAR_VIEWS : LOOKDEV_WORLD_VIEWS;
        const v = set[name];
        if (!v) return false;
        if (name === 'night' || name === 'night_pod') setTime('night');
        else if (ctx.settings.time !== 'dusk') setTime('dusk');
        ctx.debugView = { pos: new THREE.Vector3(...v.pos), target: new THREE.Vector3(...v.target), fov: v.fov };
        ctx.clock.frozen = true;
        return true;
      }
      const v = VIEWS[name];
      if (!v) return false;
      ctx.game.restart();
      ctx.game.start();
      v.setup(ctx);
      warmup(v.warm);
      if (v.after) v.after(ctx);
      if (ctx.debugView) {
        const g = ctx.heightAt(ctx.debugView.pos.x, ctx.debugView.pos.z) + 0.9;
        if (ctx.debugView.pos.y < g) ctx.debugView.pos.y = g;
      }
      ctx.clock.frozen = true;
      return true;
    },

    /** Views available in the current mode. */
    views() {
      if (ctx.lookdev) {
        const carViews = ctx.lookdev.car && ctx.lookdev.asset !== 'weather';
        return Object.keys(carViews ? LOOKDEV_CAR_VIEWS : LOOKDEV_WORLD_VIEWS);
      }
      return Object.keys(VIEWS);
    },

    setTime(t) {
      setTime(t);
      return ctx.settings.time;
    },

    /** Freeze the game clock. With an argument, jump to that time first. */
    freezeClock(t) {
      if (typeof t === 'number') ctx.clock.t = t;
      ctx.clock.frozen = true;
      return ctx.clock.t;
    },
    unfreezeClock() {
      ctx.clock.frozen = false;
    },

    /** Put the car on the road `metresAlongStage` from the start line. */
    placeCar(metres, kmh = 0, lateral = 0) {
      ctx.car.place(metres, lateral, kmh);
      return ctx.car.pos.toArray();
    },

    setInput(o) {
      ctx.autopilot = null;
      ctx.inputOverride = o ? { throttle: 0, brake: 0, steer: 0, handbrake: false, ...o } : null;
    },

    hideHUD(b) {
      ctx.settings.hud = !b;
      document.getElementById('hud').classList.toggle('hidden', !!b);
    },

    /** Drive with the scripted autopilot. targetKmh caps the speed (null = flat out). */
    autopilot(on, targetKmh = null) {
      ctx.autopilot = on ? { targetKmh } : null;
      if (!on) ctx.inputOverride = null;
    },

    /** Advance the simulation without rendering (deterministic, fixed dt). */
    simulate(seconds, dt = 1 / 60) {
      const n = Math.round(seconds / dt);
      for (let i = 0; i < n; i++) {
        if (ctx.autopilot) autopilotStep(ctx.autopilot.targetKmh);
        ctx.advance(dt);
      }
      return { t: ctx.clock.t, s: ctx.game.carS, state: ctx.game.state };
    },

    stats() {
      const f = ctx.stats.frames.slice(-300);
      const sorted = f.slice().sort((a, b) => a - b);
      const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
      const mean = f.length ? f.reduce((a, b) => a + b, 0) / f.length : 0;
      return {
        fps: mean > 0 ? 1 / mean : 0,
        frameMs: mean * 1000,
        frameMsP95: p95 * 1000,
        frames: f.length,
        drawCalls: ctx.stats.calls,
        triangles: ctx.stats.triangles,
        colliders: ctx.colliders.count,
        loadMs: ctx.loadMs,
      };
    },

    /** Named anchors (impact tests) and stage features. */
    anchors() {
      const out = {};
      for (const c of ctx.colliders.list) {
        if (c.name && !out[c.name]) out[c.name] = { x: c.x, z: c.z, type: c.type, r: c.r, hx: c.hx, hz: c.hz, angle: c.angle };
      }
      return out;
    },

    carState() {
      const c = ctx.car;
      return {
        pos: c.pos.toArray(),
        speed: c.speed,
        kmh: c.kmh,
        rpm: c.rpm,
        gear: c.gear,
        s: ctx.game.carS,
        state: ctx.game.state,
        time: ctx.game.time,
        splits: ctx.game.splits,
        maxPenetration: c.maxPenetration,
        lastImpact: c.lastImpact,
        grounded: c.grounded,
        wheels: c.wheels.map((w) => ({ suspLen: w.suspLen, onGround: w.onGround, slip: w.slip, surface: w.surface })),
      };
    },

    resetMetrics() {
      ctx.car.resetMetrics();
    },

    stageInfo() {
      return { ...ctx.stage.validate(), features: ctx.stage.features, notes: ctx.stage.notes };
    },

    /** Run the game from the start line to the flying finish with the autopilot. */
    runStage(targetKmh = null, maxSeconds = 600) {
      ctx.settings.hud = true;
      ctx.debugView = null;
      ctx.clock.frozen = false;
      ctx.clock.t = 0;
      ctx.events.emit('viewChange', 'runStage');
      ctx.game.restart();
      ctx.game.start();
      ctx.car.resetMetrics();
      ctx.autopilot = { targetKmh };
      let t = 0;
      const dt = 1 / 60;
      while (ctx.game.state === 'running' && t < maxSeconds) {
        autopilotStep(targetKmh);
        ctx.advance(dt);
        t += dt;
      }
      ctx.autopilot = null;
      ctx.inputOverride = { throttle: 0, brake: 1, steer: 0, handbrake: false };
      return {
        finished: ctx.game.state === 'finished',
        time: ctx.game.time,
        splits: ctx.game.splits.slice(),
        s: ctx.game.carS,
        maxPenetration: ctx.car.maxPenetration,
        simSeconds: t,
      };
    },

    /**
     * Drive at `kmh` into a named collider from `distance` metres away and
     * report the speed after contact and whether the car's centre got inside.
     */
    impactTest(name, kmh = 40, distance = 22) {
      const col = ctx.colliders.byName(name);
      if (!col) return { error: `no collider named ${name}` };
      const st = ctx.stage;
      const info = st.nearest(col.x, col.z, A);
      const s0 = info.s - distance;
      st.sample(s0, P);
      // aim from the road straight at the collider
      const dx = col.x - P.x, dz = col.z - P.z;
      const yaw = Math.atan2(-dx, -dz);
      ctx.car.placeAt(P.x, P.z, yaw, kmh);
      ctx.car.resetMetrics();
      ctx.inputOverride = { throttle: 0.3, brake: 0, steer: 0, handbrake: false };
      const dt = 1 / 120;
      let t = 0, contactT = -1, hitNamed = false, speedAfter = null, crossed = false, maxSpeed = 0;
      while (t < 6) {
        // hold the heading on the target
        const c = ctx.car;
        V.set(0, 0, -1).applyQuaternion(c.quat);
        const ex = col.x - c.pos.x, ez = col.z - c.pos.z;
        let d = Math.atan2(ex, -ez) - Math.atan2(V.x, -V.z);
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        ctx.inputOverride.steer = Math.max(-1, Math.min(1, d * 3));
        ctx.advance(dt);
        t += dt;
        const sp = Math.abs(ctx.car.speed);
        maxSpeed = Math.max(maxSpeed, sp);
        if (contactT < 0 && ctx.car.lastImpact.time >= 0) {
          contactT = t;
          hitNamed = ctx.car.lastImpact.name === name;
        }
        if (contactT >= 0 && speedAfter == null && t - contactT > 0.25) speedAfter = sp;
        if (ctx.colliders.contains(col, ctx.car.pos.x, ctx.car.pos.z)) crossed = true;
        if (contactT >= 0 && t - contactT > 1.2 && sp < 0.4) break;
      }
      return {
        name,
        kmh,
        contact: contactT >= 0,
        hitNamed,
        impactSpeedKmh: contactT >= 0 ? ctx.car.lastImpact.speed * 3.6 : null,
        speedAfterContactKmh: speedAfter == null ? null : speedAfter * 3.6,
        restSpeedKmh: Math.abs(ctx.car.speed) * 3.6,
        centreCrossed: crossed,
        maxSpeedKmh: maxSpeed * 3.6,
        seconds: t,
      };
    },

    /** Cockpit camera vertical jitter above 3 Hz, RMS in cm, over `seconds`. */
    measureJitter(seconds = 6, kmh = 70) {
      const f = ctx.stage.features.ridgeStraight;
      ctx.settings.camera = 'cockpit';
      ctx.debugView = null;
      ctx.clock.frozen = false;
      ctx.game.restart();
      ctx.game.start();
      ctx.car.place(f.s0, 0, kmh);
      ctx.autopilot = { targetKmh: kmh };
      const dt = 1 / 60;
      const ys = [];
      const n = Math.round(seconds / dt);
      for (let i = 0; i < n; i++) {
        autopilotStep(kmh);
        ctx.advance(dt);
        ys.push(ctx.camera.position.y);
      }
      // remove the low-frequency ride with a 3 Hz one-pole low-pass, then RMS
      const a = 1 - Math.exp(-2 * Math.PI * 3 * dt);
      let lp = ys[0];
      let sum = 0;
      for (let i = 0; i < ys.length; i++) {
        lp += (ys[i] - lp) * a;
        const hp = ys[i] - lp;
        sum += hp * hp;
      }
      ctx.autopilot = null;
      ctx.inputOverride = null;
      return { rmsCm: Math.sqrt(sum / ys.length) * 100, samples: ys.length, kmh: ctx.car.kmh };
    },

    /** Frame-time percentiles from a real-time window (call after a live drive). */
    frameStats() {
      const f = ctx.stats.frames.slice();
      const sorted = f.slice().sort((a, b) => a - b);
      const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0);
      return {
        frames: f.length,
        fpsP5: q(0.95) > 0 ? 1 / q(0.95) : 0,
        fpsP50: q(0.5) > 0 ? 1 / q(0.5) : 0,
        frameMsP95: q(0.95) * 1000,
        frameMsP50: q(0.5) * 1000,
      };
    },
    clearFrameStats() {
      ctx.stats.frames.length = 0;
    },
    startStage() {
      ctx.game.restart();
      ctx.game.start();
    },
    /** Hand the frame loop to the recorder: it calls ctx.advance(dt) and ctx.render(). */
    setManualStep(on) {
      ctx.manualStep = !!on;
    },
    game() {
      return { state: ctx.game.state, time: ctx.game.time, splits: ctx.game.splits, best: ctx.game.best, hud: ctx.settings.hud, camera: ctx.settings.camera, timeOfDay: ctx.settings.time, lightPod: ctx.settings.lightPod, muted: ctx.settings.muted };
    },
    press(action) {
      ctx.events.emit('action', action);
    },
  };
}

export function build(c) {
  ctx = c;
  window.debugAPI = api();
}

export function update(dt, c) {
  ctx = c;
}
