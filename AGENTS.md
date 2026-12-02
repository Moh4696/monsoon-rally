# Monsoon Rally: agent contracts

One gravel rally stage (SS4 Mistvale Estate) on a tea-estate hillside at dusk in
monsoon rain, driven in an invented 1990s-style hatchback, the Varuna S16.
Plain JavaScript, Vite + three + n8ao. No model, texture, HDRI or font files:
everything is procedural. The bar is that a clip of it looks like a real rally
game, and the car feels right on wet gravel.

Read this file completely before touching code.

## Running things

```bash
npm run dev                       # already running on http://localhost:9141 (strictPort)
node tools/shots.mjs --iter 1     # 8 named views -> shots/iter_1/*.png  (+ game_* HUD shots)
node tools/shots.mjs --lookdev wheels --iter 1   # -> shots/lookdev_wheels/iter_1/*.png
node tools/drive.mjs --iter 1     # -> shots/iter_1/drive.json
```

Both tools launch Chromium on the real GPU (ANGLE Metal), refuse to run on a
software renderer, freeze the game clock, wait 2 s and save 1920x1080 PNGs.
They start the dev server themselves if it is down. `--tag <name>` sends the
output to `shots/<name>/iter_<N>` so parallel agents never collide: **always
pass `--tag` with your asset name** (lookdev shots get that automatically).

Do not run `npm run dev` on another port, and do not kill the server on 9141.

## Module contract

Every module exports exactly two functions:

```js
export function build(ctx) { /* create meshes/materials, add to ctx.scene */ }
export function update(dt, ctx) { /* per frame; dt is the GAME dt (0 when frozen) */ }
```

`dt` is game time. When the clock is frozen (`ctx.clock.frozen`) `dt` is 0 and
`ctx.clock.t` stops: rain, mist, particles, wipers and anything else animated
must be driven from `ctx.clock.t` (or from `dt`) so every screenshot is
reproducible. Never use `performance.now()`, `Date.now()` or `Math.random()`
in a module: use `makeRng(seed)` from `src/lib/rng.js` and `ctx.clock.t`.

`update` runs once per rendered frame, in this order: input, physics, sky,
weather, terrain, road, flora, props, body, wheels, cockpit, lights, audio,
cameras, game. Anything that needs the car's transform must read it from
`ctx.car` (physics has already run).

### ctx

| field | what it is |
|---|---|
| `ctx.scene`, `ctx.renderer`, `ctx.camera`, `ctx.canvas` | three.js objects. The camera is driven by `cameras.js`; never move it. |
| `ctx.stage` | the stage spline (see below). In lookdev it is a 120 m straight mini stage with the same API. |
| `ctx.clock` | `{ t, dt, frozen, frame }` game clock in seconds. |
| `ctx.settings` | `{ time: 'dusk'\|'night', lightPod, hud, muted, camera }`. |
| `ctx.car` | car state (see below). `ctx.car.root` is the Group every car part is parented to. |
| `ctx.colliders` | solid collider registry (see below). |
| `ctx.mats` | shared materials helpers: `ctx.mats.tex.noise`, `ctx.mats.tex.noiseFine`, `ctx.mats.tex.grit`, `ctx.mats.applyWetness(material, opts)`, `ctx.mats.uniforms.uWet`. |
| `ctx.reflection` | planar reflection pass (see below). |
| `ctx.environment` | `ctx.environment.refresh()` rebuilds the PMREM from `ctx.sky.envScene`. |
| `ctx.events` | `ctx.events.on(name, fn)` / `emit`. Events: `time` ('dusk'\|'night'), `lightPod` (bool), `mute` (bool), `camera` (name), `restart`, `go`, `finish`, `viewChange` (name), `firstInput`, `action` (key action), `resize` ({w,h,dpr}). |
| `ctx.heightAt(x, z)` | ground height in metres. Set by `terrain.js`. |
| `ctx.surfaceAt(x, z, out)` | `{ y, type, s, d, halfWidth, dist }`. `type` is `'road' \| 'shoulder' \| 'verge' \| 'tea' \| 'water' \| 'puddle'`. Set by `terrain.js`; physics uses it for grip. |
| `ctx.lookdev` | `{ asset, pad, car }` in lookdev mode, else null. |
| `ctx.debugView` | `{ pos, target, fov }` when a debug camera is active. |

### Stage API (`src/lib/stage.js`, read-only)

