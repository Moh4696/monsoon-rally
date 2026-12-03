// Varuna S16 cockpit: dash, binnacle with live instruments, steering wheel,
// seats, door cards, gear and handbrake levers, floor.
//
// The roll cage and A-pillars belong to body.js and the glass to lights.js:
// nothing here passes through the CAGE tubes, and the view forward from
// CAR.driverEye stays clear above the binnacle.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR, CAGE, SEAT, GAUGES } from '../lib/carSpec.js';
import { applyWetness } from '../lib/materials.js';
import { paintTexture } from '../lib/canvasTex.js';

const DASH_Z0 = CAR.screenBase.z + 0.02; // front edge, under the screen base
const DASH_Z1 = -0.66; // rear edge, just in front of the cage's front hoop
const DASH_Y = CAR.dashTopY;
const BIN = { x: CAR.steeringWheel.x, y: DASH_Y + 0.045, z: -0.635, tilt: -0.2 };

function box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

function dialTexture(kind) {
  return paintTexture(
    512,
    512,
    (g, W, H) => {
      g.fillStyle = '#0b0c0d';
      g.fillRect(0, 0, W, H);
      const cx = W / 2, cy = H / 2, r = W * 0.44;
      // face
      const grad = g.createRadialGradient(cx, cy, 10, cx, cy, r);
      grad.addColorStop(0, '#1c1f22');
      grad.addColorStop(1, '#0e1012');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(cx, cy, r, 0, 6.2832);
      g.fill();
      g.strokeStyle = '#6f7477';
      g.lineWidth = 6;
      g.stroke();
      const max = kind === 'tacho' ? GAUGES.rpmMax / 1000 : GAUGES.kmhMax;
      const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
      // redline arc on the tacho
      if (kind === 'tacho') {
        g.strokeStyle = '#d8402c';
        g.lineWidth = 16;
        g.beginPath();
        g.arc(cx, cy, r * 0.86, a0 + (a1 - a0) * (GAUGES.rpmLimit / GAUGES.rpmMax), a1);
        g.stroke();
      }
      const steps = kind === 'tacho' ? 8 : 11;
      for (let i = 0; i <= steps * (kind === 'tacho' ? 2 : 4); i++) {
        const f = i / (steps * (kind === 'tacho' ? 2 : 4));
        const a = a0 + (a1 - a0) * f;
        const major = i % (kind === 'tacho' ? 2 : 4) === 0;
        g.strokeStyle = '#e8e4d8';
        g.lineWidth = major ? 7 : 3;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * r * (major ? 0.72 : 0.8), cy + Math.sin(a) * r * (major ? 0.72 : 0.8));
        g.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92);
        g.stroke();
        if (major) {
          const v = (i / (steps * (kind === 'tacho' ? 2 : 4))) * max;
          g.fillStyle = '#e8e4d8';
          g.font = '700 40px system-ui, Helvetica, Arial, sans-serif';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(String(Math.round(v)), cx + Math.cos(a) * r * 0.56, cy + Math.sin(a) * r * 0.56);
        }
      }
      g.fillStyle = '#9aa0a3';
      g.font = '700 26px system-ui, Helvetica, Arial, sans-serif';
      g.textAlign = 'center';
      g.fillText(kind === 'tacho' ? 'x1000 rpm' : 'km/h', cx, cy + r * 0.42);
      g.fillStyle = '#0f6f72';
      g.font = '800 30px system-ui, Helvetica, Arial, sans-serif';
      g.fillText('VARUNA', cx, cy - r * 0.34);
    },
    { wrap: THREE.ClampToEdgeWrapping, aniso: 8 }
  );
}

let group, wheelSpin, needleRpm, needleKmh, shiftMat, tripCanvas, tripTex, tripLast = -1;
let faceMats = [];
const RAD = Math.PI / 180;

