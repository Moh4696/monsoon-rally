// One-off diagnostic: which surface owns the blown glow in a named view?
// Raycasts a grid of pixels around a given screen point and reports the hit
// objects, then hides each candidate and reports the peak luminance.
import { chromium } from 'playwright';

const view = process.argv[2] || 'chase';
const cx = Number(process.argv[3] || 940);
const cy = Number(process.argv[4] || 500);
const half = Number(process.argv[5] || 110);

const b = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
p.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await p.goto('http://localhost:9141/?dpr=1');
await p.waitForFunction(() => window.__ctx && window.__ctx.ready, null, { timeout: 120000 });
await p.evaluate((v) => window.debugAPI.setView(v), view);
await p.waitForTimeout(1500);

const hits = await p.evaluate(
  ({ cx, cy, half }) => {
    const c = window.__ctx;
    const T = window.__THREE;
    const rc = new T.Raycaster();
    const out = {};
    const cam = c.camera;
    const W = window.innerWidth, H = window.innerHeight;
    for (let y = cy - half; y <= cy + half; y += 20) {
      for (let x = cx - half; x <= cx + half; x += 20) {
        rc.setFromCamera(new T.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), cam);
        const r = rc.intersectObjects(c.scene.children, true).filter((h) => h.object.visible)[0];
        const k = r
          ? `${r.object.name || r.object.type}|${r.object.material?.type || '?'}|${r.object.material?.name || ''}`
          : 'sky';
        out[k] = out[k] || { n: 0, d: [] };
        out[k].n++;
        if (r) out[k].d.push(Math.round(r.distance));
      }
    }
    for (const k in out) {
      out[k].d = [...new Set(out[k].d)].slice(0, 6).join(',');
    }
    return out;
  },
  { cx, cy, half },
);
console.log('raycast hits around', cx, cy);
console.log(JSON.stringify(hits, null, 1));

const peak = () =>
  p.evaluate(
    ({ cx, cy, half }) => {
      const c = window.__ctx;
      c.render();
      const cv = document.getElementById('view');
      const t = document.createElement('canvas');
      t.width = 192;
      t.height = 108;
      const g = t.getContext('2d');
      g.drawImage(cv, 0, 0, 192, 108);
      const x0 = Math.round(((cx - half) / 1920) * 192), x1 = Math.round(((cx + half) / 1920) * 192);
      const y0 = Math.round(((cy - half) / 1080) * 108), y1 = Math.round(((cy + half) / 1080) * 108);
      const d = g.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data;
      let m = 0, at = 0;
      for (let i = 0; i < d.length; i += 4) {
        const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
        if (l > m) { m = l; at = i / 4; }
      }
      return { peak: Math.round(m), x: x0 + (at % Math.max(1, x1 - x0)), y: y0 + Math.floor(at / Math.max(1, x1 - x0)) };
    },
    { cx, cy, half },
  );
console.log('baseline', JSON.stringify(await peak()));
const cands = ['terrain', 'road', 'flora', 'props', 'sky', 'weather'];
for (const k of cands) {
  const ok = await p.evaluate((kk) => {
    const c = window.__ctx;
    const o = c[kk]?.group || c[kk]?.root || c[kk]?.object;
    if (!o) return false;
    o.visible = false;
    return true;
  }, k);
  if (!ok) { console.log('no group for', k); continue; }
  await p.waitForTimeout(250);
  console.log('hide', k, '->', JSON.stringify(await peak()));
  await p.evaluate((kk) => {
    const c = window.__ctx;
    const o = c[kk]?.group || c[kk]?.root || c[kk]?.object;
    o.visible = true;
  }, k);
}
for (const k of ['body', 'cockpit', 'lights', 'wheels']) {
  await p.evaluate((kk) => {
    const o = window.__ctx.car[kk];
    if (o) o.visible = false;
  }, k);
  await p.waitForTimeout(250);
  console.log('hide car.' + k, '->', JSON.stringify(await peak()));
  await p.evaluate((kk) => {
    const o = window.__ctx.car[kk];
    if (o) o.visible = true;
  }, k);
}
await p.evaluate(() => { window.__ctx.post.bloom.enabled = false; });
await p.waitForTimeout(250);
console.log('bloom off ->', JSON.stringify(await peak()));
await b.close();
