#!/usr/bin/env node
// tools/drive.mjs: drive the whole stage with a scripted autopilot and write
// shots/iter_<N>/drive.json with the numbers the handling and performance
// rubric items are judged on.
//
//   node tools/drive.mjs --iter 3
//   node tools/drive.mjs --tag handling --iter 2      (writes shots/handling/iter_2/)
//
// Measured:
//   fps p5 / p50 and frame-time p95 from a real-time drive (rendering live)
//   suspension jitter: cockpit camera vertical motion above 3 Hz, RMS in cm,
//     on the ridge straight at 70 km/h
//   deepest wheel-to-ground penetration over the whole stage
//   40 km/h impacts into a tree, a wall and the gate
//   spline continuity from the start to the gate
//   finish time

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
const tag = arg('tag', '');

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
const out = { iter };
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  await page.goto(URL + '?dpr=1', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ctx && window.__ctx.ready && window.debugAPI, null, { timeout: 120000 });

  out.gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  console.log('renderer:', out.gpu);

  // --- 1. real-time frame times: the ridge, then the terraces ---
  const live = async (label, setup, seconds) => {
    await page.evaluate(setup);
    await page.waitForTimeout(seconds * 1000);
    const st = await page.evaluate(() => window.debugAPI.frameStats());
    console.log(`  live ${label}: ${st.frames} frames, fps p50 ${st.fpsP50.toFixed(1)}, p5 ${st.fpsP5.toFixed(1)}, frame p95 ${st.frameMsP95.toFixed(1)} ms`);
    return st;
  };
  const f1 = await live(
    'ridge',
    () => {
      window.debugAPI.unfreezeClock();
      window.debugAPI.hideHUD(true);
      window.debugAPI.startStage();
      window.debugAPI.placeCar(120, 100);
      window.debugAPI.clearFrameStats();
      window.debugAPI.autopilot(true, null);
    },
    10
  );
  const f2 = await live(
    'terraces',
    () => {
      window.debugAPI.placeCar(820, 60);
      window.debugAPI.clearFrameStats();
      window.debugAPI.autopilot(true, null);
    },
    10
  );
  out.fps = {
    p5: Math.min(f1.fpsP5, f2.fpsP5),
    p50: (f1.fpsP50 + f2.fpsP50) / 2,
    frameMsP95: Math.max(f1.frameMsP95, f2.frameMsP95),
    frames: f1.frames + f2.frames,
    ridge: f1,
    terraces: f2,
  };
  await page.evaluate(() => window.debugAPI.autopilot(false));

  // --- 2. suspension jitter on the ridge straight at 70 km/h ---
  out.jitter = await page.evaluate(() => window.debugAPI.measureJitter(6, 70));
  console.log(`  jitter: ${out.jitter.rmsCm.toFixed(2)} cm RMS above 3 Hz`);

  // --- 3. the whole stage: finish time and deepest wheel penetration ---
  out.stage = await page.evaluate(() => window.debugAPI.runStage(null));
  console.log(`  stage: finished=${out.stage.finished} time=${out.stage.time.toFixed(2)}s splits=${JSON.stringify(out.stage.splits)} maxPen=${(out.stage.maxPenetration * 100).toFixed(2)} cm`);

  // --- 4. impact tests ---
  out.impacts = {};
  for (const name of ['impact_tree', 'impact_wall', 'gate']) {
    out.impacts[name] = await page.evaluate((n) => window.debugAPI.impactTest(n, 40, 22), name);
    const r = out.impacts[name];
    console.log(`  impact ${name}: contact=${r.contact} hitNamed=${r.hitNamed} after=${r.speedAfterContactKmh?.toFixed?.(1)} km/h rest=${r.restSpeedKmh?.toFixed?.(1)} crossed=${r.centreCrossed}`);
  }

  // --- 5. spline continuity and stage facts ---
  const info = await page.evaluate(() => window.debugAPI.stageInfo());
  out.spline = {
    continuous: info.continuous,
    maxStep: info.maxStep,
    maxTurnPerMetre: info.maxTurnPerMetre,
    minSelfClearance: info.minSelfClearance,
    length: info.length,
    sMin: info.sMin,
    sMax: info.sMax,
    finish: info.features.finish,
    gate: info.features.gate,
    roadRunsToGate: info.features.gate <= info.sMax && info.features.gate > info.features.finish,
  };
  out.features = info.features;
  out.notes = info.notes;
  out.stats = await page.evaluate(() => window.debugAPI.stats());
  out.errors = errors;
} catch (e) {
  console.error('FAILED:', e.message);
  errors.push(String(e.message));
  out.errors = errors;
} finally {
  await browser.close();
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {}
  }
}

fs.writeFileSync(path.join(outDir, 'drive.json'), JSON.stringify(out, null, 2));
console.log(`wrote ${path.relative(ROOT, path.join(outDir, 'drive.json'))}`);
if (errors.length) {
  console.log(`${errors.length} console error(s):`);
  for (const e of errors.slice(0, 20)) console.log('  - ' + e.slice(0, 400));
  process.exit(1);
}
process.exit(0);