```js
stage.sample(s, out)      // {x,y,z, tx,tz, rx,rz, h, curv, width, halfWidth, bank, grade, tag}
stage.nearest(x, z, out)  // same fields plus {d (m right of centreline), dist}
stage.roadY(s, d)         // road surface height at arc length s, lateral offset d
stage.fieldY(x, z)        // smooth hillside elevation field
stage.baseHeight(x, z, info) // field blended into the road corridor
stage.features            // authored features (start, splits, hairpins, crest, splash, oaks, shed, finish, stop, gate...)
stage.notes               // pace notes [{s, text}]
stage.fallLine            // {x, z} unit vector pointing downhill across the terraces
stage.sMin, stage.sMax, stage.length
```

`s` is metres from the start line. Heading `h`: direction `(cos h, 0, sin h)`.
Positive curvature is a RIGHT turn. `d > 0` is to the right of the centreline.
The road is 5.6 m wide (3.9 m in the oak section, 6.6 m at the start).

### Car state

```js
ctx.car = {
  root,                      // Group: physics writes its position/quaternion every frame
  pos, quat, vel, angVel,    // world space
  speed, kmh, rpm, gear, throttle, brake, steerInput, steerAngle, handbrake,
  wheels: [FL, FR, RL, RR] = {
    local,        // Vector3: wheel centre in car space. Position your wheel here.
    suspLen, compression, steerAngle, spinAngle, spinRate, slip, slipAngle,
    onGround, surface, inWater, brakeHeat (0..1), load, contact (world point)
  },
  brakeHeat, mud (0..1, grows with distance), odo (m), lightsOn, lightPod, braking,
  grounded, maxPenetration, lastImpact,
  place(s, d, kmh), placeAt(x, z, yaw, kmh), reset(), resetMetrics()
}
```

Car frame: origin at ground level under the centre of the wheelbase, **+X =
right, +Y = up, -Z = forward**. `steerAngle` is a rotation about +Y (negative =
wheels point right); apply it as `group.rotation.y = steerAngle`. Wheel spin:
`group.rotation.x = -spinAngle`. Right-hand drive: the driver sits at +X.
All dimensions are in `src/lib/carSpec.js`: build against `CAR`, `WHEELS`,
`PROFILE`, `ARCH`, `WIPER`, `GAUGES`. Do not invent your own numbers for
anything that is already in there.

### Colliders

```js
ctx.colliders.add({ type: 'capsule', x, z, r, y0, y1, name })   // trunk, post
ctx.colliders.add({ type: 'box', x, z, hx, hz, angle, y0, y1, name })  // wall, shed, gate
ctx.colliders.addWall(x0, z0, x1, z1, thickness, y0, y1, name)
```

The car stops and bounces off these; it must never pass through. Anything a
player would expect to be solid must be registered. Keep the load small: use
one capsule per trunk, one box per wall run.

### Rendering rules

- **Layers**: layer 0 is rendered everywhere. Layer 1 (`LAYER_NO_REFLECT` from
  `src/lib/reflection.js`) is skipped by the planar reflection pass: put rain,
  particles and the water surface itself there.
- **Wetness**: use `ctx.mats.applyWetness(material, opts)` on any
  MeshStandard/Physical material that should read as wet. It darkens the albedo
  and tightens the specular where water would sit. Chain extra shader patches
  with `patchMaterial(material, key, fn)` from `src/lib/materials.js`; never
  assign `onBeforeCompile` yourself.
- **Planar reflection**: `applyPlanarReflection(material, ctx, opts)` adds the
  mirror image to a material. Set `ctx.reflection.planeY` every frame to the
  height of the water nearest the camera.
- **Time of day**: react to the `time` event. Dusk has one shadow-casting key
  light from the low western sky plus a hemisphere fill; night has the
  headlights, the light pod and the shed lamp as real lights. Do not add
  ambient-only light.
- **Shadows**: only the lights that `weather.js`/`lights.js` already mark
  `castShadow` cast shadows. Meshes that matter should set
  `castShadow`/`receiveShadow` themselves.
- Tone mapping (ACES), bloom, AO, vignette, grain and FXAA are already in
  `post.js`. Do not add post passes. Do not change `renderer.toneMapping`.
- No z-fighting: offset decals, lamp lenses and glass by a few millimetres and
  use `polygonOffset` where two surfaces are coplanar.
- Everything is procedural: canvas textures (`src/lib/canvasTex.js`), shader
  noise, geometry from primitives, lathes, extrusions and custom
  BufferGeometry. No loaders, no external URLs, no fonts beyond system fonts.

### Budgets (mid-range laptop GPU, 1080p, 60 fps)

