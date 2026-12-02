#!/usr/bin/env node
// tools/shots.mjs: load the game headless on the real GPU, step through the
// named views (or the lookdev views), freeze the clock, wait, and save
// 1920x1080 PNGs to shots/iter_<N>/.
//
//   node tools/shots.mjs --iter 3
//   node tools/shots.mjs --lookdev body --iter 1
//   node tools/shots.mjs --views chase,night_pod --iter 3
//   node tools/shots.mjs --lookdev wheels --iter 2      (writes shots/lookdev_wheels/iter_2/)
//
// Never judge from a software render: this launches Chromium with the Metal
// backend and prints the renderer string it got.

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const PORT = 9141;
const URL = `http://localhost:${PORT}/`;
const lookdev = arg('lookdev');
const only = arg('views') ? arg('views').split(',') : null;
const noGame = argv.includes('--no-game');
// --tag <name> writes to shots/<name>/iter_<N> so parallel agents do not collide
const tag = arg('tag', lookdev ? `lookdev_${lookdev}` : '');

function nextIter() {
  const dir = path.join(ROOT, 'shots', tag);
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    const m = /^iter_(\d+)$/.exec(f);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return n + 1;
}
const iter = Number(arg('iter', nextIter()));
const outDir = path.join(ROOT, 'shots', tag, `iter_${iter}`);
fs.mkdirSync(outDir, { recursive: true });

async function serverUp() {
  try {
    const r = await fetch(URL, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await serverUp()) return null;
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', detached: true });
  child.on('error', () => {});
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await serverUp()) return child;
  }
  throw new Error('dev server did not come up on port ' + PORT);
}

const server = await ensureServer();
const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
});
const errors = [];
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  const q = lookdev ? `?lookdev=${lookdev}&dpr=1` : '?dpr=1';
  await page.goto(URL + q, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ctx && window.__ctx.ready && window.debugAPI, null, { timeout: 120000 });

  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  console.log('renderer:', gpu);
  if (/swiftshader|llvmpipe|software/i.test(gpu)) throw new Error('software renderer: refusing to take shots');

  const views = await page.evaluate(() => window.debugAPI.views());
  const list = only ? views.filter((v) => only.includes(v)) : views;
  const load = await page.evaluate(() => window.__ctx.loadMs);
  console.log('load ms:', JSON.stringify(load));

  for (const view of list) {
    const ok = await page.evaluate((v) => window.debugAPI.setView(v), view);
    if (!ok) {
      console.log(`  !! unknown view ${view}`);
      errors.push(`unknown view ${view}`);
      continue;
    }
    await page.waitForTimeout(2000);
    const file = path.join(outDir, `${view}.png`);
    await page.screenshot({ path: file });
    const st = await page.evaluate(() => window.debugAPI.stats());
    console.log(`  ${view} -> ${path.relative(ROOT, file)}  (${st.drawCalls} calls, ${(st.triangles / 1000).toFixed(0)}k tris)`);
  }

  // --- game flow shots (HUD visible) for the "the game works" rubric item ---
  if (!lookdev && !noGame) {
    const shot = async (name) => {
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(outDir, `${name}.png`) });
      console.log(`  ${name} -> ${path.relative(ROOT, path.join(outDir, name + '.png'))}`);
    };
    await page.evaluate(() => {
      window.debugAPI.setTime('dusk');
      window.debugAPI.unfreezeClock();
      window.debugAPI.hideHUD(false);
      window.debugAPI.setInput(null);
      window.debugAPI.startStage();
      window.debugAPI.setInput({ throttle: 0, brake: 0, steer: 0, handbrake: false });
      window.__ctx.game.restart();
    });
    await page.waitForTimeout(2600);
    await shot('game_countdown');
    await page.evaluate(() => {
      window.__ctx.game.start();
      window.debugAPI.autopilot(true, 90);
    });
    await page.waitForTimeout(3500);
    await shot('game_running');
    const fin = await page.evaluate(() => window.debugAPI.runStage(null));
    console.log('  stage run:', JSON.stringify(fin));
    await page.evaluate(() => window.debugAPI.hideHUD(false));
    await shot('game_finish');
  }

  const stats = await page.evaluate(() => window.debugAPI.stats());
  fs.writeFileSync(path.join(outDir, 'shots.json'), JSON.stringify({ iter, gpu, views: list, errors, stats, loadMs: load }, null, 2));
} catch (e) {
  console.error('FAILED:', e.message);
  errors.push(String(e.message));
  exitCode = 1;
} finally {
  await browser.close();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {}
  }
}
if (errors.length) {
  console.log(`\n${errors.length} console error(s):`);
  for (const e of errors.slice(0, 20)) console.log('  - ' + e.slice(0, 400));
  exitCode = 1;
} else {
  console.log('\nno console errors');
}
process.exit(exitCode);
