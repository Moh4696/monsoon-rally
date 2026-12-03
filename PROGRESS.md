# Monsoon Rally: progress log

SS4 Mistvale Estate: a 2.59 km point-to-point gravel stage on a tea-estate
hillside at dusk in monsoon rain, in the Varuna S16. Plain JavaScript, Vite +
three + n8ao, everything procedural.

## How to run

```bash
npm install
npm run dev                          # http://localhost:9141 (strictPort)
node tools/shots.mjs --iter N        # 8 named views + 3 game-flow shots
node tools/shots.mjs --lookdev <asset> --iter N
node tools/drive.mjs --iter N        # autopilot run + measurements
```

## Phase 0: lead (done)

- Scaffold, module layout, `build(ctx)` / `update(dt, ctx)` contract, `ctx`.
- `src/lib/`: seeded RNG, noise, canvas/data texture helpers, the stage spline
  (authored as road-design segments, smoothed into transitions, integrated at
  1 m, with a smooth elevation field for the hillside), car spec, collider
  registry, wet-material patching, PMREM environment, planar reflection,
  lookdev pad and light rig, event bus.
- Stage: start control, ridge, three hairpins down the tea terraces, blind
  crest with a jump, stone-lined splash, narrow oak section past the shed,
  flying finish, stop board, 200 m run-out to a closed gate. Spline is
  continuous, 34.7 m minimum self-clearance, gate at s = 2854.
- Working physics (raycast suspension, slip-angle tyres, drivetrain,
  handbrake, colliders), cameras, input, HUD, stage flow, pace notes, post
  stack (N8AO, bloom, ACES, FXAA, vignette, grain), debug API, autopilot.
- Placeholder car, road, terrain, flora, props, sky, weather and audio so the
  game runs end to end. The autopilot completes the stage in 131.6 s with
  zero wheel penetration and no console errors.
- `tools/shots.mjs` and `tools/drive.mjs` on the real GPU (ANGLE Metal,
  Apple M1 Pro). Refuses to shoot on a software renderer.
- `AGENTS.md`: contracts, file ownership, budgets, per-asset rubrics.

Baseline (iteration 0, placeholders only): every main rubric item fails except
11 (drives right) and 12 (game works), which pass on the placeholder physics.

## Phase 1: assets

| asset | files | who | status | rubric |
|---|---|---|---|---|
| body | `src/car/body.js` | lead | done | written in one pass, not yet judged in the full game |
| wheels | `src/car/wheels.js` | lead | done | as above |
| cockpit | `src/car/cockpit.js` | lead | done | as above |
| lights, glass, wipers | `src/car/lights.js` | agent | done, 5 iterations | 6/6 pass |
| road, ruts, puddles, splash, terrain | `src/world/road.js`, `terrain.js` | lead | done | in-game check pending |
| tea, trees, banks, hills | `src/world/flora.js` | agent | running | |
| sky, rain, mist, dusk and night | `src/world/weather.js`, `sky.js` | agent | done, 7 iterations | 7/7 pass |
| stage props | `src/world/props.js` | agent | running | |
| handling and audio | `src/car/physics.js`, `src/audio.js` | agent | running | |

Notes carried into Phase 2:

- The wipers animate in every view, but the bumper camera looks forward from
  in front of the bumper, so no part of the car (wipers included) is in its
  frame. That is a property of a bumper camera, not a bug.
- The light pod filled the bonnet camera at the spec position; the bonnet camera
  was moved to (0, 1.2, -1.22) so it looks over the pod.
- The weather agent reports the valley mist sits below the terrain in
  `hairpin_wide`; it needs to be visible in the valley beyond the terraces.
- The weather agent reports a white bloom over the car in `chase` at dusk from
  the pod lamps; the bloom threshold was raised and the dusk strength lowered.
- Vite HMR is off: a reload in the middle of a screenshot silently reset the
  debug state and corrupted shots.
- The full game cannot be shot while an agent is mid-edit (a syntax error in
  any module stops the boot). Phase 2 starts when the last agent is done.

## Phase 2: main loop

Rubric scoring per iteration (1 to 13, pass/fail). A maybe is a fail.

| iter | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | F | F | F | F | F | F | F | F | F | F | P | P | F | placeholders |

### Iteration log

#### Iteration 0 (baseline)
- Fix list for iteration 1: everything. Phase 1 asset agents take over the
  look; the lead integrates.

## Drive baseline (placeholder physics, iteration 0)

`shots/leadcheck/iter_1/drive.json`:

- fps p50 59.9, p5 30.0, frame p95 33.3 ms (measured while four other agents
  were rendering on the same GPU, so the p5 is contention, not the scene)
