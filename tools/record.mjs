// tools/record.mjs: capture a scripted tour of the whole stage as a video.
//
// The frame loop is handed to this script (debugAPI.setManualStep), so every
// video frame advances the simulation by exactly 1/fps and is captured from the
// real GPU. That makes the capture smooth and reproducible, and it lets the
// script drive the game through its features on a timeline: countdown, every
// camera, night with the light pod, a trackside shot at the ford, the finish
// screen and the photo orbit.
//
// Frames are piped straight into ffmpeg, so no intermediate images are written.
//
//   node tools/record.mjs [--out shots/video/monsoon-rally.mp4] [--fps 30]
//                         [--seconds 175] [--audio] [--probe N]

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
const FPS = Number(opt('--fps', 30));
const MAX_S = Number(opt('--seconds', 175));
const PROBE = Number(opt('--probe', 0)); // capture N frames, print timing, exit
const WITH_AUDIO = argv.includes('--audio');
const W = 1920, H = 1080;

fs.mkdirSync(path.dirname(OUT), { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text().slice(0, 300));
});
await page.goto('http://localhost:9141/?dpr=1');
await page.waitForFunction(() => window.__ctx && window.__ctx.ready && window.debugAPI, null, { timeout: 120000 });
const cdp = await page.context().newCDPSession(page);

// --- the tour, on a simulation-time timeline --------------------------------
// `t` is seconds of game clock. Position triggers are handled in the loop.
const tour = [
  { t: 0.4, label: 'start: countdown', run: () => window.debugAPI.startStage() },
  { t: 0.6, label: 'autopilot on', run: () => window.debugAPI.autopilot(true, null) },
  { t: 9.0, label: 'bonnet camera', run: () => window.debugAPI.press('camera') },
  { t: 22.0, label: 'cockpit camera', run: () => window.debugAPI.press('camera') },
  { t: 36.0, label: 'bumper camera', run: () => window.debugAPI.press('camera') },
  { t: 45.0, label: 'chase camera', run: () => window.debugAPI.press('camera') },
];
const fired = new Set();

const ff = spawn(
  'ffmpeg',
  ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
let ffClosed = false;
ff.on('close', () => { ffClosed = true; });

await page.evaluate(() => {
  window.debugAPI.setManualStep(true);
  window.debugAPI.hideHUD(false);
  // the trackside camera at the ford, aimed at the car
  window.__setFordCam = (on) => {
    const c = window.__ctx;
    if (!on) { c.debugView = null; return; }
    const f = c.stage.features.splash;
    const p = {};
    c.stage.sample(f.s + 7, p);
    const side = 7.5;
    const x = p.x + p.rx * side, z = p.z + p.rz * side;
    c.debugView = { pos: new window.__THREE.Vector3(x, c.heightAt(x, z) + 1.25, z), target: c.car.pos.clone(), fov: 40 };
  };
});

const state = { ford: false, night: false, pod: false, finT: null, hudOff: false };
const maxFrames = PROBE || Math.round(MAX_S * FPS);
const t0 = Date.now();
let last = 0;
let frames = 0;

for (let i = 0; i < maxFrames; i++) {
  const simT = i / FPS;
  for (let k = 0; k < tour.length; k++) {
    if (!fired.has(k) && simT >= tour[k].t) {
      fired.add(k);
      await page.evaluate(tour[k].run);
      console.log(`  ${simT.toFixed(1)}s  ${tour[k].label}`);
    }
  }
  // position triggers
  const g = await page.evaluate(() => {
    const c = window.__ctx;
    return { s: c.game.carS, state: c.game.state, t: c.clock.t };
  });
  // night and the light pod through the oak section, where the shed lamp is
  if (!state.night && g.s > 1500) {
    state.night = true;
    await page.evaluate(() => { window.debugAPI.press('night'); window.debugAPI.press('lightPod'); });
    console.log(`  ${simT.toFixed(1)}s  night + light pod (s=${g.s.toFixed(0)})`);
  }
  if (state.night && g.s > 2330) {
    state.night = false;
    await page.evaluate(() => { window.debugAPI.press('lightPod'); window.debugAPI.press('night'); });
    console.log(`  ${simT.toFixed(1)}s  back to dusk (s=${g.s.toFixed(0)})`);
  }
  // a trackside camera for the water splash
  const wantFord = g.s > 1778 && g.s < 1868;
  if (wantFord !== state.ford) {
    state.ford = wantFord;
    await page.evaluate((on) => window.__setFordCam(on), wantFord);
    console.log(`  ${simT.toFixed(1)}s  ${wantFord ? 'trackside camera at the ford' : 'back to the chase camera'}`);
  }
  if (state.ford) await page.evaluate(() => { const c = window.__ctx; c.debugView.target.copy(c.car.pos); c.debugView.target.y += 0.6; });
  // after the finish: let the photo orbit run, then stop
  if (g.state === 'finished' && state.finT === null) {
    state.finT = simT;
    console.log(`  ${simT.toFixed(1)}s  finish screen`);
  }
  if (state.finT !== null && simT - state.finT > 12) break;

  frames = i + 1;
  await page.evaluate((dt) => { window.__ctx.advance(dt); window.__ctx.render(); }, 1 / FPS);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true });
  const buf = Buffer.from(data, 'base64');
  if (!ff.stdin.write(buf)) await once(ff.stdin, 'drain');
  if (PROBE && i === PROBE - 1) console.log(`probe: ${PROBE} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s, last frame ${(buf.length / 1024).toFixed(0)} KB`);
  if (i - last >= 300) {
    last = i;
    console.log(`  frame ${i}  sim ${simT.toFixed(0)}s  s=${g.s.toFixed(0)}  ${g.state}  ${((Date.now() - t0) / 1000).toFixed(0)}s elapsed`);
  }
}

ff.stdin.end();
if (!ffClosed) await once(ff, 'close');
console.log(`wrote ${OUT}  (${frames} frames, ${(frames / FPS).toFixed(1)}s at ${FPS} fps, ${((Date.now() - t0) / 1000).toFixed(0)}s to capture)`);
if (errors.length) console.log('console errors:', [...new Set(errors)].slice(0, 5));
await browser.close();
