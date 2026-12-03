// Monsoon Rally: boot, context, module registry and frame loop.
//
// Every module exports build(ctx) and update(dt, ctx). ctx is the one object
// they all share: scene, renderer, camera, shared materials, the game clock,
// the stage spline and the car state. See AGENTS.md for the contracts.

import * as THREE from 'three';
import { STAGE, buildMiniStage } from './lib/stage.js';
import { CAR, WHEELS } from './lib/carSpec.js';
import { createColliders } from './lib/colliders.js';
import { createMaterials, initMaterials } from './lib/materials.js';
import { createEnvironment } from './lib/envmap.js';
import { createReflection, LAYER_NO_REFLECT } from './lib/reflection.js';
import { createEvents } from './lib/events.js';
import { createLookdevPad, createLookdevLights } from './lib/lookdev.js';

// Modules are loaded on demand: in lookdev mode only the asset under test is
// fetched, so one agent's broken file cannot break another agent's page.
const LOADERS = {
  sky: () => import('./world/sky.js'),
  weather: () => import('./world/weather.js'),
  terrain: () => import('./world/terrain.js'),
  road: () => import('./world/road.js'),
  flora: () => import('./world/flora.js'),
  props: () => import('./world/props.js'),
  physics: () => import('./car/physics.js'),
  body: () => import('./car/body.js'),
  wheels: () => import('./car/wheels.js'),
  cockpit: () => import('./car/cockpit.js'),
  lights: () => import('./car/lights.js'),
  audio: () => import('./audio.js'),
  input: () => import('./input.js'),
  cameras: () => import('./cameras.js'),
  post: () => import('./post.js'),
  game: () => import('./game.js'),
};
import * as debug from './debug.js';


// ?lookdev=<asset>: build only that asset (plus the ground it needs).
const LOOKDEV = {
  body: { modules: ['sky', 'body'], pad: true, car: true },
  wheels: { modules: ['sky', 'wheels'], pad: true, car: true },
  cockpit: { modules: ['sky', 'cockpit'], pad: true, car: true },
  lights: { modules: ['sky', 'lights'], pad: true, car: true },
  road: { modules: ['sky', 'terrain', 'road'], pad: false },
  flora: { modules: ['sky', 'terrain', 'road', 'flora'], pad: false },
  props: { modules: ['sky', 'terrain', 'road', 'props'], pad: false },
  weather: { modules: ['sky', 'weather', 'body'], pad: true, car: true },
};

const params = new URLSearchParams(location.search);
const lookdevAsset = params.get('lookdev');
const lookdev = lookdevAsset ? LOOKDEV[lookdevAsset] : null;
if (lookdevAsset && !lookdev) console.error(`unknown lookdev asset "${lookdevAsset}"`);

