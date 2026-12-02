// Wheels, tyres, brakes and suspension parts. Placeholder: tyre + rim that
// follow the physics wheel state.

import * as THREE from 'three';
import { CAR, WHEELS } from '../lib/carSpec.js';

let groups = [];

export function build(ctx) {
  const tyreGeo = new THREE.CylinderGeometry(CAR.wheelRadius, CAR.wheelRadius, CAR.tyreWidth, 28, 1);
  tyreGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(CAR.wheelRadius * 0.62, CAR.wheelRadius * 0.62, CAR.tyreWidth + 0.01, 16, 1);
  rimGeo.rotateZ(Math.PI / 2);
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd9d6cf, roughness: 0.35, metalness: 0.8 });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.4, metalness: 0.9, emissive: 0xff3a10, emissiveIntensity: 0 });
  groups = [];
  for (let i = 0; i < 4; i++) {
    const hub = new THREE.Group();
    const steer = new THREE.Group();
    const spin = new THREE.Group();
    const tyre = new THREE.Mesh(tyreGeo, tyreMat);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.02, 20).rotateZ(Math.PI / 2), discMat.clone());
    disc.position.x = -WHEELS[i].side * 0.05;
    tyre.castShadow = true;
    spin.add(tyre, rim, disc);
    steer.add(spin);
    hub.add(steer);
    ctx.car.root.add(hub);
    groups.push({ hub, steer, spin, disc });
  }
  ctx.car.wheelMeshes = groups;
}

export function update(dt, ctx) {
  for (let i = 0; i < 4; i++) {
    const w = ctx.car.wheels[i];
    const g = groups[i];
    g.hub.position.copy(w.local);
    g.steer.rotation.y = w.steerAngle;
    g.spin.rotation.x = -w.spinAngle;
    g.disc.material.emissiveIntensity = w.brakeHeat * 2.2;
  }
}