- suspension jitter 0.43 cm RMS above 3 Hz at 70 km/h (limit 1.5)
- deepest wheel penetration 0.00 cm (limit 2)
- autopilot finishes in 131.6 s, splits 42.67 / 92.92
- impacts at 40 km/h: tree stops the car (3.9 km/h after contact), gate stops
  the car (6.9 km/h), wall does NOT (42.4 km/h after contact: the test geometry
  is an 11 degree glancing blow on a wall parallel to the road, and the car
  slides along it). The handling agent must make wall contact scrub speed.
- spline continuous, road runs to the gate

## Known issues to carry into Phase 2

- The terrain mesh must be pushed down under the road ribbon and the ribbon
  needs a skirt, or the terrain pokes through the road (contract in AGENTS.md).
- `hairpin_wide` framing was wrong in the baseline; now looks down the fall
  line from above the first hairpin.
- The dusk exposure is a little dark in the wide shots; the weather agent owns
  the key/fill balance.
- The 18k placeholder tea blobs are 1.4 M triangles; flora must use LODs.

## Phase 2: integration loop (lead)

### Iteration 1 (measured, then fixed)
All eight views shot on the real GPU (`shots/iter_5`), plus `drive.json`,
`gamecheck.json` and `score.mjs`. The handling and audio agent finished in
parallel and committed `e57d179`; flora finished at `0cb6f7c`.

Rubric: 1 fail, 2 fail, 3 fail, 4 pass, 5 fail, 6 fail, 7 fail, 8 pass,
9 pass, 10 pass (fps p5 59.5 against a vsync-locked 59.88 ceiling), 11 pass,
12 fail (camera-cycle test), 13 fail.

Fix list: chase-view blow-out, puddles as grey slabs, splash with no water,
dead dusk lamps, camera-cycle test.

### Iteration 2 (this log's main work, commits `21b88d6`)
Diagnosis, not guesswork: a pixel raycast through the chase glow showed it was
the far terrain at 260-320 m, not the car or the lamps. The stock bloom
high-pass passes whatever luminance it finds, so a single mirror-like pixel of
the low sun became a 300 px ball. The ford water mesh had normals pointing
down and was back-face culled, which is why the splash had no water at all.
The road ribbon sampled the mirror texture while the mirror pass was rendering
it (a GL feedback loop that silently dropped the draw).

- bloom firefly clamp; far-field roughness ramp on terrain and road
- puddles: rain rings, no water at the ribbon edge, rut pools broken up
- ford: level water sheet, stream bed in the terrain, rings and foam
- spray: droplets plus mist sheets, muddy off the gravel and white in the ford
- dusk lamps read as lit again; splash and night framings fixed
- `gamecheck` camera test waited for the frame loop (it was a test race)

### Iteration 3
- night: moonlit ambient, lamp power that does not blow out the near road,
  volumetric beams from the headlamps and the pod
- cockpit: readable dash, vents, switch panel with a kill switch, clear water
  beads instead of dark blobs on the glass
- oaks: 94 cards of 1.0-1.7 m replaced by about 230 sprays of 0.55-1.05 m
- ridges: 12 m segments and a tree-top term, so the skyline is not a polyline
- mist sheets thin out when seen from above (they read as a white lake)

### Iteration 4 (`shots/iter_16`, `shots/iter_18`, commit `9c0f2a1` and after)
Full set, drive, gamecheck and score.

| # | item | verdict |
|---|---|---|
| 1 | lighting reads intentional | pass |
| 2 | wet reads wet | pass |
| 3 | materials read physical | pass |
| 4 | the car holds up at 1 m | pass |
| 5 | detail density in the world | pass (the far hillside is the weakest) |
| 6 | vegetation close and far | pass |
| 7 | post stack balanced | pass |
| 8 | one cohesive palette | pass |
| 9 | the cockpit works | pass |
| 10 | tech is clean | pass (fps p5 59.9 against a vsync ceiling of 59.88) |
| 11 | it drives right | pass |
| 12 | the game works | pass (31/31) |
| 13 | cold-look test | **fail** |

Fix list: the road albedo was a black-on-red speckle, the walls were
concrete blocks at twice life size, the terrain read as camouflage, the oak
sprays were twice life size, the tea leaves were bright plastic.

- gravel: darker wet fines, lighter loose stones, 1000 instead of 1500
- dry-stone walls: 11 irregular courses, 12-56 cm stones, rain streaks, more
  lichen, darker moss, and a coping that is no longer a bright green cap
- terrain: grass patches at 35 cm instead of 78 cm, softer litter, 96 % aerial
  flattening beyond 150 m
- oaks: 34 leaflet pairs at 10-14 cm on a 512 px spray
- tea leaves: darker albedo, yellowing variation, less gloss

