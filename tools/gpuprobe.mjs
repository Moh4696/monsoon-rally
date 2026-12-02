import { chromium } from 'playwright';
const flagSets = {
  'angle-metal': ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
};
for (const [name, args] of Object.entries(flagSets)) {
  for (const headless of [true]) {
    try {
      const browser = await chromium.launch({ headless, args, channel: undefined });
      const page = await browser.newPage();
      await page.goto('about:blank');
      const info = await page.evaluate(() => {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2');
        if (!gl) return { err: 'no webgl2' };
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
          renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
          maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
          floatRT: !!gl.getExtension('EXT_color_buffer_float'),
          halfFloatLinear: !!gl.getExtension('OES_texture_float_linear'),
        };
      });
      console.log(name, 'headless=' + headless, JSON.stringify(info));
      await browser.close();
    } catch (e) { console.log(name, 'FAILED', String(e).slice(0, 300)); }
  }
}
