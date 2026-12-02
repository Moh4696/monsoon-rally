// Stage props: start and finish controls, boards, tape, walls, the shed, the gate.
// Placeholder: boxes with colliders, including the named impact test anchors.

import * as THREE from 'three';
import { applyWetness } from '../lib/materials.js';

function box(w, h, d, mat, x, y, z, ry = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y + h / 2, z);
  m.rotation.y = ry;
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function build(ctx) {
  const st = ctx.stage;
  const scene = ctx.scene;
  const f = st.features;
  const p = {};
  const white = new THREE.MeshStandardMaterial({ color: 0xd8d5cc, roughness: 0.7 });
  const red = new THREE.MeshStandardMaterial({ color: 0xb5281c, roughness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f31, roughness: 0.8 });
  const stone = new THREE.MeshStandardMaterial({ color: 0x55585a, roughness: 0.95 });
  const tin = new THREE.MeshStandardMaterial({ color: 0x6c7377, roughness: 0.55, metalness: 0.6 });
  for (const m of [white, red, dark, stone, tin]) applyWetness(m, { amount: 0.6 });

  const at = (s, d) => {
    st.sample(s, p);
    const x = p.x + p.rx * d, z = p.z + p.rz * d;
    return { x, z, y: ctx.heightAt(x, z), ry: -p.h };
  };

  // start control: timing board and countdown lights
  {
    const a = at(f.startLine, 0);
    scene.add(box(7.2, 0.5, 0.3, red, a.x, a.y + 3.4, a.z, a.ry));
    for (const sx of [-3.5, 3.5]) {
      const b = at(f.startLine, sx);
      scene.add(box(0.22, 3.4, 0.22, dark, b.x, b.y, b.z, b.ry));
      ctx.colliders.add({ type: 'capsule', x: b.x, z: b.z, r: 0.16, y0: b.y - 1, y1: b.y + 3.4, name: 'start_post' });
    }
    const c = at(f.startLine - 1.2, -3.4);
    scene.add(box(0.3, 1.1, 0.3, dark, c.x, c.y, c.z, c.ry));
  }
  // finish and stop boards
  for (const [s, mat] of [[f.finish, red], [f.stop, white]]) {
    const a = at(s, -p.halfWidth - 1.2);
    scene.add(box(0.12, 2.2, 0.12, dark, a.x, a.y, a.z, a.ry));
    scene.add(box(1.3, 0.8, 0.08, mat, a.x, a.y + 1.5, a.z, a.ry));
    ctx.colliders.add({ type: 'capsule', x: a.x, z: a.z, r: 0.12, y0: a.y - 1, y1: a.y + 2.2, name: 'board_post' });
  }
  // the closed gate at the end of the road, and the service gate behind the start
  for (const [s, name] of [[f.gate, 'gate'], [f.serviceGate, 'serviceGate']]) {
    st.sample(s, p);
    const hw = p.halfWidth + 1.2;
    const cx = p.x, cz = p.z, cy = ctx.heightAt(cx, cz);
    scene.add(box(hw * 2, 1.5, 0.14, tin, cx, cy + 0.1, cz, -p.h));
    ctx.colliders.add({ type: 'box', x: cx, z: cz, hx: hw, hz: 0.25, angle: Math.atan2(p.rz, p.rx), y0: cy - 1, y1: cy + 1.8, name });
  }
  // estate shed with a warm lamp
  {
    const a = at(f.shed.s, f.shed.side * f.shed.offset);
    scene.add(box(7, 3, 5, stone, a.x, a.y - 0.3, a.z, a.ry));
    scene.add(box(7.6, 0.3, 5.6, tin, a.x, a.y + 2.7, a.z, a.ry));
    ctx.colliders.add({ type: 'box', x: a.x, z: a.z, hx: 3.5, hz: 2.5, angle: Math.atan2(Math.cos(a.ry), -Math.sin(a.ry)), y0: a.y - 2, y1: a.y + 3.2, name: 'shed' });
    const lamp = new THREE.PointLight(0xffa24a, 60, 26, 2);
    lamp.position.set(a.x, a.y + 2.5, a.z);
    scene.add(lamp);
    ctx.shedLamp = lamp;
  }
  // stone wall on the ridge, 4.2 m left of the centreline: the wall impact test
  {
    st.sample(300, p);
    const s0 = 285, s1 = 315;
    st.sample(s0, p);
    const x0 = p.x + p.rx * -4.2, z0 = p.z + p.rz * -4.2;
    st.sample(s1, p);
    const x1 = p.x + p.rx * -4.2, z1 = p.z + p.rz * -4.2;
    const y = Math.min(ctx.heightAt(x0, z0), ctx.heightAt(x1, z1));
    const len = Math.hypot(x1 - x0, z1 - z0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    scene.add(box(len, 1.1, 0.5, stone, cx, y - 0.2, cz, -Math.atan2(z1 - z0, x1 - x0)));
    ctx.colliders.addWall(x0, z0, x1, z1, 0.5, y - 2, y + 1.2, 'impact_wall');
  }
  // marker posts along the verge
  for (let s = st.sMin + 30; s < st.sMax - 30; s += 45) {
    st.sample(s, p);
    for (const side of [-1, 1]) {
      const d = side * (p.halfWidth + 1.4);
      const x = p.x + p.rx * d, z = p.z + p.rz * d, y = ctx.heightAt(x, z);
      scene.add(box(0.1, 1.0, 0.1, white, x, y, z, -p.h));
      ctx.colliders.add({ type: 'capsule', x, z, r: 0.09, y0: y - 1, y1: y + 1.0, name: 'post' });
    }
  }
  ctx.props = { ready: true };
}

export function update(dt, ctx) {}
