import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on('pageerror', e => console.log('[pageerror]', String(e).slice(0,300)));
await p.goto('http://localhost:9141/?dpr=1&lookdev=road');
await p.waitForFunction(() => window.__ctx && window.__ctx.ready, null, { timeout: 120000 });
await p.evaluate(() => {
  const c = window.__ctx;
  c.debugView = { pos: { x: 8, y: 22, z: 0.01, clone() { return this; } }, target: { x: 8, y: 0, z: 0 }, fov: 40 };
});
await p.waitForTimeout(1500);
await p.screenshot({ path: '/tmp/top.png' });
const info = await p.evaluate(() => {
  const c = window.__ctx;
  const g = (x, z) => +c.heightAt(x, z).toFixed(3);
  const roadY = (s, d) => +c.stage.roadY(s, d).toFixed(3);
  return { h0: g(0,0), h2: g(2,0), h4: g(4,0), h6: g(6,0), h10: g(10,0), roadY0: roadY(0,0), roadY2: roadY(0,2),
    ribbonVisible: c.road.ribbon.visible, ribbonChildren: c.road.ribbon.children.length };
});
console.log(JSON.stringify(info));
await b.close();