export function build(ctx) {
  group = new THREE.Group();
  group.name = 'cockpit';

  const flock = new THREE.MeshStandardMaterial({ color: 0x4b5057, roughness: 0.97, metalness: 0 });
  const flockLight = new THREE.MeshStandardMaterial({ color: 0x626870, roughness: 0.95 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8a9094, roughness: 0.35, metalness: 0.85 });
  const suede = new THREE.MeshStandardMaterial({ color: 0x34383c, roughness: 0.92 });
  const teal = new THREE.MeshStandardMaterial({ color: 0x0f6f72, roughness: 0.45, metalness: 0.3 });
  const seatMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    map: paintTexture(128, 128, (g, W, H) => {
      g.fillStyle = '#464d55';
      g.fillRect(0, 0, W, H);
      g.strokeStyle = 'rgba(255,255,255,0.07)';
      for (let i = 0; i < W; i += 4) {
        g.beginPath();
        g.moveTo(i, 0);
        g.lineTo(i, H);
        g.moveTo(0, i);
        g.lineTo(W, i);
        g.stroke();
      }
    }),
  });
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x2c3033, roughness: 0.8, metalness: 0.3 });
  for (const m of [flock, flockLight, suede, seatMat, floorMat]) applyWetness(m, { amount: 0.2, up: 0.2 });

  const add = (geo, mat, shadow = false) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = shadow;
    m.receiveShadow = true;
    group.add(m);
    return m;
  };

  // --- dash ---
  const dash = [];
  const dLen = DASH_Z1 - DASH_Z0;
  const dMid = (DASH_Z0 + DASH_Z1) / 2;
  dash.push(box(1.46, 0.2, dLen, 0, DASH_Y - 0.1, dMid));
  dash.push(box(1.46, 0.025, dLen + 0.02, 0, DASH_Y + 0.008, dMid));
  // lower fascia and knee bar
  dash.push(box(1.4, 0.16, 0.04, 0, DASH_Y - 0.28, DASH_Z1 - 0.03));
  dash.push(box(1.46, 0.03, 0.05, 0, DASH_Y - 0.2, DASH_Z1 + 0.02));
  // binnacle hood over the instruments
  dash.push(box(0.44, 0.02, 0.2, BIN.x, DASH_Y + 0.115, BIN.z - 0.06));
  dash.push(box(0.02, 0.11, 0.2, BIN.x - 0.21, DASH_Y + 0.06, BIN.z - 0.06));
  dash.push(box(0.02, 0.11, 0.2, BIN.x + 0.21, DASH_Y + 0.06, BIN.z - 0.06));
  dash.push(box(0.44, 0.11, 0.02, BIN.x, DASH_Y + 0.06, BIN.z - 0.16));
  add(mergeGeometries(dash), flock);
  // a flocked anti-glare pad on top of the dash
  add(box(1.3, 0.012, dLen - 0.06, 0, DASH_Y + 0.026, dMid), flockLight);
  // a rolled edge along the top of the fascia, so the dash is not one hard slab
  {
    const roll = new THREE.CylinderGeometry(0.022, 0.022, 1.44, 14);
    roll.rotateZ(Math.PI / 2);
    roll.translate(0, DASH_Y + 0.004, DASH_Z1 + 0.006);
    add(roll, flockLight);
  }
  // --- fascia detail: vents, a switch panel, a kill switch ------------------
  {
    const dark = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6, metalness: 0.2 });
    const panel = new THREE.MeshStandardMaterial({ color: 0x33373b, roughness: 0.5, metalness: 0.55 });
    const red = new THREE.MeshStandardMaterial({ color: 0xb3160f, roughness: 0.35, metalness: 0.1 });
    const z = DASH_Z1 + 0.012;
    // vents either side of the binnacle
    const vents = [], slats = [];
    for (const x of [0.63, 0.08]) {
      vents.push(box(0.15, 0.052, 0.012, x, DASH_Y - 0.085, z));
      for (let i = 0; i < 4; i++) slats.push(box(0.14, 0.004, 0.016, x, DASH_Y - 0.105 + i * 0.013, z + 0.004, 0.5));
    }
    add(mergeGeometries(vents), dark);
    add(mergeGeometries(slats), panel);
    // switch panel with toggles and a kill switch, low on the fascia
    add(box(0.26, 0.075, 0.014, 0.08, DASH_Y - 0.175, z), panel);
    const toggles = [];
    for (let i = 0; i < 5; i++) {
      const t = new THREE.CylinderGeometry(0.0045, 0.0045, 0.026, 8);
      t.rotateX(0.9);
      t.translate(0.08 - 0.09 + i * 0.03, DASH_Y - 0.168, z + 0.016);
      toggles.push(t);
    }
    add(mergeGeometries(toggles), metal);
    const kill = new THREE.CylinderGeometry(0.013, 0.013, 0.018, 14);
    kill.rotateX(Math.PI / 2);
    kill.translate(0.08 + 0.09, DASH_Y - 0.175, z + 0.012);
    add(kill, red);
  }

  // --- instruments ---
  const bin = new THREE.Group();
  bin.position.set(BIN.x, BIN.y, BIN.z);
  bin.rotation.x = BIN.tilt;
  group.add(bin);
  const faceGeo = new THREE.CircleGeometry(0.068, 40);
  const tacho = new THREE.MeshStandardMaterial({ map: dialTexture('tacho'), roughness: 0.35, emissive: 0xffffff, emissiveMap: null, emissiveIntensity: 0.25 });
  const speedo = new THREE.MeshStandardMaterial({ map: dialTexture('speedo'), roughness: 0.35, emissive: 0xffffff, emissiveIntensity: 0.25 });
  tacho.emissiveMap = tacho.map;
  speedo.emissiveMap = speedo.map;
  faceMats = [tacho, speedo];
  const f1 = new THREE.Mesh(faceGeo, tacho);
  f1.position.set(-0.082, 0, 0.004);
  const f2 = new THREE.Mesh(faceGeo, speedo);
  f2.position.set(0.082, 0, 0.004);
  bin.add(f1, f2);
  // bezels
  const bez = [];
  for (const x of [-0.082, 0.082]) {
    const t = new THREE.TorusGeometry(0.07, 0.005, 8, 40);
    t.translate(x, 0, 0.006);
    bez.push(t);
  }
  bin.add(new THREE.Mesh(mergeGeometries(bez), metal));
  // needles
  const needleGeo = new THREE.BoxGeometry(0.005, 0.058, 0.003);
  needleGeo.translate(0, 0.024, 0);
  const needleMat = new THREE.MeshStandardMaterial({ color: 0xff5a1e, emissive: 0xff5a1e, emissiveIntensity: 0.9, roughness: 0.4 });
  needleRpm = new THREE.Mesh(needleGeo, needleMat);
  needleRpm.position.set(-0.082, 0, 0.009);
  needleKmh = new THREE.Mesh(needleGeo, needleMat);
  needleKmh.position.set(0.082, 0, 0.009);
  const caps = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.006, 16).rotateX(Math.PI / 2), metal);
  caps.position.set(0, 0, 0.01);
  bin.add(needleRpm, needleKmh, caps);
  // trip meter: a small display that reads ctx.car.odo
  tripCanvas = document.createElement('canvas');
  tripCanvas.width = 256;
  tripCanvas.height = 64;
  tripTex = new THREE.CanvasTexture(tripCanvas);
  tripTex.colorSpace = THREE.SRGBColorSpace;
  const trip = new THREE.Mesh(
    new THREE.PlaneGeometry(0.1, 0.025),
    new THREE.MeshStandardMaterial({ map: tripTex, emissive: 0xffffff, emissiveMap: tripTex, emissiveIntensity: 0.6, roughness: 0.3 })
  );
  trip.position.set(0, -0.045, 0.006);
  bin.add(trip);
  // shift light
  shiftMat = new THREE.MeshStandardMaterial({ color: 0x400a06, emissive: 0xff2a10, emissiveIntensity: 0, roughness: 0.3 });
  const shift = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.012, 16).rotateX(Math.PI / 2), shiftMat);
  shift.position.set(0, 0.088, 0.01);
  bin.add(shift);

  // --- steering wheel ---
  const wheel = new THREE.Group();
  wheel.position.set(CAR.steeringWheel.x, CAR.steeringWheel.y, CAR.steeringWheel.z);
  wheel.rotation.x = -CAR.steeringWheel.tilt;
  wheelSpin = new THREE.Group();
  wheel.add(wheelSpin);
  group.add(wheel);
  const rim = new THREE.TorusGeometry(CAR.steeringWheel.radius, 0.017, 10, 36);
  wheelSpin.add(new THREE.Mesh(rim, suede));
  const spokes = [];
  for (const a of [0, Math.PI, -Math.PI / 2]) {
    const s = new THREE.BoxGeometry(0.035, CAR.steeringWheel.radius - 0.02, 0.012);
    s.translate(0, (CAR.steeringWheel.radius - 0.02) / 2 + 0.01, -0.012);
    s.rotateZ(a);
    spokes.push(s);
  }
  wheelSpin.add(new THREE.Mesh(mergeGeometries(spokes), metal));
  const boss = new THREE.CylinderGeometry(0.045, 0.05, 0.03, 20);
  boss.rotateX(Math.PI / 2);
  boss.translate(0, 0, -0.02);
  wheelSpin.add(new THREE.Mesh(boss, flock));
  // a teal marker at twelve o'clock
  const mark = new THREE.BoxGeometry(0.02, 0.022, 0.036);
  mark.translate(0, CAR.steeringWheel.radius, 0);
  wheelSpin.add(new THREE.Mesh(mark, teal));
  // column
  const col = new THREE.CylinderGeometry(0.03, 0.036, 0.3, 12);
  col.rotateX(Math.PI / 2);
  col.translate(0, 0, -0.17);
  wheel.add(new THREE.Mesh(col, flock));

  // --- seats ---
  const seats = [];
  for (const sx of [SEAT.x, -SEAT.x]) {
    seats.push(box(SEAT.width, 0.11, 0.46, sx, SEAT.y - 0.06, SEAT.z + 0.02));
    seats.push(box(SEAT.width + 0.02, 0.08, 0.08, sx, SEAT.y - 0.02, SEAT.z - 0.2));
    // bolsters
    seats.push(box(0.06, 0.14, 0.42, sx - SEAT.width / 2 + 0.02, SEAT.y + 0.01, SEAT.z + 0.02));
    seats.push(box(0.06, 0.14, 0.42, sx + SEAT.width / 2 - 0.02, SEAT.y + 0.01, SEAT.z + 0.02));
    // back
    seats.push(box(SEAT.width, SEAT.backHeight, 0.09, sx, SEAT.y + 0.28, SEAT.z + 0.27, -0.18));
    seats.push(box(0.07, 0.5, 0.12, sx - SEAT.width / 2 + 0.02, SEAT.y + 0.26, SEAT.z + 0.24, -0.18));
    seats.push(box(0.07, 0.5, 0.12, sx + SEAT.width / 2 - 0.02, SEAT.y + 0.26, SEAT.z + 0.24, -0.18));
    // headrest
    seats.push(box(0.24, 0.16, 0.08, sx, SEAT.y + 0.66, SEAT.z + 0.34, -0.18));
  }
  // rear bench
  seats.push(box(1.2, 0.1, 0.4, 0, 0.42, 1.05));
  seats.push(box(1.2, 0.5, 0.09, 0, 0.72, 1.28, -0.15));
  add(mergeGeometries(seats), seatMat, true);
  // harness straps
  const straps = [];
  for (const sx of [SEAT.x, -SEAT.x]) {
    for (const o of [-0.1, 0.1]) straps.push(box(0.045, 0.5, 0.012, sx + o, SEAT.y + 0.3, SEAT.z + 0.21, -0.18));
  }
  add(mergeGeometries(straps), teal);

  // --- console, gear lever, handbrake, pedals ---
  const cons = [];
  cons.push(box(0.2, 0.22, 0.9, 0, 0.36, -0.1));
  cons.push(box(0.22, 0.02, 0.5, 0, 0.48, -0.2));
  add(mergeGeometries(cons), flock);
  const lever = new THREE.CylinderGeometry(0.008, 0.01, 0.24, 8);
  lever.translate(0, 0.12, 0);
  const leverMesh = new THREE.Mesh(lever, metal);
  leverMesh.position.set(0, 0.46, -0.12);
  leverMesh.rotation.x = -0.12;
  group.add(leverMesh);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.024, 14, 10), teal);
  knob.position.set(0, 0.7, -0.15);
  group.add(knob);
  const hb = new THREE.CylinderGeometry(0.011, 0.013, 0.3, 8);
  hb.rotateX(Math.PI / 2);
  hb.translate(0, 0, 0.1);
  const hbMesh = new THREE.Mesh(hb, metal);
  hbMesh.position.set(-0.06, 0.53, 0.05);
  hbMesh.rotation.x = 0.35;
  group.add(hbMesh);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.1, 10).rotateX(Math.PI / 2), suede);
  grip.position.set(-0.06, 0.6, 0.26);
  grip.rotation.x = 0.35;
  group.add(grip);
  const ped = [];
  for (const [x, w] of [[0.26, 0.06], [0.36, 0.05], [0.46, 0.045]]) ped.push(box(w, 0.09, 0.012, x, 0.36, -0.82, 0.5));
  add(mergeGeometries(ped), metal);

  // --- floor, sills, door cards, rear shelf ---
  const tub = [];
  tub.push(box(1.5, 0.02, 2.5, 0, CAR.clearance + 0.04, 0.2));
  for (const s of [-1, 1]) {
    tub.push(box(0.03, 0.6, 2.1, s * 0.77, 0.6, 0.15));
    tub.push(box(0.06, 0.04, 2.1, s * 0.74, 0.32, 0.15));
    // door pull
    tub.push(box(0.02, 0.03, 0.14, s * 0.75, 0.72, -0.2));
  }
  tub.push(box(1.5, 0.03, 0.5, 0, 0.9, 1.5));
  add(mergeGeometries(tub), floorMat);

  ctx.car.root.add(group);
  ctx.car.cockpit = group;
  ctx.events.on('time', (t) => {
    const night = t === 'night';
    for (const m of faceMats) m.emissiveIntensity = night ? 0.85 : 0.25;
  });
}

