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

## Phase 1: asset agents

| asset | files | status | final iteration | rubric |
|---|---|---|---|---|
| body | `src/car/body.js` | not started | | |
| wheels | `src/car/wheels.js` | not started | | |
| cockpit | `src/car/cockpit.js` | not started | | |
| lights | `src/car/lights.js` | not started | | |
| road | `src/world/road.js`, `terrain.js` | not started | | |
| flora | `src/world/flora.js` | not started | | |
| weather | `src/world/weather.js`, `sky.js` | not started | | |
| props | `src/world/props.js` | not started | | |
| handling | `src/car/physics.js`, `src/audio.js` | not started | | |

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
