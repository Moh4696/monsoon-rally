# Build: Monsoon Rally, a rain-soaked rally stage (Three.js), self-evaluating multi-agent loop

You are building a small, complete driving game: one gravel rally special stage on a tea-estate hillside at dusk in monsoon rain, driven in an original 1990s-style rally hatchback. Gameplay is deliberately small but complete. The entire point of this project is how good it looks and how good the car feels on wet gravel. You will work in autonomous loops: build, screenshot, judge against the rubric, fix, repeat. Do not stop until the stopping condition fires.

The bar: someone scrolling past a clip of this on X assumes it is footage from a real rally game made by a studio. Then they learn it is plain JavaScript with no model or texture files.

## Stack and rules
- Work in this folder (`monsoon-rally/`). `git init` it if it is not a repo yet.
- Vite + latest `three` from npm. The only other allowed dependency is `n8ao`. Write the vehicle physics, rain, water and audio yourself. Dev server on port 9141 with `--strictPort`.
- Split code into modules (each agent owns its files, see Agents):
  - `src/main.js`, `src/game.js` (stage flow, timing, HUD), `src/input.js`, `src/cameras.js`, `src/post.js`, `src/debug.js`
  - `src/car/body.js`, `src/car/wheels.js`, `src/car/cockpit.js`, `src/car/lights.js`, `src/car/physics.js`
  - `src/world/road.js`, `src/world/terrain.js`, `src/world/flora.js`, `src/world/weather.js`, `src/world/sky.js`, `src/world/props.js`
  - `src/audio.js`, `src/lib/` (noise, seeded RNG, canvas texture helpers, shared materials)
- No downloaded models, textures, HDRIs, or fonts beyond system fonts. Everything procedural: canvas- or shader-generated albedo/roughness/normal maps, noise-based mud and grime, geometry built from primitives, lathes, extrusions and custom BufferGeometry. Impostors and billboards only beyond 150 m, and only if they pass rubric item 6.
- Original design only. The car is the "Varuna S16", an invented maker and model. Do not copy the exact shape of any real car. No real badges, sponsors, tyre brands or championship logos. The stage is invented too: "SS4 Mistvale Estate". Do not name or imitate any existing racing game.
- Real-world scale in metres, y up. Seeded RNG everywhere. Rain, mist and particles run on a game clock that `debugAPI` can freeze, so every screenshot is reproducible.
- Target 60fps on a mid-range laptop GPU at 1080p. If something tanks frames, optimize it, do not delete the look.
- Keep a `PROGRESS.md` log. Commit after every iteration.

## The game (do not expand this scope)
- **One point-to-point stage, about 2.6 km**, laid on a single spline that runs unbroken from start to finish:
  - start control with a timing board and countdown lights
  - a fast gravel section along a ridge
  - a downhill run of three hairpins through tea terraces
  - a blind crest with a small jump
  - a stone-lined water splash where a stream crosses the road
  - a narrow section under silver oak shade trees, past a lit estate shed
  - flying finish board, then stop board.
  
  Past the stop board the road continues 200 m and ends at a closed gate, never at the edge of the world.
- **Flow:** loading screen with short progress lines ("Laying the gravel", "Planting the tea", "Rolling in the monsoon"), then the car at the start line, a countdown, the stage timer with two split points, and a finish screen with stage time and splits. The best time is kept in localStorage. R restarts.
- **Pace notes:** a co-driver strip at the top of the HUD shows the next two calls ("Left 4", "Right 2 tightens", "Crest, keep middle", "Splash"). The calls come from the spline curvature and the authored features. Text only.
- **Handling:** arcade-sim on wet gravel.
  - Raycast suspension per wheel with spring and damper, weight transfer, and slip-angle grip with a gravel friction curve.
  - The handbrake kicks the rear out. Top speed is about 160 km/h. Grip drops in puddles and the splash.
  - Tea bushes and verges slow you, they do not stop you.
  - Trees, walls, the shed, posts and the gate are solid: capsule or box colliders. The car stops and bounces. It never passes through.
  - T resets the car to the road.
- **Cameras (C cycles):** chase, bonnet, cockpit, bumper. After 4 seconds stopped, a slow orbit "photo" camera takes over until any input.
- **Time of day:** dusk (default) and night (N toggles). Rain falls in both.
- **The car's working parts:**
  - Wheels spin and steer correctly, and the suspension visibly compresses.
  - Brake discs glow faintly after heavy braking.
  - Wipers sweep in every view.
  - Mud builds up on the lower body and wheel arches with distance driven.
  - In the cockpit, the tacho needle, speedo needle and trip meter read live values, and the shift light blinks near the limiter.
- **Audio (M mutes):** procedural WebAudio only: an engine tone driven by rpm and load, gravel under the tyres driven by slip, a rain bed, and a splash hit in the water. Audio starts on first input.
- **Controls:** WASD or arrows, Space handbrake, C camera, N night, L light pod, R restart, T reset, M mute, H hide HUD (for clean clips).