function drawTrip(odo) {
  const g = tripCanvas.getContext('2d');
  g.fillStyle = '#0a1416';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#7fe0d6';
  g.font = '700 40px ui-monospace, Menlo, Consolas, monospace';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText('TRIP', 10, 34);
  g.textAlign = 'right';
  g.fillText((odo / 1000).toFixed(2) + ' km', 246, 34);
  tripTex.needsUpdate = true;
}

export function update(dt, ctx) {
  const car = ctx.car;
  // needles: 0 at the lower left, full scale at the lower right
  needleRpm.rotation.z = 135 * RAD - (Math.min(car.rpm, GAUGES.rpmMax) / GAUGES.rpmMax) * 270 * RAD;
  needleKmh.rotation.z = 135 * RAD - (Math.min(car.kmh, GAUGES.kmhMax) / GAUGES.kmhMax) * 270 * RAD;
  // steering wheel: about 9 turns lock to lock at the rim, scaled to the road wheel angle
  wheelSpin.rotation.z = -car.steerAngle * 9;
  // shift light blinks near the limiter
  const on = car.rpm > GAUGES.rpmShift && (ctx.clock.t * 9) % 1 < 0.5;
  shiftMat.emissiveIntensity = on ? 6 : 0;
  // trip meter
  const v = Math.round(car.odo / 10);
  if (v !== tripLast) {
    tripLast = v;
    drawTrip(car.odo);
  }
}
