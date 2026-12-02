// Shared dimensions of the Varuna S16. Every car agent builds against this file
// so body, wheels, cockpit, lights and physics agree on where things are.
//
// CAR LOCAL FRAME (right-handed, metres):
//   origin  = ground level, centre of the wheelbase, car at rest
//   +X      = car's RIGHT
//   +Y      = up
//   -Z      = FORWARD  (so the rear of the car is at +Z)
// Right-hand drive: the driver sits on the +X side.

export const CAR = {
  name: 'Varuna S16',

  // --- chassis ---
  wheelbase: 2.45,
  track: 1.5,
  halfTrack: 0.75,
  frontAxleZ: -1.225,
  rearAxleZ: 1.225,
  wheelRadius: 0.32,
  tyreWidth: 0.205,
  mass: 1180,
  cgHeight: 0.5, // centre of gravity above the ground at rest

  // --- body envelope ---
  length: 3.98,
  width: 1.72,
  height: 1.4,
  frontOverhang: 0.8,
  rearOverhang: 0.73,
  clearance: 0.19,
  frontZ: -2.025, // front bumper face
  rearZ: 1.955, // rear bumper face
  halfWidth: 0.84, // body side at the beltline (arches flare to 0.88)
  roofHalfWidth: 0.78,

  // --- suspension (per wheel) ---
  strutTopY: 0.62, // top mount of the strut, local Y
  suspRest: 0.3, // strut top -> wheel centre at rest
  suspMin: 0.17, // fully compressed
  suspMax: 0.43, // full droop
  springRate: 34000, // N/m per wheel
  damperBump: 2600, // N s/m
  damperRebound: 3400,

  // --- cabin reference points ---
  driverEye: { x: 0.36, y: 1.14, z: 0.12 },
  steeringWheel: { x: 0.36, y: 0.87, z: -0.36, radius: 0.175, tilt: 0.42 },
  dashTopY: 0.95,
  beltlineY: 0.92,

  // --- glazing ---
  screenBase: { y: 0.96, z: -1.0, halfWidth: 0.76 },
  screenTop: { y: 1.37, z: -0.4, halfWidth: 0.66 },
  rearGlassBase: { y: 0.98, z: 1.78, halfWidth: 0.7 },
  rearGlassTop: { y: 1.34, z: 1.38, halfWidth: 0.64 },

  // --- lamps ---
  headlamp: { x: 0.6, y: 0.69, z: -1.97, radius: 0.095 },
  tailLamp: { x: 0.6, y: 0.86, z: 1.93, w: 0.26, h: 0.12 },
  lightPod: { x: 0, y: 0.83, z: -1.52, lampRadius: 0.085, spacing: 0.215, count: 4 },

  // --- cameras (local) ---
  bonnetCam: { x: 0, y: 1.06, z: -0.78 },
  bumperCam: { x: 0, y: 0.56, z: -2.06 },
};

/** Wheel order used everywhere: 0 FL, 1 FR, 2 RL, 3 RR. */
export const WHEELS = [
  { name: 'FL', x: -CAR.halfTrack, z: CAR.frontAxleZ, front: true, side: -1 },
  { name: 'FR', x: CAR.halfTrack, z: CAR.frontAxleZ, front: true, side: 1 },
  { name: 'RL', x: -CAR.halfTrack, z: CAR.rearAxleZ, front: false, side: -1 },
  { name: 'RR', x: CAR.halfTrack, z: CAR.rearAxleZ, front: false, side: 1 },
];

/**
 * Side profile guide (z, y), front first. Body, cockpit and lights agents all
 * shape their parts to stay inside this silhouette. Arches are cut into it at
 * the axles; the sill sits at y = CAR.clearance.
 */
export const PROFILE = [
  [-2.025, 0.24], // front bumper bottom lip
  [-2.03, 0.5], // bumper face
  [-1.99, 0.68], // bonnet leading edge
  [-1.7, 0.76], // bonnet
  [-1.0, 0.96], // bonnet rear / windscreen base
  [-0.4, 1.37], // windscreen top / roof front
  [0.5, 1.4], // roof
  [1.08, 1.37], // roof rear
  [1.42, 1.31], // hatch top (wing sits here)
  [1.78, 0.98], // rear glass base
  [1.94, 0.72], // tail panel
  [1.955, 0.26], // rear bumper bottom
];

/**
 * Roll cage: built by body.js, visible through the glass. cockpit.js and
 * lights.js must stay clear of these tubes. All values in car space.
 */
export const CAGE = {
  tube: 0.022,
  mainHoop: { z: 0.34, halfWidth: 0.63, topY: 1.33, footY: 0.3 },
  frontHoop: { z: -0.62, halfWidth: 0.6, topY: 1.3, footY: 0.3 },
  roofRailY: 1.3,
  doorBar: { y: 0.72, z0: -0.62, z1: 0.34 },
  harnessBarY: 0.95,
};

/** Driver's seat reference (right-hand drive). cockpit.js builds the seats. */
export const SEAT = { x: 0.36, y: 0.42, z: 0.3, width: 0.46, backHeight: 0.62 };

/** Arch cut-out: centre, radius and flare used by body, wheels and mud. */
export const ARCH = { radius: 0.43, flare: 0.045, lipWidth: 0.03 };

/** Wiper sweep (radians, from the parked position along the screen base). */
export const WIPER = { period: 1.5, parkAngle: 0.06, sweep: 1.62 };

/** Tacho / speedo ranges shared by the cockpit and the audio. */
export const GAUGES = { rpmMax: 8000, rpmLimit: 7200, rpmShift: 6500, kmhMax: 220 };
