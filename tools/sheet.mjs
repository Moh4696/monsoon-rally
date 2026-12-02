#!/usr/bin/env node
// tools/sheet.mjs: build a contact sheet of one iteration's shots so all eight
// named views can be judged at a glance (and cheaply).
//
//   node tools/sheet.mjs --iter 3          -> shots/iter_3/sheet.png
//   node tools/sheet.mjs --iter 3 --cols 2 -> bigger tiles

import { chromium } from 'playwright';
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
const cols = Number(arg('cols', 4));
const dir = path.join(ROOT, 'shots', tag, `iter_${iter}`);
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.png') && !f.startsWith('sheet') && !f.startsWith('game_'))
  .sort();
if (!files.length) {
  console.error('no shots in ' + dir);
  process.exit(1);
}
const tile = Math.floor(1920 / cols);
const rows = Math.ceil(files.length / cols);
const html = `<!doctype html><html><body style="margin:0;background:#111;display:grid;grid-template-columns:repeat(${cols},${tile}px);font:12px system-ui;color:#ddd">
${files
  .map(
    (f) => `<div style="position:relative;width:${tile}px;height:${Math.round((tile * 9) / 16)}px;overflow:hidden">
<img src="data:image/png;base64,${fs.readFileSync(path.join(dir, f)).toString('base64')}" style="width:100%;height:100%;object-fit:cover">
<span style="position:absolute;left:4px;top:3px;background:#000a;padding:1px 5px;border-radius:3px">${f.replace('.png', '')}</span></div>`
  )
  .join('')}
</body></html>`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: Math.round((tile * 9 * rows) / 16) }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.waitForTimeout(300);
const out = path.join(dir, 'sheet.png');
await page.screenshot({ path: out });
await browser.close();
console.log(`${path.relative(ROOT, out)}  (${files.length} views, ${cols} columns)`);
