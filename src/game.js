// Stage flow: countdown, stage timer with two splits, pace notes, finish
// screen, best time, restart and reset. Also owns the DOM HUD.

const $ = (id) => document.getElementById(id);
const BEST_KEY = 'monsoon-rally-ss4-best';

const fmt = (t) => {
  if (t == null || !isFinite(t)) return '--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
};

let hud = {};
let state, time, splits, best, countT, carS, lastState;
let info = {};

function loadBest() {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (raw) {
      const b = JSON.parse(raw);
      if (b && typeof b.time === 'number') return b;
    }
  } catch (e) {
    /* storage unavailable */
  }
  return null;
}

function saveBest(b) {
  try {
    localStorage.setItem(BEST_KEY, JSON.stringify(b));
  } catch (e) {
    /* storage unavailable */
  }
}

function placeAtStart(ctx) {
  ctx.car.place(ctx.stage.features.startLine - 2.3, 0, 0);
  ctx.car.odo = 0;
  ctx.car.mud = 0;
}

function restart(ctx) {
  placeAtStart(ctx);
  state = 'countdown';
  time = 0;
  splits = [null, null];
  countT = 0;
  lastState = null;
  ctx.events.emit('restart');
}

function resetCar(ctx) {
  if (state === 'countdown') {
    placeAtStart(ctx);
    return;
  }
  ctx.car.reset();
}

export function build(ctx) {
  hud = {
    root: $('hud'),
    time: $('time'),
    sp: [$('sp0'), $('sp1')],
    kmh: $('kmh'),
    gear: $('gear'),
    rpm: $('rpm').firstElementChild,
    call: [$('call0'), $('call1')],
    lamps: Array.from(document.querySelectorAll('#count .lamp')),
    countWord: $('countword'),
    count: $('count'),
    finish: $('finish'),
    ftime: $('ftime'),
    fsplits: $('fsplits'),
    fhint: $('fhint'),
    best: $('besttime'),
    help: $('help'),
    cam: $('camname'),
  };
  best = loadBest();
  hud.best.textContent = best ? fmt(best.time) : '--';
  state = 'countdown';
  time = 0;
  splits = [null, null];
  countT = 0;
  carS = 0;

  ctx.game = {
    get state() {
      return state;
    },
    get time() {
      return time;
    },
    get splits() {
      return splits;
    },
    get best() {
      return best;
    },
    get carS() {
      return carS;
    },
    restart: () => restart(ctx),
    reset: () => resetCar(ctx),
    /** Skip the countdown (debug tools). */
    start() {
      if (state === 'countdown') {
        state = 'running';
        ctx.events.emit('go');
      }
    },
    finishNow(t) {
      time = t;
      state = 'finished';
    },
  };

  ctx.events.on('action', (a) => {
    if (a === 'restart') restart(ctx);
    else if (a === 'reset') resetCar(ctx);
    else if (a === 'night') {
      ctx.settings.time = ctx.settings.time === 'night' ? 'dusk' : 'night';
      ctx.events.emit('time', ctx.settings.time);
    } else if (a === 'lightPod') {
      ctx.settings.lightPod = !ctx.settings.lightPod;
      ctx.events.emit('lightPod', ctx.settings.lightPod);
    } else if (a === 'mute') {
      ctx.settings.muted = !ctx.settings.muted;
      ctx.events.emit('mute', ctx.settings.muted);
    } else if (a === 'hud') {
      ctx.settings.hud = !ctx.settings.hud;
      hud.root.classList.toggle('hidden', !ctx.settings.hud);
    }
  });
  ctx.events.on('camera', (name) => {
    hud.cam.textContent = name;
  });

  placeAtStart(ctx);
}

function setLamps(n, green) {
  hud.lamps.forEach((el, i) => {
    el.classList.toggle('red', !green && i < n);
    el.classList.toggle('green', green);
  });
}