- Total draw calls under 350, total triangles under 2.5 M in any view.
- No single module above 120 draw calls or 900k triangles in a normal view.
- One shadow-casting light at dusk, two at night. Shadow maps 2048 max.
- Keep geometry in InstancedMesh or merged buffers; frustum-cull large meshes
  by splitting them into chunks.
- If a look costs more than its share, add LODs. Do not delete the look.

## File ownership

| agent | files it owns | judged on |
|---|---|---|
| 1 body and livery | `src/car/body.js` | lookdev `body` |
| 2 wheels, tyres, brakes, suspension | `src/car/wheels.js` | lookdev `wheels` |
| 3 cockpit and dash | `src/car/cockpit.js` | lookdev `cockpit` |
| 4 lights, glass, wipers, windscreen rain | `src/car/lights.js` | lookdev `lights` |
| 5 road, ruts, puddles, splash, terrain | `src/world/road.js`, `src/world/terrain.js` | lookdev `road` |
| 6 tea, trees, banks, distant hills | `src/world/flora.js` | lookdev `flora` |
| 7 sky, rain, mist, dusk and night | `src/world/weather.js`, `src/world/sky.js` | lookdev `weather` |
| 8 stage props | `src/world/props.js` | lookdev `props` |
| 9 handling and audio | `src/car/physics.js`, `src/audio.js` | `tools/drive.mjs` numbers |
| lead | `src/main.js`, `game.js`, `input.js`, `cameras.js`, `post.js`, `debug.js`, `src/lib/**`, `index.html`, `tools/**` | the main rubric |

Rules:

1. Edit only the files you own. Never edit `src/lib/`, `src/main.js`,
   `src/debug.js`, `src/cameras.js`, `src/post.js`, `src/game.js`,
   `src/input.js`, `index.html` or `tools/`.
2. If you need a change in a file you do not own, append a request to the
   "Lib and lead change requests" section at the bottom of this file (read the
   file first, then make one `edit` call with a unique anchor), and work around
   it in the meantime. The lead applies requests between phases.
3. Commit only your own files, with a message starting `asset(<name>):`.
   Never `git add -A`.
4. Do not change the debug API, the named views, the stage features, or the
   named colliders (`impact_tree`, `impact_wall`, `gate`, `serviceGate`,
   `shed`). Keep a clear 30 m approach in front of `impact_tree` and
   `impact_wall` (no other collider there) so the impact tests are clean.
5. The game must keep running: your `build` must not throw, and your `update`
   must tolerate `dt === 0`.
6. Other agents are working in the same repo at the same time. Their files may
   be broken at any moment. Judge only your own shots, and if a page fails to
   load for a reason that is not in your files, wait a minute and retry.

## Lookdev mode

`?lookdev=<asset>` builds the dusk sky and PMREM, the wet gravel pad (or the
mini stage for world assets) and **only your module**. Views are named and
framed by the lead:

- car assets (`body`, `wheels`, `cockpit`, `lights`): `front34`, `rear34`,
  `side`, `top`, `macro` (1 m from the front-left wheel).
- world assets (`road`, `flora`, `props`): `wide`, `low`, `close`, `night`.
- `weather`: `wide`, `low`, `close`, `night`, with the car body present so
  beams and rain can be judged.

The car state is faked in lookdev (a little suspension compression, front
wheels steered, some mud, brake heat on the front discs, the light pod on), so
your parts must read their transform from `ctx.car` rather than assuming rest.

## Where the named views look

The eight screenshots the main rubric is judged on are framed by `src/debug.js`.
Put your detail where these cameras point.

| view | car | camera |
|---|---|---|
| `chase` | s = 577, centre of the road, 70 km/h | chase cam, dusk |
| `cockpit` | s = 1405 (150 m before the crest), 96 km/h | driver's eye, wipers mid-sweep, clock frozen at t = 1.885 |
| `hero_front` | s = 557, 1.3 m left of centre, stopped | low front three-quarter from the car's front-left, light pod on |
| `wheel_macro` | same as `hero_front` | 1.2 m from the front-left wheel |
| `splash` | starts at splash.s - 22, 78 km/h, ends in the ford | roadside at splash.s + 2, `ctx.road.splashCamSide ?? 5.5` m right, 1.1 m up |
| `hairpin_wide` | parked before the first hairpin | 46 m uphill of hairpin 1, 17 m up, looking down the fall line past hairpin 3 |
| `foliage_close` | s = 900 (terraces) | from `ctx.flora.anchor` ({cam, look} Vectors): 1.5 m from a tea bush beside a silver oak trunk |
| `night_pod` | s = 1959 (oaks), 62 km/h | front three-quarter, night, light pod on |

