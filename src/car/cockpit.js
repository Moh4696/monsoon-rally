// Cockpit and dash. Placeholder: dash, steering wheel and a roll cage hoop.

import * as THREE from 'three';
import { CAR } from '../lib/carSpec.js';

let wheel, needleRpm, needleKmh;

export function build(ctx) {
  const g = new THREE.Group();
  g.name = 'cockpit';
  const dark = new THREE.MeshStandardMaterial({ color: 0x15181a, roughness: 0.85 });
  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.26, 0.42), dark);
  dash.position.set(0, CAR.dashTopY - 0.13, -0.72);
  g.add(dash);
  wheel = new THREE.Mesh(new THREE.TorusGeometry(CAR.steeringWheel.radius, 0.018, 8, 28), dark);
  wheel.position.set(CAR.steeringWheel.x, CAR.steeringWheel.y, CAR.steeringWheel.z);
  wheel.rotation.x = -CAR.steeringWheel.tilt;
  g.add(wheel);
  // gauges
  const face = new THREE.MeshStandardMaterial({ color: 0x0c0d0e, roughness: 0.5 });
  const red = new THREE.MeshBasicMaterial({ color: 0xff5a1e });
  for (const [x, name] of [[CAR.steeringWheel.x - 0.13, 'rpm'], [CAR.steeringWheel.x + 0.13, 'kmh']]) {
    const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.01, 24).rotateX(Math.PI / 2), face);
    dial.position.set(x, CAR.dashTopY - 0.08, -0.5);
    g.add(dial);
    const n = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.055, 0.004).translate(0, 0.024, 0), red);
    n.position.set(x, CAR.dashTopY - 0.08, -0.49);
    g.add(n);
    if (name === 'rpm') needleRpm = n;
    else needleKmh = n;
  }
  const cage = new THREE.MeshStandardMaterial({ color: 0x9aa0a3, roughness: 0.4, metalness: 0.8 });
  for (const x of [-0.62, 0.62]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.0, 8), cage);
    bar.position.set(x, 0.95, 0.3);
    g.add(bar);
  }
  const hoop = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.24, 8).rotateZ(Math.PI / 2), cage);
  hoop.position.set(0, 1.32, 0.3);
  g.add(hoop);
  ctx.car.root.add(g);
  ctx.car.cockpit = g;
}

export function update(dt, ctx) {
  const car = ctx.car;
  wheel.rotation.z = -car.steerAngle * 9;
  needleRpm.rotation.z = -(car.rpm / 8000) * 4.4 + 2.2;
  needleKmh.rotation.z = -(Math.min(220, car.kmh) / 220) * 4.4 + 2.2;
}
