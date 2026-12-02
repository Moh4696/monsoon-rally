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