`hero_front` and `wheel_macro` need standing water within about 2 m of the
car's front-left corner (s around 557, lateral -1.3 to -3.5): the road agent
should put a good puddle there.

## Asset rubrics

Judge your own shots harshly. A maybe is a fail. Stop when every item passes on
two consecutive iterations, or at iteration 8.

### 1. Body and livery (`car/body.js`)
1. Reads as a boxy three-door hatchback of the 1990s, not a generic box and not
   a copy of any real car: box-flared arches, bonnet louvres, roof scoop, rear
   wing, mud flaps and door mirrors all present and correctly placed.
   The roll cage (`CAGE` in carSpec) is yours; the glass is not: leave the
   window openings clear and build only the frames, seals and pillars.
2. Paint is off-white with deep teal and marigold stripes, door number 7,
   "VARUNA" on the rear hatch, invented number plates; no real badges, sponsors
   or tyre brands.
3. Clearcoat paint with wet speculars: highlights are tight and bright where
   water sits, and the clearcoat reflection is visible in `front34`.
4. Panel gaps, rubber window seals, door handles, fuel filler, tow hooks and
   the roll cage visible through the glass; no large undetailed panel.
5. Mud builds up on the lower body and wheel arches with `ctx.car.mud` and
   nowhere else; at `mud = 0` the sills are clean.
6. Arches are cut so the wheels sit inside them with clearance at full
   compression (`macro` shows no intersection with the tyre).
7. Nothing intersects: body, glass, lamps and trim meet without gaps or
   z-fighting in all five views.

### 2. Wheels, tyres, brakes, suspension (`car/wheels.js`)
1. Tyre has real tread depth (blocks and grooves in geometry or a strong
   normal/parallax map) and reads as rubber, not as a black cylinder.
2. Rim, spokes, hub nut, brake disc and caliper are separate readable parts;
   the disc glows faintly with `brakeHeat`.
3. Suspension parts (strut, spring, arm, hub) connect the mount to the wheel
   and visibly compress and extend with `ctx.car.wheels[i].suspLen`.
4. Wheels spin with `spinAngle`, steer with `steerAngle`, and the steering
   looks right (left wheel and right wheel turn the same way, not mirrored
   incorrectly).
5. Mud on the tyre and rim follows `ctx.car.mud` and looks like thrown mud.
6. `macro` at 1 m shows no flat undetailed surface, no gaps between tyre and
   rim, and no z-fighting.

### 3. Cockpit and dash (`car/cockpit.js`)
1. From the driver's eye the dash, binnacle, wheel, seats, door card and gear
   lever read as a rally cockpit, not a grey box. The roll cage and A-pillars
   come from body.js and must be visible around you without being built twice.
2. Tacho needle, speedo needle and trip meter move with `ctx.car.rpm`,
   `ctx.car.kmh` and `ctx.car.odo`; the shift light blinks above
   `GAUGES.rpmShift`.
3. The steering wheel turns with `ctx.car.steerAngle`, in the right direction.
4. No part of the dash, wheel or seats passes through another or through the
   cage tubes and pillars from body.js, in any of the five views; nothing clips
   the driver's eye position.
5. Materials read as different: flocked dash, painted metal cage, rubber wheel
   rim, glass gauges, fabric seats.
6. Gauges are readable at 1080p in the `cockpit` view and emissive at night.

### 4. Lights, glass, wipers, windscreen rain (`car/lights.js`)
1. Headlamps, tail lamps, the four-lamp bonnet pod and the brake lights are
   real geometry with lenses and reflectors, not flat emissive quads.
2. Glass (windscreen, side windows, rear hatch glass) is yours: fit it into
   the openings body.js leaves, using `CAR.screenBase`, `CAR.screenTop` and
   `CAR.rearGlassBase/Top`. It must read as glass: reflection, tint, seals,
   and the cage and cabin visible through it.
3. Wipers sweep on `ctx.clock.t` with `WIPER.period`, park at the base of the
   screen, and are visible in every camera view.
4. Raindrops gather and run on the windscreen and the wipers clear them; in
   the `cockpit` view the drops are visible and the swept area is clear.
5. Headlights and light pod are real lights that light the road and the rain at
   night; two of the lamps cast shadows.
6. No z-fighting on lenses, no light leaking through the bodywork, and the
   lamps are not blown out to white discs.

### 5. Road, ruts, puddles, splash, terrain (`world/road.js`, `world/terrain.js`)
1. The road reads as red laterite gravel: two darker wheel ruts, loose stones,
   a crown, a rough broken edge, and a wet sheen with roughness variation.
