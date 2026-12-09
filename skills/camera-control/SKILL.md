---
name: camera-control
description: Plan, review and fix camera blocking for AI video with MIND Previs. Use when someone wants a shot list turned into a 3D blockout, a camera move fixed, "what happens" notes written, a timed video prompt built, pacing checked, or a blockout MP4 / key-frame sheet rendered for an AI video model.
---

# Camera control with MIND Previs

MIND Previs turns a shot list into a grey-box 3D scene with real camera paths, then exports what an AI video model needs: a timed prompt, a shot sheet, a key-frame contact sheet and a blockout MP4 to use as a reference video.

Everything runs locally. Nothing in this skill spends money. The only paid step is the Generate hook, and it is off unless the user turns it on themselves (see "Paid generation" below).

Repo root below is wherever MIND Previs is checked out (for example `~/code/mind-previs`). Run commands from there.

## 1. Start from a story sheet

Write a story sheet: one small JSON file, one line per shot. Copy the shape of `examples/rooftop-runner.sheet.json`.

```json
{
  "title": "Rooftop Runner", "aspect": "16:9", "ground": "rooftop",
  "style": "Photoreal, cinematic night city ...", "sound": "Footsteps on wet gravel ...",
  "cast":  [{ "id": "runner", "type": "person", "name": "Runner", "desc": "a courier in a dark hooded jacket",
              "path": [[-30, 0, 0], [-14, 4, 4], [10, 8, 8]], "poses": [[0, "crouch"], [1.6, "auto"]] }],
  "props": [{ "type": "crate", "at": [-12, 1.6] }],
  "shots": [{ "len": 3, "preset": "low-hero", "subject": "runner", "name": "Low hero start",
              "what": "The runner crouches at the edge, then sprints.", "fix": "Keep the horizon level." }],
  "beats": [3, 6.5]
}
```

- Units are metres and seconds. `path` points are `[x, z, seconds]`; `at` is `[x, z]`. Y is up.
- Cast types: person, car, truck, bike, box, crate, cylinder, ball, wall, ramp, tree, mountain, rock, building, tower, lamp, barrier, chair, table, water.
- Props take `rot` (degrees), `scale` (a number or `[x, y, z]`) and `y`. Keep them life-size: a 40 m tower in the middle of a road fills the shot camera.
- `"roads": [{ "follow": "car", "width": 9, "banks": 1.1, "extend": [40, 40] }]` lays a road along a cast member's path (banks are snowbanks along both edges).
- `"dress": [{ "road": 0, "type": "tree", "every": 8, "offset": [11, 30], "scale": [0.8, 1.5], "density": 0.8, "seed": 7 }]` scatters props along a road, clear of the road itself. See `examples/snowy-pass.sheet.json`.
- Poses: auto, stand, walk, run, sit, crouch, point, arms-up, fight, fall. `auto` picks walk or run from the speed.
- Grounds: asphalt, snow, concrete, rooftop, grass, floor, sand, water.
- `cut: false` on a shot makes it continue the previous camera move instead of hard-cutting.

Build it:

```bash
node tools/previs.mjs build my-story.sheet.json        # writes projects/<name>/project.json, prompt.txt, sheet.json
```

The build prints a conflict and pacing check. Fix every ERROR before going on.

## 2. Pick the camera for each shot

List the templates and speed ramps:

```bash
node tools/previs.mjs presets
```

26 camera templates (bullet-time, vertigo, threading-the-needle, dive, whip-pan, gods-eye-to-hero, wheel-level-chase, hero-arc, follow-and-reveal, barrel-roll, crash-zoom, breaking-the-surface, push-in, orbit-360, crane-up, drone-flyover, establishing, over-the-shoulder, pov, two-shot, close-up, high-angle, low-hero, dutch, tilt-up-reveal, pull-back-reveal) and 9 speed ramps (real-time, slow-motion, slow-mo-hit, ramp-in, hang-time, freeze-frame, speed-burst, ease-to-stop, fast-forward).

Change one shot in an existing project:

```bash
node tools/previs.mjs apply projects/rooftop-runner/project.json --shot 4 --preset hero-arc --subject runner --speed hang-time
```

It prints the new one-line camera description so you can check it reads right.

