#!/usr/bin/env node
// tools/iter.mjs: one main-loop iteration. Runs the screenshot tool and the
// drive tool for the same iteration number and prints a compact summary.
//
//   node tools/iter.mjs --iter 3

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const iter = arg('iter', '1');
const run = (script, extra = []) => {
  const r = spawnSync('node', [path.join('tools', script), '--iter', iter, ...extra], { cwd: ROOT, encoding: 'utf8' });
  process.stdout.write(r.stdout || '');
  process.stderr.write(r.stderr || '');
  return r.status;
};

const s1 = run('shots.mjs');
const s2 = run('drive.mjs');

const dir = path.join(ROOT, 'shots', `iter_${iter}`);
const drive = fs.existsSync(path.join(dir, 'drive.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'drive.json'), 'utf8')) : null;
console.log(`\n=== iteration ${iter} summary ===`);
if (drive) {
  console.log(`fps p5 ${drive.fps.p5.toFixed(1)}  p50 ${drive.fps.p50.toFixed(1)}  frame p95 ${drive.fps.frameMsP95.toFixed(1)} ms`);
  console.log(`jitter ${drive.jitter.rmsCm.toFixed(2)} cm   deepest wheel penetration ${(drive.stage.maxPenetration * 100).toFixed(2)} cm`);
  console.log(`stage ${drive.stage.finished ? 'finished' : 'DNF'} in ${drive.stage.time.toFixed(2)} s   spline continuous ${drive.spline.continuous}`);
  for (const [k, v] of Object.entries(drive.impacts)) {
    console.log(`impact ${k}: contact ${v.contact} named ${v.hitNamed} after ${v.speedAfterContactKmh?.toFixed?.(1)} km/h crossed ${v.centreCrossed}`);
  }
  console.log(`console errors: ${drive.errors.length}`);
}
console.log(`shots exit ${s1}, drive exit ${s2}`);
process.exit(s1 || s2 ? 1 : 0);
