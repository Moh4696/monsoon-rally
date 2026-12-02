// Lights, glass, wipers and windscreen rain. Placeholder: headlamps with a
// spot light, tail lamps, light pod lamps, glass and two wiper blades.

import * as THREE from 'three';
import { CAR, WIPER } from '../lib/carSpec.js';

let spots = [], podLamps = [], podSpot, tailMat, wipers = [];

export function build(ctx) {
  const g = new THREE.Group();
  g.name = 'lights';
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xdfeaff, emissiveIntensity: 2.2, roughness: 0.2 });
  tailMat = new THREE.MeshStandardMaterial({ color: 0x5a0d0a, emissive: 0xff1a10, emissiveIntensity: 0.6, roughness: 0.4 });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0c1418,
    roughness: 0.05,
    metalness: 0,
    transparent: true,
    opacity: 0.28,
    envMapIntensity: 1.4,
  });
  // headlamps
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(CAR.headlamp.radius, CAR.headlamp.radius, 0.04, 20).rotateX(Math.PI / 2), lampMat);
    m.position.set(sx * CAR.headlamp.x, CAR.headlamp.y, CAR.headlamp.z);
    g.add(m);
    const s = new THREE.SpotLight(0xdfe8ff, 0, 90, 0.5, 0.6, 1.4);
    s.position.set(sx * CAR.headlamp.x, CAR.headlamp.y, CAR.headlamp.z - 0.05);
    s.target.position.set(sx * 1.2, CAR.headlamp.y - 1.4, CAR.headlamp.z - 30);
    g.add(s, s.target);
    spots.push(s);
  }
  spots[0].castShadow = true;
  spots[0].shadow.mapSize.set(1024, 1024);
  spots[0].shadow.camera.near = 0.5;
  spots[0].shadow.camera.far = 60;
  // light pod
  for (let i = 0; i < CAR.lightPod.count; i++) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(CAR.lightPod.lampRadius, CAR.lightPod.lampRadius, 0.05, 18).rotateX(Math.PI / 2), lampMat.clone());
    m.position.set(CAR.lightPod.x + (i - 1.5) * CAR.lightPod.spacing, CAR.lightPod.y, CAR.lightPod.z - 0.06);
    g.add(m);
    podLamps.push(m);
  }
  podSpot = new THREE.SpotLight(0xcfe0ff, 0, 120, 0.42, 0.5, 1.2);
  podSpot.position.set(0, CAR.lightPod.y, CAR.lightPod.z - 0.1);
  podSpot.target.position.set(0, CAR.lightPod.y - 1.2, CAR.lightPod.z - 40);
  g.add(podSpot, podSpot.target);
  // tail lamps
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(CAR.tailLamp.w, CAR.tailLamp.h, 0.03), tailMat);
    m.position.set(sx * CAR.tailLamp.x, CAR.tailLamp.y, CAR.tailLamp.z);
    g.add(m);
  }
  // glass
  const sg = new THREE.BufferGeometry();
  const b = CAR.screenBase, t = CAR.screenTop;
  sg.setAttribute('position', new THREE.Float32BufferAttribute([
    -b.halfWidth, b.y, b.z, b.halfWidth, b.y, b.z, t.halfWidth, t.y, t.z, -t.halfWidth, t.y, t.z,
  ], 3));
  sg.setIndex([0, 1, 2, 0, 2, 3]);
  sg.computeVertexNormals();
  const screen = new THREE.Mesh(sg, glass);
  g.add(screen);
  // wipers
  const wm = new THREE.MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.6 });
  for (const sx of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * 0.3 - 0.05, b.y + 0.01, b.z + 0.01);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.012, 0.02).translate(0.25, 0, 0), wm);
    pivot.add(blade);
    g.add(pivot);
    wipers.push(pivot);
  }
  ctx.car.root.add(g);
  ctx.car.lights = g;
  ctx.events.on('time', () => {});
  ctx.events.on('lightPod', () => {});
}

export function update(dt, ctx) {
  const car = ctx.car;
  const night = ctx.settings.time === 'night';
  const on = car.lightsOn ? 1 : 0;
  for (const s of spots) s.intensity = on * (night ? 420 : 90);
  const pod = car.lightPod && ctx.settings.lightPod ? 1 : 0;
  podSpot.intensity = pod * (night ? 620 : 140);
  for (const m of podLamps) m.material.emissiveIntensity = pod * 3;
  tailMat.emissiveIntensity = car.braking ? 3.2 : night ? 0.9 : 0.4;
  // wipers sweep on the game clock
  const ph = (ctx.clock.t % WIPER.period) / WIPER.period;
  const a = WIPER.parkAngle + (Math.sin(ph * Math.PI * 2 - Math.PI / 2) * 0.5 + 0.5) * WIPER.sweep;
  for (const p of wipers) p.rotation.y = -a;
}