const $ = (id) => document.getElementById(id);
const errBox = $('err');
function showError(msg) {
  console.error(msg);
  if (errBox) {
    errBox.style.display = 'block';
    errBox.textContent = String(msg).slice(0, 900);
  }
}
window.addEventListener('error', (e) => showError(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => showError(e.reason && e.reason.stack ? e.reason.stack : e.reason));

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function makeCarState() {
  const root = new THREE.Group();
  root.name = 'car';
  return {
    root,
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    vel: new THREE.Vector3(),
    angVel: new THREE.Vector3(),
    speed: 0, // m/s along the car's forward axis
    kmh: 0,
    rpm: 900,
    gear: 1,
    throttle: 0,
    brake: 0,
    steerInput: 0,
    steerAngle: 0, // radians at the front wheels
    handbrake: false,
    wheels: WHEELS.map((w, i) => ({
      index: i,
      front: w.front,
      side: w.side,
      local: new THREE.Vector3(w.x, CAR.wheelRadius, w.z), // wheel centre, car space
      suspLen: CAR.suspRest,
      compression: 0, // 0 = full droop, 1 = fully compressed
      steerAngle: 0,
      spinAngle: 0,
      spinRate: 0,
      slip: 0, // 0..1 combined slip, drives audio and spray
      slipAngle: 0,
      onGround: true,
      surface: 'road',
      inWater: false,
      brakeHeat: 0,
      load: 0, // newtons
      contact: new THREE.Vector3(),
    })),
    brakeHeat: 0,
    mud: 0, // 0..1 build-up with distance driven
    odo: 0, // metres driven this stage
    lightsOn: true,
    lightPod: true,
    braking: false,
    grounded: true,
    airTime: 0,
    maxPenetration: 0,
    lastImpact: { speed: 0, time: -1, name: null },
  };
}

/** Lookdev has no physics: give the car parts a plausible static state to show. */
function fakeCarState(ctx) {
  const car = ctx.car;
  car.steerAngle = -0.22;
  car.rpm = 4300;
  car.speed = 0;
  car.kmh = 0;
  car.gear = 2;
  car.mud = 0.4;
  car.odo = 620;
  car.brakeHeat = 0.5;
  car.braking = false;
  car.lightsOn = true;
  car.lightPod = true;
  car.throttle = 0;
  car.brake = 0;
  for (let i = 0; i < 4; i++) {
    const w = car.wheels[i];
    w.suspLen = CAR.suspRest - 0.03;
    w.compression = 1 - (w.suspLen - CAR.suspMin) / (CAR.suspMax - CAR.suspMin);
    w.steerAngle = WHEELS[i].front ? car.steerAngle : 0;
    w.spinAngle = 0.7;
    w.spinRate = 6;
    w.slip = 0.2;
    w.brakeHeat = WHEELS[i].front ? 0.55 : 0.2;
    w.onGround = true;
    w.load = 2900;
    w.local.set(WHEELS[i].x, CAR.strutTopY - w.suspLen, WHEELS[i].z);
  }
  car.root.position.set(0, 0, 0);
  car.root.quaternion.identity();
}

async function boot() {
  const canvas = $('view');
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });
  const dpr = params.has('dpr') ? Number(params.get('dpr')) : Math.min(window.devicePixelRatio || 1, 1.25);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.3, 2600);
  camera.layers.enable(LAYER_NO_REFLECT);
  scene.add(camera);

  const ctx = {
    renderer,
    scene,
    camera,
    canvas,
    stage: lookdev ? buildMiniStage() : STAGE,
    colliders: createColliders(),
    events: createEvents(),
    clock: { t: 0, dt: 0, frozen: false, frame: 0 },
    settings: {
      time: params.get('time') === 'night' ? 'night' : 'dusk',
      lightPod: true,
      hud: true,
      muted: false,
      camera: 'chase',
    },
    lookdev: lookdev ? { asset: lookdevAsset, ...lookdev } : null,
    car: makeCarState(),
    heightAt: () => 0,
    surfaceAt: (x, z, out) => ctx.stage.surfaceAt(x, z, out),
    modules: {},
    stats: { frames: [], calls: 0, triangles: 0 },
    debugView: null,
    autopilot: null,
    noPost: params.has('nopost'),
  };
  ctx.mats = initMaterials(createMaterials(ctx));
  ctx.environment = createEnvironment(ctx);
  ctx.reflection = createReflection(ctx);
  ctx.reflection.interval = 2; // every other frame: halves the cost of the mirror pass
  window.__ctx = ctx;
  window.__THREE = THREE; // diagnostics only (tools/_probe.mjs raycasts through pixels)

  // ---- loading screen ----
  const linesEl = $('loadlines'), barEl = $('bar').firstElementChild;
  const lines = lookdev
    ? ['Laying the gravel', `Setting up ${lookdevAsset}`, 'Warming the lamps']
    : ['Laying the gravel', 'Planting the tea', 'Rolling in the monsoon'];
  const lineEls = lines.map((t) => {
    const li = document.createElement('li');
    li.textContent = t;
    linesEl.appendChild(li);
    return li;
  });
  const step = async (i) => {
    lineEls[i].classList.add('on');
    barEl.style.width = `${((i + 0.5) / lines.length) * 100}%`;
    await nextFrame();
    await nextFrame();
  };
  const done = async (i) => {
    lineEls[i].classList.add('done');
    barEl.style.width = `${((i + 1) / lines.length) * 100}%`;
    await nextFrame();
  };

  const built = [];
  ctx.loadMs = {};
  const build = async (name) => {
    const loader = LOADERS[name];
    if (!loader) return;
    const t0 = performance.now();
    const mod = await loader();
    mod.build(ctx);
    ctx.modules[name] = mod;
    built.push(mod);
    ctx.loadMs[name] = Math.round(performance.now() - t0);
    await nextFrame();
  };

  await step(0);
  // lookdev still needs input, cameras and the post stack; the car is faked
  const first = lookdev
    ? ['input', 'cameras', 'post', ...lookdev.modules]
    : ['sky', 'weather', 'terrain', 'road', 'physics', 'input', 'cameras', 'post'];
  for (const name of first) {
    await build(name);
  }
  await done(0);

  await step(1);
  if (!lookdev) for (const name of ['flora', 'props']) await build(name);
  if (lookdev && lookdev.pad) {
    ctx.lookdevPad = createLookdevPad(ctx);
    scene.add(ctx.lookdevPad.group);
  }
  // world-asset lookdev scenes have no weather module, so give them the dusk rig
  if (lookdev && !lookdev.modules.includes('weather')) ctx.lookdevLights = createLookdevLights(ctx);
  await done(1);

  await step(2);
  if (!lookdev) for (const name of ['body', 'wheels', 'cockpit', 'lights', 'audio', 'game']) await build(name);
  if (lookdev) fakeCarState(ctx);
  debug.build(ctx);
  ctx.modules.debug = debug;
  built.push(debug);

  scene.add(ctx.car.root);
  ctx.environment.refresh();
  ctx.events.emit('time', ctx.settings.time);
  ctx.events.emit('lightPod', ctx.settings.lightPod);

  await done(2);
  await nextFrame();
  $('loading').style.display = 'none';
  if (!lookdev) $('hud').classList.remove('hidden');

  // ---- frame loop ----
  const frameTimes = ctx.stats.frames;
  let last = performance.now();
  function advance(dt) {
    if (ctx.clock.frozen) ctx.clock.dt = 0;
    else {
      ctx.clock.t += dt;
      ctx.clock.dt = dt;
    }
    const mods = ctx.modules;
    if (mods.input) mods.input.update(dt, ctx);
    if (ctx.autopilot && !ctx.clock.frozen) debug.autopilotStep(ctx.autopilot.targetKmh);
    for (const m of built) m.update(ctx.clock.dt, ctx);
    if (mods.cameras) mods.cameras.update(dt, ctx);
    ctx.clock.frame++;
  }
  ctx.advance = advance;

  function render() {
    ctx.car.root.updateMatrixWorld(true);
    renderer.info.reset();
    renderer.shadowMap.needsUpdate = true;
    ctx.reflection.render();
    ctx.modules.post.update(ctx.clock.dt, ctx);
    ctx.stats.calls = renderer.info.render.calls;
    ctx.stats.triangles = renderer.info.render.triangles;
  }
  ctx.render = render;

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.0001, (now - last) / 1000));
    last = now;
    // tools/record.mjs drives advance() and render() itself, one fixed step per
    // video frame, so the capture is smooth and reproducible
    if (ctx.manualStep) return;
    frameTimes.push(dt);
    if (frameTimes.length > 600) frameTimes.shift();
    advance(dt);
    render();
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    ctx.events.emit('resize', { w, h, dpr });
  }
  window.addEventListener('resize', resize);
  ctx.events.emit('resize', { w: window.innerWidth, h: window.innerHeight, dpr });

  ctx.ready = true;
  requestAnimationFrame(frame);
}

boot().catch((e) => showError(e && e.stack ? e.stack : e));