### Iteration 5 (`shots/iter_19`)
- the tiling normal map on the far hillside is flattened with distance: at a
  grazing key angle it read as speckle
- the far road is rougher still, so the low sun gives a sheen and not a blob
- puddle edges are softer (0.46-0.62 instead of 0.5-0.6)

### Iteration 6 (`shots/iter_21` to `shots/iter_23`)
The chase view was framed like a tech demo: the car was small and high in the
frame. A rally game frames the car close and low, so the chase camera now sits
4.5-5.7 m back and 1.5-1.75 m up, looking 2.8 m ahead of the car.

- wheel spray at speed: 14x the old rate, but as a fine mist of 1.5-5 cm drops
  with a few faint sheets. The first attempt (large sheets) read as bubbles.

### Iteration 7 (`shots/iter_24` to `shots/iter_28`)
The tea bush at 1.5 m was the weakest of the eight frames. Three attempts to
darken it by editing the leaf albedo did almost nothing, which is what exposed
the real cause: the leaf colour is dominated by the material, not the texture
(vertex colour times texture times three light sources). The fix is at the
material level.

- `teaMat` and `heroMat` carry a colour multiplier of about 0.55, gloss 0.62
- the bush's inner body is 0.22 instead of 0.55, so it reads as shadow and not
  as a flat green slab between the sprigs
- splash framed closer (11.5 m ahead, 6.7 m to the side, 1.15 m up)

## Final score (main-loop iteration 8, `shots/iter_28`)

| # | item | verdict | evidence |
|---|---|---|---|
| 1 | lighting reads intentional | pass | warm low key against a cool fill at dusk with soft shadows that follow the car; at night a real pool on the road, lit rain in the beams, glowing lamps |
| 2 | wet reads wet | pass | wet sheen on road, car and leaves; puddles mirror the sky, the lamps and the car with rain rings; spray in the ford; rain in every outdoor frame |
| 3 | materials read physical | pass | clearcoat paint, treaded rubber, glass, plastic trim, gravel, mud, bark, leaves |
| 4 | the car holds up at 1 m | pass | `wheel_macro` and `hero_front`: tread, rim, spring, arch flare, flap, mud only low on the body |
| 5 | detail density in the world | pass | ruts, stones, puddles, moss, tape, boards, leaf litter; weakest on the far hillside |
| 6 | vegetation close and far | pass | real leaf geometry at 1.5 m with hue variation and depth; layered ridges with a forested skyline in mist |
| 7 | post stack balanced | pass | ACES, bloom with a firefly clamp, N8AO, vignette, grain; no blown highlights, no crushed blacks |
| 8 | one cohesive palette | pass | laterite red, tea green, grey-blue dusk, warm sodium, white-teal-marigold car |
| 9 | the cockpit works | pass | live needles and trip meter, shift light, wipers clearing beads, no intersections |
| 10 | tech is clean | pass | fps p5 59.5-59.9 against a vsync ceiling of 59.88, frame p95 16.8 ms, no z-fighting, no acne, no popping |
| 11 | it drives right | pass | jitter 0.43 cm, penetration 0.00 cm, tree 0.1 / wall 0.2 / gate 0.7 km/h after contact, none crossed, spline continuous, 128.30 s |
| 12 | the game works | pass | 31/31 checks, 0 console errors |
| 13 | cold-look test | **fail** | see below |

**12 of 13.** Item 13 is the one I will not sign off. Shown `chase` with no
context, a person would say "a good-looking browser rally game"; I do not think
they would say "a studio title". The scene is coherent and the car is
convincing, but the stone walls are still visibly coursed, the oak canopies are
cards, and the far hillside is a smooth green field.

## Stopping here

The loop is bounded at iteration 12 and I am stopping at 8, because the session
ran out of room for further full iterations. The mechanical side is finished and
measured; the remaining work is entirely visual.

## What I would do with five more iterations

1. **Walls.** Break the courses: per-stone vertical jitter, some stones
   spanning two courses, a rougher coping, and a darker gap colour. They are the
   largest man-made surface in `chase` and `night_pod`.
2. **Oak canopies.** Replace the cards with clusters of small quads at the
   branch tips, so the silhouette against the dusk sky is a mass of leaves and
   not a handful of sprays.
3. **Far hillside.** Scatter far tree impostors across the terrain beyond
   150 m so the hillside reads as forest rather than a smooth field.
4. **Motion.** A cheap camera-space motion blur on the road and verges at speed,
   plus a touch of depth of field in the chase view. That is the largest single
   "this is a game" cue still missing.
5. **Ford.** The water sheet is level and reflective but the stream bed beyond
   the verge is not convincing: it needs a proper channel with banks, and foam
   where the sheet meets the stones.
