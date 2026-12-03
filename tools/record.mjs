// tools/record.mjs: capture a scripted tour of the whole stage as a video.
//
// The tour itself lives in the page (window.__tick), so the video pass and the
// audio pass run exactly the same script:
//
//   video pass  - the frame loop is handed to this script (setManualStep), every
//                 video frame advances the sim by exactly 1/fps and is captured
//                 from the real GPU, then piped straight into ffmpeg
//   audio pass  - the game runs in real time with the same tour, and the
//                 WebAudio master bus is recorded with a MediaRecorder
//
//   node tools/record.mjs --out shots/video/monsoon-rally.mp4            # video
//   node tools/record.mjs --audio-only shots/video/monsoon-rally.webm    # audio
//   node tools/record.mjs --mux                                          # join them

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const OUT = path.resolve(opt('--out', 'shots/video/monsoon-rally.mp4'));
const AUDIO = opt('--audio-only', '');
const FPS = Number(opt('--fps', 30));
const MAX_S = Number(opt('--seconds', 190));
const PROBE = Number(opt('--probe', 0));
const W = 1920, H = 1080;
const GPU = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'];

// The tour, installed in the page. Times are seconds of game clock; the rest are
// position triggers, so both passes hit the same events at the same place.
const TOUR = `
window.__tour = { fired: {}, ford: false, finT: null, stopT: null, done: false, cam: 0 };
window.__setFordCam = (on) => {
  const c = window.__ctx;
  if (!on) { c.debugView = null; return; }
  const f = c.stage.features.splash, p = {};
  c.stage.sample(f.s + 7, p);
  const side = 7.5, x = p.x + p.rx * side, z = p.z + p.rz * side;
  c.debugView = { pos: new window.__THREE.Vector3(x, c.heightAt(x, z) + 1.25, z), target: c.car.pos.clone(), fov: 40 };
};
window.__tick = () => {
  const c = window.__ctx, T = window.__tour, F = T.fired, t = c.clock.t, s = c.game.carS;
  if (!F.start && t >= 0.4) { F.start = 1; window.debugAPI.startStage(); }
  if (!F.auto && t >= 0.6) { F.auto = 1; window.debugAPI.autopilot(true, null); }
  const cams = [9, 22, 36, 45];
  if (T.cam < cams.length && t >= cams[T.cam]) { T.cam++; window.debugAPI.press('camera'); }
  // night and the light pod through the ford and the oak section, where the
  // shed lamp is; one-shot, so it cannot flip back and forth
  if (!F.night && s > 1500) { F.night = 1; window.debugAPI.press('night'); window.debugAPI.press('lightPod'); }
  if (F.night && !F.nightOff && s > 2330) { F.nightOff = 1; window.debugAPI.press('lightPod'); window.debugAPI.press('night'); }
  const wantFord = s > 1778 && s < 1868;
  if (wantFord !== T.ford) { T.ford = wantFord; window.__setFordCam(wantFord); }
  if (T.ford) { c.debugView.target.copy(c.car.pos); c.debugView.target.y += 0.6; }
  if (c.game.state === 'finished' && T.finT === null) T.finT = t;
  // once the car has stopped at the gate, hand the controls back so the photo
  // orbit takes over (the autopilot counts as input and would hold it off)
  if (T.finT !== null && T.stopT === null && s > 2790 && Math.abs(c.car.speed) < 3) {
    T.stopT = t;
    window.debugAPI.autopilot(false);
    c.inputOverride = { throttle: 0, brake: 1, steer: 0, handbrake: true };
  }
  // two seconds of brake to bring it to rest, then the handbrake alone: the
  // brake counts as driving input, and the photo orbit needs four idle seconds
  if (T.stopT !== null && !F.park && t - T.stopT > 2) {
    F.park = 1;
    c.inputOverride = { throttle: 0, brake: 0, steer: 0, handbrake: true };
  }
  if (T.stopT !== null && t - T.stopT > 16) T.done = true;
};`;

async function open(extraArgs = []) {
  const browser = await chromium.launch({ headless: true, args: [...GPU, ...extraArgs] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300));
  });
  await page.goto('http://localhost:9141/?dpr=1');
  await page.waitForFunction(() => window.__ctx && window.__ctx.ready && window.debugAPI, null, { timeout: 120000 });
  await page.evaluate(TOUR);
  return { browser, page, errors };
}

// --- audio pass --------------------------------------------------------------
if (AUDIO) {
  const audioOut = path.resolve(AUDIO);
  fs.mkdirSync(path.dirname(audioOut), { recursive: true });
  const { browser, page, errors } = await open(['--autoplay-policy=no-user-gesture-required']);
  await page.evaluate(() => {
    const c = window.__ctx;
    c.events.emit('firstInput'); // the game starts its audio on the first input
    const master = c.audioState.out;
    const dest = master.context.createMediaStreamDestination();
    master.connect(dest);
    window.__rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 });
    window.__chunks = [];
    window.__rec.ondataavailable = (e) => e.data.size && window.__chunks.push(e.data);
    window.__rec.start(1000);
    setInterval(window.__tick, 16);
  });
  await page.waitForFunction(() => window.__tour.done, null, { timeout: (MAX_S + 60) * 1000 });
  const b64 = await page.evaluate(async () => {
    const rec = window.__rec;
    await new Promise((r) => { rec.onstop = r; rec.stop(); });
    const buf = new Uint8Array(await new Blob(window.__chunks).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  fs.writeFileSync(audioOut, Buffer.from(b64, 'base64'));
  const dur = await page.evaluate(() => window.__ctx.clock.t);
  console.log(`wrote ${audioOut}  (audio for ${dur.toFixed(1)}s of game clock)`);
  if (errors.length) console.log('console errors:', [...new Set(errors)].slice(0, 5));
  await browser.close();
  process.exit(0);
}

// --- video pass --------------------------------------------------------------
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const { browser, page, errors } = await open();
const cdp = await page.context().newCDPSession(page);
await page.evaluate(() => {
  window.debugAPI.setManualStep(true);
  window.debugAPI.hideHUD(false);
});

const ff = spawn(
  'ffmpeg',
  ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
let ffClosed = false;
ff.on('close', () => { ffClosed = true; });

const maxFrames = PROBE || Math.round(MAX_S * FPS);
const t0 = Date.now();
let frames = 0;
for (let i = 0; i < maxFrames; i++) {
  const done = await page.evaluate((dt) => {
    window.__tick();
    window.__ctx.advance(dt);
    window.__ctx.render();
    return window.__tour.done;
  }, 1 / FPS);
  frames = i + 1;
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true });
  const buf = Buffer.from(data, 'base64');
  if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
  if (PROBE && i === PROBE - 1) console.log(`probe: ${PROBE} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (i % 300 === 299) {
    const g = await page.evaluate(() => ({ s: window.__ctx.game.carS, st: window.__ctx.game.state, t: window.__ctx.clock.t }));
    console.log(`  frame ${i}  sim ${g.t.toFixed(0)}s  s=${g.s.toFixed(0)}  ${g.st}  ${((Date.now() - t0) / 1000).toFixed(0)}s elapsed`);
  }
  if (done) break;
}
ff.stdin.end();
if (!ffClosed) await once(ff, 'close');
console.log(`wrote ${OUT}  (${frames} frames, ${(frames / FPS).toFixed(1)}s at ${FPS} fps, ${((Date.now() - t0) / 1000).toFixed(0)}s to capture)`);
if (errors.length) console.log('console errors:', [...new Set(errors)].slice(0, 5));
await browser.close();
