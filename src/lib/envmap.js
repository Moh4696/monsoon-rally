// PMREM environment built from the generated sky, so paint, glass and puddles
// reflect something real. The sky module owns `ctx.sky.envScene`: a Scene with
// the sky dome (and a dark ground hemisphere) centred on the origin.

import * as THREE from 'three';

export function createEnvironment(ctx) {
  const pmrem = new THREE.PMREMGenerator(ctx.renderer);
  let rt = null;
  function refresh() {
    const src = ctx.sky && ctx.sky.envScene;
    if (!src) return;
    const next = pmrem.fromScene(src, 0, 0.5, 6000);
    if (rt) rt.dispose();
    rt = next;
    ctx.scene.environment = rt.texture;
    ctx.scene.environmentIntensity = (ctx.sky && ctx.sky.envIntensity) ?? 1;
  }
  return {
    refresh,
    get texture() {
      return rt ? rt.texture : null;
    },
  };
}
