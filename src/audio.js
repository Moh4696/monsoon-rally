// Procedural WebAudio for the Varuna S16: no samples, everything is
// synthesised.
//
//   engine  two oscillators running a synthesised four-cylinder wavetable
//           (one full four-stroke cycle per period, so the firing order is the
//           4th harmonic and the half orders give the lumpy rally idle),
//           through a low-pass that opens with load. The rev limiter chops the
//           gain.
//   gravel  band-passed noise from wheel slip and speed; lower, louder and
//           rougher on the verge, and it turns into rushing water in the ford.
//   rain    a wide noise bed that is muffled inside the car.
//   splash  a short noise burst plus a thump when the car hits the ford.
//
// The graph is 10 nodes running continuously (master, 2 oscillators, engine
// filter, engine gain, one noise source, two filters and two gains); the splash
// adds a few short-lived nodes for under a second.
//
// Everything random comes from the seeded RNG and the game clock, so nothing
// here can desynchronise the deterministic screenshot tools.

import { GAUGES } from './lib/carSpec.js';
import { makeRng } from './lib/rng.js';

let actx = null;
let master = null;
let engA = null, engB = null, engFilter = null, engGain = null;
let noise = null, noiseBuf = null;
let rainFilter = null, rainGain = null;
let gravelFilter = null, gravelGain = null;
let splashT = -10;
let wasWet = false;
let lastMute = null;

// Four-stroke cycle harmonics: index k is engine order k / 2, so k = 4 is the
// firing frequency of a four-cylinder and k = 2, 3, 5 are the half orders.
const ORDER_AMP = [0, 0.34, 0.55, 0.42, 1.0, 0.3, 0.5, 0.2, 0.46, 0.12, 0.2, 0.08, 0.26, 0.06, 0.1, 0.05, 0.13];

function makeEngineWave(rng, tilt) {
  const n = ORDER_AMP.length;
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let k = 1; k < n; k++) {
    const a = ORDER_AMP[k] * (tilt ? Math.pow(k, -tilt) : 1);
    const ph = rng.range(0, Math.PI * 2);
    real[k] = a * Math.cos(ph);
    imag[k] = a * Math.sin(ph);
  }
  return actx.createPeriodicWave(real, imag, { disableNormalization: false });
}

function start(ctx) {
  if (actx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    actx = new AC();
  } catch (e) {
    actx = null;
    return;
  }
  ctx.audioState.started = true;
  ctx.audioState.nodes = 10; // continuous nodes in the graph
  if (actx.state === 'suspended') actx.resume().catch(() => {});
  const rng = makeRng(1993);

  master = actx.createGain();
  master.gain.value = ctx.settings.muted ? 0 : 0.5;
  master.connect(actx.destination);
  ctx.audioState.out = master; // master gain, for measurements

  // --- engine ---
  engFilter = actx.createBiquadFilter();
  engFilter.type = 'lowpass';
  engFilter.frequency.value = 700;
  engFilter.Q.value = 1.1;
  engGain = actx.createGain();
  engGain.gain.value = 0;
  engFilter.connect(engGain).connect(master);
  engA = actx.createOscillator();
  engA.setPeriodicWave(makeEngineWave(rng, 0));
  engB = actx.createOscillator();
  engB.setPeriodicWave(makeEngineWave(rng, 0.55)); // darker copy, detuned: the lump
  engA.connect(engFilter);
  engB.connect(engFilter);
  engA.start();
  engB.start();

  // --- one looping noise source feeding the rain and the gravel ---
  const len = Math.floor(actx.sampleRate * 2.5);
  noiseBuf = actx.createBuffer(1, len, actx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = rng.next() * 2 - 1;
  noise = actx.createBufferSource();
  noise.buffer = noiseBuf;
  noise.loop = true;

  rainFilter = actx.createBiquadFilter();
  rainFilter.type = 'bandpass';
  rainFilter.frequency.value = 5200;
  rainFilter.Q.value = 0.35;
  rainGain = actx.createGain();
  rainGain.gain.value = 0;
  noise.connect(rainFilter).connect(rainGain).connect(master);

  gravelFilter = actx.createBiquadFilter();
  gravelFilter.type = 'bandpass';
  gravelFilter.frequency.value = 1400;
  gravelFilter.Q.value = 0.7;
  gravelGain = actx.createGain();
  gravelGain.gain.value = 0;
  noise.connect(gravelFilter).connect(gravelGain).connect(master);
  noise.start();
}

function splash(strength) {
  const t = actx.currentTime;
  const src = actx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = actx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(5200, t);
  f.frequency.exponentialRampToValueAtTime(420, t + 0.7);
  const g = actx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.16 + 0.3 * strength, t + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0008, t + 0.85);
  src.connect(f).connect(g).connect(master);
  src.start(t, (splashT * 0.37) % 2);
  src.stop(t + 0.9);
  const o = actx.createOscillator();
  const og = actx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(120, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.3);
  og.gain.setValueAtTime(0.0001, t);
  og.gain.exponentialRampToValueAtTime(0.1 + 0.16 * strength, t + 0.015);
  og.gain.exponentialRampToValueAtTime(0.0008, t + 0.35);
  o.connect(og).connect(master);
  o.start(t);
  o.stop(t + 0.4);
}

