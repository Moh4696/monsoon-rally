// Keyboard input. WASD / arrows drive, Space is the handbrake, and the single
// keys fire one-shot actions through the event bus.
//
// ctx.input = { throttle 0..1, brake 0..1, steer -1..1 (+ = right), handbrake }
// Steering is ramped so a keyboard feels like a wheel: it takes time to wind
// lock on and self-centres faster than it winds off.

const down = new Set();
let steer = 0;
let firstInput = false;
let lastActivity = 0;

const ACTIONS = {
  KeyC: 'camera',
  KeyN: 'night',
  KeyL: 'lightPod',
  KeyR: 'restart',
  KeyT: 'reset',
  KeyM: 'mute',
  KeyH: 'hud',
};

export function build(ctx) {
  ctx.input = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  ctx.inputOverride = null;
  ctx.lastInputTime = -1;

  const onDown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    if (!firstInput) {
      firstInput = true;
      ctx.events.emit('firstInput');
    }
    if (e.repeat) return;
    down.add(e.code);
    lastActivity = ctx.clock.t;
    const action = ACTIONS[e.code];
    if (action) ctx.events.emit('action', action);
  };
  const onUp = (e) => down.delete(e.code);
  const onBlur = () => down.clear();
  window.addEventListener('keydown', onDown);
  window.addEventListener('keyup', onUp);
  window.addEventListener('blur', onBlur);
}

export function update(dt, ctx) {
  const k = (c) => down.has(c);
  const inp = ctx.input;
  if (ctx.inputOverride) {
    const o = ctx.inputOverride;
    inp.throttle = o.throttle ?? 0;
    inp.brake = o.brake ?? 0;
    inp.steer = o.steer ?? 0;
    inp.handbrake = !!o.handbrake;
    // a held handbrake with nothing else is "parked", not "driving": it must
    // not keep the photo orbit away on a hill
    if (inp.throttle || inp.brake || inp.steer) ctx.lastInputTime = ctx.clock.t;
    return;
  }
  const want = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0);
  const wantSteer = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
  const hb = k('Space');
  inp.throttle = Math.max(0, want);
  inp.brake = Math.max(0, -want);
  // ramp: 2.4/s on, 3.6/s off (per second of real time, so it works when frozen)
  const rate = wantSteer === 0 || Math.sign(wantSteer) !== Math.sign(steer) ? 3.6 : 2.4;
  const d = wantSteer - steer;
  steer += Math.max(-rate * dt, Math.min(rate * dt, d));
  inp.steer = steer;
  inp.handbrake = hb;
  if (want !== 0 || wantSteer !== 0) {
    lastActivity = ctx.clock.t;
    ctx.lastInputTime = ctx.clock.t;
  }
}

/** True when the player has touched nothing for `seconds` of game time. */
export function idleFor(ctx, seconds) {
  return ctx.clock.t - lastActivity > seconds;
}