Rules of thumb:
- One move per shot. If you want two moves, split the shot (in the editor: S at the playhead) and set the second half to `cut: false`.
- Close-ups and over-the-shoulders need a person subject. Chases, dives and drone moves suit vehicles.
- Speed ramps change how fast the action plays, not the shot length.

## 3. Review the shots

```bash
node tools/previs.mjs describe projects/<name>/project.json    # one camera sentence per shot
node tools/previs.mjs check    projects/<name>/project.json    # conflicts + pacing, exit 1 on errors
node tools/previs.mjs render   projects/<name>/project.json --frames --out /tmp/frames.png   # 12 key frames
node tools/previs.mjs render   projects/<name>/project.json --stills --out /tmp/stills.png   # one still per shot, mid-shot
```

`check` also tests every shot at its middle: it warns when the subject is hidden (and names the blocker), out of frame, or under 3% of the frame. Fix every such warning.

Look at the stills sheet and the key-frame sheet. For each frame, ask:
- Is the subject in frame and the right size for the shot name (wide, medium, close-up)?
- Is anything between the camera and the subject (a wall, another person's back)?
- Does the camera height make sense (eye level for dialogue, low for hero, high for establishing)?
- Does the move continue across `cut: false` boundaries without a jump?

When a frame is wrong, fix it in the editor (section 5) or re-apply a different template, then render the frames again. Do not call a shot done from the numbers alone; look at the picture.

## 4. Write the notes

Every shot should carry two notes, which go straight into the timed prompt:

- **What happens**: the action in plain, concrete words. Who does what, where they end up. Include dialogue with the accent and tone, for example: `Maya says, in a quiet American accent: "Then why does it feel like a trap?"`
- **Camera fix**: one instruction the video model tends to get wrong for this shot, for example "Keep the camera locked to the side of the car; it never drops behind."

Add or change a note over any time range:

```bash
node tools/previs.mjs note projects/<name>/project.json --from 4 --to 9 --what "The SUV rams the rally car." --fix "No camera shake before the hit."
```

The auto camera description (lens, height, size, move, focus) is written for you; only write what the picture cannot say.

## 5. Fine-tune in the editor

```bash
npm start          # then open http://127.0.0.1:5830
```

- Open the project from the start screen (Saved projects) or with `http://127.0.0.1:5830/?project=<name>`.
- Drag red camera keys in the 3D view or the top-down plan. K adds a camera key at the playhead. With a key selected, "Set from 3D view" copies the orbit view into it. V looks through the shot camera.
- T toggles track-subject on the selected shot, so the camera keeps the person or prop framed.
- The Prompt tab shows the timed prompt, every conflict and the pacing summary live.
- Ctrl+S saves to `projects/<name>/`. Autosave runs anyway.

## 6. Preview the prompt and export

```bash
node tools/previs.mjs prompt projects/<name>/project.json      # timed prompt, HappyWan style
node tools/previs.mjs sheet  projects/<name>/project.json      # full shot sheet JSON
node tools/previs.mjs render projects/<name>/project.json --out projects/<name>/blockout.mp4 --width 1280 [--look grey|sketch|depth]
node tools/previs.mjs blender projects/<name>/project.json --blend projects/<name>/scene.blend
```

Before handing the prompt over, read it once end to end and check:
- Shot times add up to the clip length, and each shot has one clear action.
- No errors: `check` must exit 0. Errors include a take over 45 s or under 2 s, a shot under 0.5 s, or tracking a subject that was deleted. Read the warnings too: notes that say "static" on a moving camera, a close-up note on a wide framing, a camera inside an object, or a cut that crosses the line between two people.
- Pacing fits the platform. Under 2 s per shot reads as frantic; over 6 s on a static camera reads as slow.

## Paid generation (off by default)

The editor's Generate button can send the blockout and prompt to Kie.ai HappyWan. It never sends unless the user has done both of these themselves:

1. Put a key in env `KIE_API_KEY`, or in the macOS Keychain: `security add-generic-password -s mind-previs-kie -a kie -w`.
2. Started the helper with `MIND_PREVIS_SEND=1 npm start`.

Without both, Generate only shows the cost estimate and the exact request (a dry run). As an agent: never set `MIND_PREVIS_SEND=1`, never call the generate endpoint with dry run off, and never print the key. Use the cost command to answer price questions:

```bash
node tools/previs.mjs cost 15 --res 720P [--prime] [--ref 15]
```
