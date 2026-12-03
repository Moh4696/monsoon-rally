# Monsoon Rally

A rain-soaked gravel rally stage in the browser. One point-to-point special stage
("SS4 Mistvale Estate") on a tea-estate hillside at dusk, driven in an invented
1990s rally hatchback, the Varuna S16.

Everything is generated in code at load time: there are no model, texture, HDRI
or font files in this repository. The car, the stage, the sky, the rain, the
water and the audio are all procedural.

## Run it

```bash
npm install
npm run dev      # http://localhost:9141
```

Needs a browser with WebGL 2 and a real GPU.

## Controls

| key | action |
|---|---|
| W A S D or arrows | drive |
| Space | handbrake |
| C | camera: chase, bonnet, cockpit, bumper |
| N | night / dusk |
| L | light pod |
| R | restart the stage |
| T | put the car back on the road |
| M | mute |
| H | hide the HUD |

The stage runs start to finish with a countdown, a stage timer, two splits, a
finish screen and a best time kept in `localStorage`. Pace notes come from the
stage spline. After four seconds stopped, a slow photo orbit takes over until
you touch the controls.

## What is in here

- `src/main.js`, `game.js`, `input.js`, `cameras.js`, `post.js`, `debug.js`:
  the runtime, stage flow and timing, HUD, cameras, post-processing (N8AO, bloom,
  ACES, vignette, grain) and the debug API.
- `src/car/`: body and livery, wheels and brakes, cockpit and instruments,
  lights, glass and wipers, and the raycast-suspension physics.
- `src/world/`: road, terrain, flora, weather and sky, and stage props.
- `src/lib/`: seeded RNG, noise, canvas texture helpers, shared materials, the
  stage spline, colliders, the planar reflection and the lookdev pad.
- `src/audio.js`: the WebAudio engine, gravel, rain and splash.
- `tools/`: Playwright scripts that shoot the named views, drive the stage,
  check the game flow, score the mechanical rubric items and record a video.

Every module exports `build(ctx)` and `update(dt, ctx)`, and everything animated
runs off the game clock, so any frame can be frozen and reproduced.

## Dependencies

`vite`, `three` and `n8ao`, plus `playwright` as a dev dependency for the tools.
