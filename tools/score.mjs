#!/usr/bin/env node
// tools/score.mjs: print the mechanical half of the rubric for one iteration
// (the numbers from drive.json and gamecheck.json), so only the visual items
// need eyes.
//
//   node tools/score.mjs --iter 3

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const tag = arg('tag', '');
const iter = arg('iter', '1');
const dir = path.join(ROOT, 'shots', tag, `iter_${iter}`);
const read = (f) => (fs.existsSync(path.join(dir, f)) ? JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) : null);

const drive = read('drive.json');
const check = read('gamecheck.json');
const shots = read('shots.json');
const out = { iter, items: {} };
const mark = (n, ok, evidence) => {
  out.items[n] = { pass: !!ok, evidence };
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}  ${evidence}`);
};

console.log(`=== iteration ${iter} ===`);
if (shots) {
  console.log(`renderer: ${shots.gpu}`);
  console.log(`console errors in shots: ${shots.errors.length}${shots.errors.length ? ' -> ' + shots.errors[0].slice(0, 160) : ''}`);
  for (const v of shots.views || []) {
    const s = shots.stats;
    void s;
    void v;
  }
}
if (drive) {
  const f = drive.fps;
  mark('10 fps p5 >= 60', f.p5 >= 59.5, `p5 ${f.p5.toFixed(1)} p50 ${f.p50.toFixed(1)} frame p95 ${f.frameMsP95.toFixed(1)} ms`);
  const j = drive.jitter.rmsCm;
  const pen = drive.stage.maxPenetration * 100;
  const imp = Object.entries(drive.impacts);
  const impOk = imp.every(([, v]) => v.contact && v.speedAfterContactKmh != null && v.speedAfterContactKmh < 15 && v.centreCrossed === false);
  const impTxt = imp.map(([k, v]) => `${k.replace('impact_', '')} ${v.contact ? v.speedAfterContactKmh.toFixed(1) : 'no contact'} km/h${v.centreCrossed ? ' CROSSED' : ''}`).join(', ');
  mark('11 drives right', j < 1.5 && pen < 2 && impOk && drive.spline.continuous && drive.spline.roadRunsToGate && drive.stage.finished,
    `jitter ${j.toFixed(2)} cm, penetration ${pen.toFixed(2)} cm, ${impTxt}, spline ${drive.spline.continuous ? 'continuous' : 'BROKEN'}, ${drive.stage.finished ? 'finished in ' + drive.stage.time.toFixed(1) + ' s' : 'DNF'}`);
  console.log(`  (drive console errors: ${drive.errors.length})`);
} else {
  console.log('  no drive.json');
}
if (check) {
  const failed = check.results.filter((r) => !r.ok);
  mark('12 game works', failed.length === 0 && check.errors.length === 0, `${check.results.length - failed.length}/${check.results.length} checks${failed.length ? ' failed: ' + failed.map((f) => f.name).join('; ') : ''}`);
} else {
  console.log('  no gamecheck.json (run tools/gamecheck.mjs --iter ' + iter + ')');
}
const total = Object.values(out.items).filter((i) => i.pass).length;
console.log(`mechanical items passing: ${total}/${Object.keys(out.items).length}`);
fs.writeFileSync(path.join(dir, 'score.json'), JSON.stringify(out, null, 2));