2. Puddles sit in the ruts and reflect the sky and lights through the planar
   reflection, with rain ripple normals; they darken the gravel around them.
3. The terrain meets the road without gaps or poke-through along the whole
   stage, and the road runs unbroken to the gate.
4. Banks, ditches, terraces and cuttings give the hillside real shape; tea
   terraces are stepped benches in the terrace zone.
5. The splash is a stone-lined ford with running water, and the car throws
   instanced spray that catches the light when it drives through.
6. `ctx.heightAt` and `ctx.surfaceAt` match the visible ground everywhere
   (physics drives on exactly what is drawn).
7. No large bare surface: leaf litter, stones, mud and moss break up the ground
   in every shot.

### 6. Tea, trees, banks, distant hills (`world/flora.js`)
1. Tea bushes are rounded rows that follow the terrace contours, built from
   instanced leaf clusters with bent normals, hue variation and soft
   translucency; never flat single-colour cards.
2. Silver oaks have tall trunks and sparse layered canopies, and the oak
   section is properly shaded.
3. Ferns, grass and moss cover the banks and stone walls; nothing is bare.
4. The distant hills are layered ridges of real geometry and impostors fading
   into mist, never a flat cut-out skyline.
5. `foliage_close` (1.5 m) shows leaves with shape, hue variation and depth.
6. Every trunk has a capsule collider; `impact_tree` stays where it is.
7. Triangle and draw-call budget respected (LODs beyond ~40 m, impostors only
   beyond 150 m).

### 7. Sky, rain, mist, dusk and night (`world/weather.js`, `world/sky.js`)
1. The sky is a grey-blue rain sky with cloud structure and a warm western
   glow at dusk; the PMREM built from it gives paint and puddles something real
   to reflect.
2. Rain is a camera-locked volume of instanced streaks (never a world-sized
   field), visible in every outdoor shot without hiding the subject, and lit
   by the headlights and light pod at night.
3. Low cloud and mist sit in the valleys, height fog softens distance, and the
   far hills fade into rain haze.
4. Dusk has a clear key/fill contrast with soft shadows that follow the car;
   night has real pools and beams from the lamps and glowing practicals.
5. Drops splash on the ground and ripple in the puddles.
6. `dusk` and `night` both look intentional: no flat ambient-only frame, no
   blown highlights, no crushed blacks.
7. Rain, mist and particles run on `ctx.clock.t` and are frozen by
   `freezeClock`.

### 8. Stage props (`world/props.js`)
1. Start control (timing board, countdown lights), flying finish board, stop
   board, km boards and chevron boards are present, legible and correctly
   placed, with invented text only.
2. Tape, stone walls with moss, marker posts, the lit estate shed and the
   closed gate are real geometry with colliders; the gate really closes the
   road.
3. Every solid prop has a collider; `impact_wall`, `gate`, `serviceGate` and
   `shed` keep their names and positions.
4. Props read as materials (painted board, galvanised tin, dressed stone,
   weathered timber), wet, with no large undetailed surface.
5. The shed lamp is a warm sodium light that pools on the ground and glows
   through the rain at night.
6. No z-fighting, no floating props, nothing intersecting the road surface.

### 9. Handling and audio (`car/physics.js`, `audio.js`)
Judged on `tools/drive.mjs --tag handling`, not on screenshots.
1. `fps.p5 >= 60` and `frameMsP95 <= 17.5` on the live drive.
2. Suspension jitter under 1.5 cm RMS above 3 Hz at 70 km/h on the ridge.
3. Deepest wheel-to-ground penetration under 2 cm over the whole stage.
4. The car stops at the tree, the wall and the gate in the 40 km/h impact
   tests: contact made, speed after contact under 15 km/h, `centreCrossed`
   false for all three.
5. The autopilot finishes the stage, and the road runs unbroken to the gate
   (`spline.continuous` true, `roadRunsToGate` true).
6. The car is fun and controllable on wet gravel: it holds a slide, the
   handbrake kicks the rear out, top speed is about 160 km/h, and grip drops in
   puddles and the splash (check `drive.json` and add your own probes).
7. Audio is procedural WebAudio only: engine tone from rpm and load, gravel
   from slip, a rain bed, a splash hit; it starts on the first input, M mutes,
   and no console errors. Expose `ctx.audioState = { started: true }` once the
   AudioContext exists so `tools/gamecheck.mjs` can verify it.

## Lib and lead change requests

(append below this line, one block per request, most recent last)