## The look
- **Car:** a boxy three-door hatchback.
  - Box-flared arches, bonnet louvres, a roof scoop, a rear wing and mud flaps.
  - A four-lamp light pod on the bonnet, and a roll cage visible through the glass.
  - Panel gaps, rubber window seals, door handles, a fuel filler, tow hooks, and number plates with invented text.
  - Paint is MeshPhysicalMaterial with clearcoat, and wet paint shows tighter, brighter speculars.
  - No large undetailed panel anywhere.
- **Livery and palette:** the car is off-white with deep teal and marigold stripes, door number 7, and "VARUNA" on the rear hatch. The world uses deep tea greens, red laterite gravel, a grey-blue dusk rain sky, warm sodium light from the estate shed, and white-blue light from the light pod. Nothing default-gray, nothing random.
- **Wet world:** the road is red laterite gravel with two darker wheel ruts and loose stones.
  - Puddles sit in the ruts and reflect the sky and lights (screen-space or planar reflection, plus rain ripple normals).
  - Surfaces darken and lose roughness wherever water would sit.
  - The splash throws instanced spray that catches the light.
- **Rain:**
  - The rain is a camera-locked volume of instanced streaks, never a world-sized particle field. At night the headlights and light pod light it up.
  - In cockpit and bonnet views, raindrops gather and run on the windscreen and the wipers clear them.
  - Drops splash on the ground and ripple in the puddles.
- **Vegetation:**
  - Tea bushes are rounded rows that follow the terrace contours. Build them from instanced leaf clusters with bent normals, hue variation and soft translucency, never flat single-colour cards.
  - Silver oak shade trees have tall trunks and sparse layered canopies. Ferns and grass cover the banks, and moss grows on the stone walls.
  - The distant hills are layered ridges of real geometry and impostors fading into mist, never a flat cardboard skyline.
- **Atmosphere:** low cloud sits in the valleys, with height fog and a rain haze that softens distance. At night the light pod cuts beams through the rain.
- **Lighting:**
  - Dusk: a soft key from the low western sky casts soft shadows that follow the car (cascaded or camera-fit), with a cool sky fill and warm practicals.
  - Night: the headlights, light pod and shed lamp are real lights, and two of them cast shadows.
  - A PMREM environment built from the generated sky, so paint and puddles reflect something real.
- **Post-processing:** ACES tone mapping, bloom tuned so lamps and wet highlights glow without blowing out, ambient occlusion (N8AO), and a subtle vignette and film grain.

## Agents
If you can spawn sub-agents, use them. If you cannot, run the same loops yourself one after another.

**Phase 0: the lead agent works alone.**
- Scaffold the project with the module layout above and the stage spline.
- Build a placeholder car that drives with working physics and cameras.
- Write `src/debug.js` and both tools below.
- Every module exports `build(ctx)` and `update(dt, ctx)`. `ctx` carries the scene, renderer, shared materials, the game clock, the stage spline and the car state.
- `src/lib/` belongs to the lead. Asset agents request changes to it in `AGENTS.md` and do not edit it themselves.
- Write `AGENTS.md` with these contracts, file ownership and an asset rubric for each asset (5 to 7 pass/fail items, in the style of the main rubric). Commit.

**Phase 1: asset agents run in parallel, one per asset, each in its own loop.** Each agent edits only the files it owns, judges only its own shot set against its asset rubric, and commits only its own files.
1. Body and livery: `car/body.js`
2. Wheels, tyres, brakes and suspension parts: `car/wheels.js`
3. Cockpit and dash: `car/cockpit.js`
4. Lights, glass, wipers and windscreen rain: `car/lights.js`
5. Road, ruts, puddles and the splash: `world/road.js`, `world/terrain.js`
6. Tea, trees, banks and distant hills: `world/flora.js`
7. Sky, rain, mist, dusk and night: `world/weather.js`, `world/sky.js`
8. Stage props: start and finish controls, km boards, chevron boards, tape, stone walls, the shed and the gate: `world/props.js`
9. Handling and audio: `car/physics.js`, `audio.js`. This one is judged by the `tools/drive.mjs` numbers, not screenshots.

Each asset has a lookdev mode: `?lookdev=<asset>` shows that asset alone on a wet gravel pad under the dusk sky and PMREM, with its own named views. For the car parts these are front three-quarter, rear three-quarter, side, top, and a 1 m macro. An asset loop stops when its asset rubric passes on two consecutive iterations, or at iteration 8.

**Phase 2: the lead agent integrates** and runs the main loop below with the full rubric.