export function build(ctx) {
  ctx.audioState = { started: false };
  ctx.events.on('firstInput', () => start(ctx));
  ctx.events.on('mute', (m) => {
    if (master) master.gain.setTargetAtTime(m ? 0 : 0.5, actx.currentTime, 0.03);
  });
}

export function update(dt, ctx) {
  if (!actx || !master) return;
  const car = ctx.car;
  const t = actx.currentTime;
  if (ctx.settings.muted !== lastMute) {
    lastMute = ctx.settings.muted;
    master.gain.setTargetAtTime(lastMute ? 0 : 0.5, t, 0.03);
  }

  // --- engine: rpm and load ---
  const rpm = Math.max(600, car.rpm || 0);
  const load = Math.max(0, Math.min(1, car.throttle || 0));
  const cycle = rpm / 120; // one four-stroke cycle per period
  engA.frequency.setTargetAtTime(cycle, t, 0.02);
  engB.frequency.setTargetAtTime(cycle * 1.012, t, 0.02);
  engFilter.frequency.setTargetAtTime(320 + 2600 * load + 900 * (rpm / 8000), t, 0.05);
  let gain = 0.055 + 0.13 * load + 0.03 * (rpm / 8000);
  // rev limiter: chop the gain at about 15 Hz on the game clock
  if (rpm > GAUGES.rpmLimit - 90 && load > 0.3) {
    gain *= Math.floor(ctx.clock.t * 15) % 2 ? 0.22 : 1;
  }
  engGain.gain.setTargetAtTime(gain, t, 0.012);

  // --- gravel, verge and water under the tyres ---
  let slip = 0, rough = 0, wet = 0, n = 0;
  for (let i = 0; i < 4; i++) {
    const w = car.wheels[i];
    if (!w.onGround) continue;
    n++;
    slip += w.slip;
    if (w.surface === 'verge' || w.surface === 'tea') rough++;
    if (w.inWater) wet++;
  }
  const grounded = n > 0 ? n / 4 : 0;
  const sp = Math.min(1, (car.kmh || 0) / 110);
  const roughK = n > 0 ? rough / n : 0;
  const wetK = n > 0 ? wet / n : 0;
  const rolling = sp * 0.03 * grounded;
  const crunch = Math.min(1, slip / 4) * 0.1 * grounded;
  const g = (rolling + crunch) * (1 + 0.9 * roughK) + wetK * (0.05 + 0.1 * sp);
  gravelGain.gain.setTargetAtTime(Math.min(0.24, g), t, 0.05);
  gravelFilter.frequency.setTargetAtTime(1500 + 1500 * sp - 800 * roughK - 500 * wetK, t, 0.08);
  gravelFilter.Q.setTargetAtTime(0.7 + 0.9 * roughK, t, 0.1);

  // --- rain bed, muffled inside the car ---
  const inside = ctx.settings.camera === 'cockpit';
  rainGain.gain.setTargetAtTime(inside ? 0.034 : 0.05, t, 0.15);
  rainFilter.frequency.setTargetAtTime(inside ? 2300 : 5200, t, 0.15);

  // --- the ford ---
  if (wet > 0 && !wasWet && ctx.clock.t - splashT > 0.9) {
    splashT = ctx.clock.t;
    splash(Math.min(1, (car.kmh || 0) / 90));
  }
  wasWet = wet > 0;
}
