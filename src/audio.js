// Procedural WebAudio. Placeholder: engine tone from rpm and load, a rain bed,
// gravel noise from slip and a splash hit. Starts on the first input.

let actx = null, engine, engineGain, rainGain, gravelGain, master, splashT = -10;

export function build(ctx) {
  ctx.audioState = { started: false };
  ctx.events.on('firstInput', () => {
    if (actx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    actx = new AC();
    ctx.audioState.started = true;
    master = actx.createGain();
    master.gain.value = ctx.settings.muted ? 0 : 0.5;
    master.connect(actx.destination);
    engine = actx.createOscillator();
    engine.type = 'sawtooth';
    const lp = actx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    engineGain = actx.createGain();
    engineGain.gain.value = 0;
    engine.connect(lp).connect(engineGain).connect(master);
    engine.start();
    const len = actx.sampleRate * 2;
    const buf = actx.createBuffer(1, len, actx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const mk = (type, freq, q) => {
      const src = actx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = actx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = actx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(master);
      src.start();
      return g;
    };
    rainGain = mk('bandpass', 5200, 0.4);
    gravelGain = mk('bandpass', 1400, 0.8);
  });
  ctx.events.on('mute', (m) => {
    if (master) master.gain.value = m ? 0 : 0.5;
  });
}

export function update(dt, ctx) {
  if (!actx) return;
  const car = ctx.car;
  const t = actx.currentTime;
  engine.frequency.setTargetAtTime((car.rpm / 60) * 2, t, 0.03);
  engineGain.gain.setTargetAtTime(0.05 + car.throttle * 0.16, t, 0.05);
  rainGain.gain.setTargetAtTime(0.05, t, 0.2);
  let slip = 0;
  for (const w of car.wheels) slip += w.onGround ? w.slip : 0;
  gravelGain.gain.setTargetAtTime(Math.min(0.2, slip * 0.06 + Math.min(1, car.kmh / 120) * 0.03), t, 0.05);
  if (car.wheels.some((w) => w.inWater) && ctx.clock.t - splashT > 1.2) {
    splashT = ctx.clock.t;
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(50, t + 0.5);
    g.gain.setValueAtTime(0.25, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.65);
  }
}