## Debug API and tools
Expose `window.debugAPI` with:
- `setView(name)`
- `setTime('dusk'|'night')`
- `freezeClock(t)`
- `placeCar(metresAlongStage, kmh)`
- `setInput({throttle, brake, steer, handbrake})`
- `hideHUD(bool)`
- `stats()`, which returns fps, frame-time p95, draw calls and triangles.

Named views:

| view | what it shows |
|---|---|
| `chase` | chase cam at 70 km/h on the ridge straight, dusk |
| `cockpit` | driver's eye, wipers mid-sweep, drops on the glass, needles live |
| `hero_front` | low front three-quarter, car stopped beside a puddle, light pod on |
| `wheel_macro` | 1.2 m from the front-left wheel: tread, mud, disc, caliper, flap, arch |
| `splash` | car in the middle of the water splash, spray frozen in the air |
| `hairpin_wide` | wide shot down the hairpins on the terraces, mist in the valley, hills behind |
| `foliage_close` | 1.5 m from the roadside tea bushes and a silver oak trunk |
| `night_pod` | night, light pod on, rain streaks lit in the beams |

- **`tools/shots.mjs`:** a Playwright script.
  - It loads the app headless and calls `debugAPI.setView(name)` for every view, or for the lookdev views when given `--lookdev <asset>`.
  - It freezes the clock, waits 2 seconds, and saves `shots/iter_N/<view>.png` at 1920x1080.
  - Launch it with the real GPU: Chromium with `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` on macOS, or WebKit. Never judge from a SwiftShader render.
- **`tools/drive.mjs`:** a Playwright script that drives a scripted autopilot down the whole stage. It writes `shots/iter_N/drive.json` with:
  - fps p5 and p50, and frame-time p95
  - suspension jitter: the cockpit camera's vertical motion above 3 Hz, as RMS in cm, on the ridge straight at 70 km/h
  - the deepest wheel-to-ground penetration
  - a scripted 40 km/h impact into a tree, a wall and the gate: the speed after contact, and whether the car's centre crossed the collider
  - whether the spline is continuous from start to gate
  - the finish time.

## The loop
Work in numbered iterations. Each iteration:
1. Implement the current fix list.
2. Run the dev server, `tools/shots.mjs` and `tools/drive.mjs`.
3. Open every screenshot and actually look at it. Read `drive.json`.
4. Score every rubric item pass/fail in `PROGRESS.md`, with a short fix list for the next iteration. Be harsh. A maybe is a fail.
5. Loop.

Do not ask me anything mid-loop. If Playwright cannot run in this environment, say so once, then ask me to paste screenshots at the end of each iteration and continue the same process.

## Stopping condition
Stop when every rubric item passes on two consecutive iterations, or at iteration 12 of the main loop, whichever comes first. On stop, write a final summary in `PROGRESS.md`: what passed, what is still weak, and what you would do with five more iterations.

## Rubric (all pass/fail, judged from the screenshots and drive.json)
1. Lighting reads intentional: clear key/fill contrast at dusk, real pools and beams from the lamps at night, glowing practicals, no flat ambient-only look.
2. Wet reads wet: road, car and leaves have wet specular, puddles reflect the sky and lights, ripples and spray are visible, and rain is visible in every outdoor shot without hiding the subject.
3. Materials read physical: painted metal with clearcoat, rubber tyres with real tread depth, glass, plastic trim, gravel, mud, bark and leaves all read as different materials, with roughness variation.
4. The car holds up at 1 m: `wheel_macro` and `hero_front` show no large undetailed surface, no gaps where parts should meet, and mud only where real mud would build up.
5. Detail density in the world: no large bare surface in any shot. Ruts, stones, puddles, moss, tape, boards, leaf litter.
6. Vegetation holds up close and far: `foliage_close` shows leaves with shape, hue variation and depth, not paper cards. The hills in `hairpin_wide` read as layered forested ridges in mist, not a cut-out strip.
7. Post stack on and balanced: ACES, bloom, AO, vignette, grain. No blown highlights, no crushed blacks.
8. One cohesive palette across all eight shots.
9. The cockpit works: needles and trip meter move with the car, the shift light blinks, the wipers clear the drops, and no part of the dash or cage passes through another.
10. Tech is clean: fps p5 of 60 or better on the drive, no z-fighting (tail lights and decals included), no shadow acne, no missing faces, no visible popping.
11. It drives right: suspension jitter under 1.5 cm RMS, no wheel penetration over 2 cm, the car stops at the tree, the wall and the gate in the impact test and never crosses a collider, and the road runs unbroken to the gate.
12. The game works with no console errors: countdown, timer, splits, finish screen, best time, restart, reset, pace notes, camera cycle, night toggle, light pod, mute and hide HUD.
13. The cold-look test: a person shown `chase` and `night_pod` with zero context would guess "screenshot from a real rally game", not "Three.js demo". If you hesitate, it fails.

Scope is frozen. Every iteration spends its entire budget on whichever rubric items failed, worst first.
