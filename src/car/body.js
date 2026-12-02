// Car body and livery. Placeholder: a boxy hatchback shell with clearcoat paint.

import * as THREE from 'three';
import { CAR } from '../lib/carSpec.js';
import { applyWetness } from '../lib/materials.js';

export function build(ctx) {
  const g = new THREE.Group();
  g.name = 'body';
  const paint = new THREE.MeshPhysicalMaterial({
    color: 0xe9e4d8,
    roughness: 0.42,
    metalness: 0.0,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
  });
  applyWetness(paint, { amount: 0.35, darken: 0.9, gloss: 0.08, up: 0.4 });
  const teal = new THREE.MeshPhysicalMaterial({ color: 0x0f6f72, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.15 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x14171a, roughness: 0.75 });

  const shell = new THREE.Mesh(new THREE.BoxGeometry(CAR.width, 0.62, CAR.length), paint);
  shell.position.set(0, 0.24 + 0.31, (CAR.frontZ + CAR.rearZ) / 2);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(CAR.width - 0.14, 0.46, 2.05), paint);
  cabin.position.set(0, 0.86 + 0.23, 0.35);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(CAR.width + 0.01, 0.12, CAR.length * 0.86), teal);
  stripe.position.set(0, 0.62, (CAR.frontZ + CAR.rearZ) / 2);
  const bumpF = new THREE.Mesh(new THREE.BoxGeometry(CAR.width + 0.04, 0.2, 0.16), trim);
  bumpF.position.set(0, 0.36, CAR.frontZ - 0.02);
  const bumpR = bumpF.clone();
  bumpR.position.z = CAR.rearZ + 0.02;
  for (const m of [shell, cabin, stripe, bumpF, bumpR]) {
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  ctx.car.root.add(g);
  ctx.car.body = g;
}

export function update(dt, ctx) {}