export function update(dt, ctx) {
  const car = ctx.car;
  const f = ctx.stage.features;
  ctx.stage.nearest(car.pos.x, car.pos.z, info);
  carS = info.s;

  if (state === 'countdown') {
    countT += ctx.clock.dt;
    const lit = Math.min(5, Math.floor(Math.max(0, countT - 1.0) / 0.75) + (countT > 1 ? 1 : 0));
    if (countT < 1.0) {
      setLamps(0, false);
      hud.countWord.textContent = 'Ready';
    } else if (countT < 4.75) {
      setLamps(lit, false);
      hud.countWord.textContent = 'Hold';
    } else {
      setLamps(5, true);
      hud.countWord.textContent = 'Go';
      state = 'running';
      time = 0;
      ctx.events.emit('go');
    }
    hud.count.style.display = 'flex';
  } else if (state === 'running') {
    time += ctx.clock.dt;
    if (countT > 0) {
      countT += ctx.clock.dt;
      if (countT > 6.2) {
        hud.count.style.display = 'none';
        countT = 0;
      }
    }
    for (let i = 0; i < f.splits.length; i++) {
      if (splits[i] == null && carS >= f.splits[i]) splits[i] = time;
    }
    if (carS >= f.finish) {
      state = 'finished';
      const prev = best;
      const isBest = !best || time < best.time;
      if (isBest) {
        best = { time, splits: splits.slice() };
        saveBest(best);
      }
      hud.ftime.textContent = fmt(time);
      hud.fsplits.innerHTML = f.splits
        .map((s, i) => {
          const b = prev && prev.splits ? prev.splits[i] : null;
          const d = b != null && splits[i] != null ? splits[i] - b : null;
          const delta = d == null ? '' : `<span class="${d <= 0 ? 'gain' : 'loss'}">${d <= 0 ? '-' : '+'}${Math.abs(d).toFixed(2)}</span>`;
          return `<tr><td>Split ${i + 1}</td><td>${fmt(splits[i])} ${delta}</td></tr>`;
        })
        .join('');
      hud.fhint.textContent = isBest ? 'New best time. R to run it again.' : `Best ${fmt(best.time)}. R to run it again.`;
      hud.best.textContent = fmt(best.time);
      hud.finish.classList.add('on');
      ctx.events.emit('finish', { time, splits: splits.slice(), best: isBest });
    }
  } else if (state === 'finished') {
    hud.count.style.display = 'none';
  }

  if (state !== lastState) {
    lastState = state;
    if (state === 'countdown') hud.finish.classList.remove('on');
  }

  // --- HUD ---
  if (!ctx.settings.hud) return;
  hud.time.textContent = fmt(state === 'countdown' ? 0 : time);
  for (let i = 0; i < 2; i++) {
    const b = best && best.splits ? best.splits[i] : null;
    const s = splits[i];
    let txt = s == null ? '--' : fmt(s);
    if (s != null && b != null) {
      const d = s - b;
      txt += ` <span class="${d <= 0 ? 'gain' : 'loss'}">${d <= 0 ? '-' : '+'}${Math.abs(d).toFixed(2)}</span>`;
    }
    if (hud.sp[i].dataset.txt !== txt) {
      hud.sp[i].dataset.txt = txt;
      hud.sp[i].innerHTML = txt;
    }
  }
  hud.kmh.textContent = String(Math.round(car.kmh));
  hud.gear.textContent = Math.abs(car.speed) < 0.3 && state === 'countdown' ? 'N' : String(car.gear);
  hud.rpm.style.width = `${Math.min(100, (car.rpm / 8000) * 100).toFixed(1)}%`;

  // pace notes: the next two calls ahead of the car
  const notes = ctx.stage.notes;
  let n = 0;
  for (let i = 0; i < notes.length && n < 2; i++) {
    if (notes[i].s > carS - 8) {
      const el = hud.call[n];
      const dist = Math.max(0, Math.round(notes[i].s - carS));
      const dTxt = n === 0 ? `${dist} m` : `then ${dist} m`;
      if (el.dataset.txt !== notes[i].text) {
        el.dataset.txt = notes[i].text;
        el.querySelector('.text').textContent = notes[i].text;
      }
      el.querySelector('.dist').textContent = dTxt;
      n++;
    }
  }
  for (; n < 2; n++) {
    const el = hud.call[n];
    if (el.dataset.txt !== '') {
      el.dataset.txt = '';
      el.querySelector('.text').textContent = n === 0 ? 'Flat out' : '';
      el.querySelector('.dist').textContent = '';
    }
  }
  if (ctx.clock.t > 14 && hud.help.style.display !== 'none') hud.help.style.display = 'none';
}
