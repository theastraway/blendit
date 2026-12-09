# MIND Previs

A free, open-source 3D camera blockout and previz editor for AI video.

Block out a scene with grey-box people, cars and props, then plan every shot. You set the lens, the move, the timing and the cuts, and you can see each one in 3D. MIND Previs exports what a video model needs: a timed prompt, a shot sheet, a 12-frame key-frame sheet and a blockout MP4 to use as a reference video.

No sign-up, no account and no cloud. Everything runs on your machine at `127.0.0.1`.

![Editor with the Snowy Pass example](docs/screens/01-editor-snowy-pass.png)

## Install and run

You need Node.js 20 or newer.

```bash
npm i && npm start
```

Then open **http://127.0.0.1:5830**.

`npm start` builds the editor and starts a small local helper. The helper saves projects and renders MP4s. It listens only on 127.0.0.1 and refuses requests sent to any other host name.

Optional tools, found automatically when installed:

| Tool | Used for | Override |
|---|---|---|
| FFmpeg | MP4 export | `FFMPEG_PATH` |
| Google Chrome or Chromium | Headless rendering from the command line | `CHROME_PATH` |
| Blender 4+ | Making a `.blend` file from a project | `BLENDER_PATH` |

The editor works without them. Only those exports need them. Other settings are `MIND_PREVIS_PORT` (default 5830) and `MIND_PREVIS_PROJECTS` (default `./projects`).

## Features

**Scene**
- Grey-box mannequins with poses: walk, run, sit, crouch, point, arms up, fight and fall.
- Cars, trucks and motorbikes with turning wheels and a car-shaped body, plus 16 kinds of props (mountains included).
- Roads that follow a vehicle's path, with optional snowbanks, and scattered trees and rocks along them (`roads` and `dress` in a story sheet).
- Move, rotate and scale gizmos.
- Keyframed subject paths: people and vehicles face the way they travel unless you turn that off.
- Grounds: asphalt, snow, concrete, rooftop, grass, interior floor, sand and water.

**Camera**
- Spline camera keys with four easings: smooth, ease, linear and hold. Each key sets lens, roll and focus distance. The f-stop is set for the whole project.
- Track-subject keeps a person or prop framed.
- Follow mode rides along with a moving subject, in heading, world or mount (POV) space.
- Shot camera view with a real lens field of view and depth of field. It is the large pane; the 3D view and the plan sit beside it, and the 3D view frames the whole scene on load.

**Timeline**
- Split shots, hard cuts or continuous takes, and drag shot edges.
- Per-shot speed ramps: slow motion, hang time, freeze frame, speed burst and more.
- Beat markers you can tap in while the clip plays.
- Set the clip length to match a reference video. Imported video plays in sync in the corner.

**Templates**
- 26 camera templates, including bullet time, vertigo (dolly zoom), threading the needle, FPV dive, whip pan, god's eye to hero, wheel-level chase, hero arc, follow and reveal, barrel roll, crash zoom, over-the-shoulder, two-shot, close-up, POV and pull-back reveal.
- 9 speed ramps.
- Templates are built around the subject you pick, so one click gives a usable move.

**Notes**
- Each time range carries "what happens" and "camera fix" notes.
- An automatic camera description gives lens, height, shot size, move and focus for every shot.

**Checks**
- Conflict check: take length limits, very short shots, notes that contradict the camera (for example "static" on a moving shot), a camera inside an object, and line crossing between two people.
- Framing check at the middle of every shot: warns when the tracked subject is hidden behind something (and names it), out of frame, or under 3% of the frame. Wide shots such as establishing and pull-back reveal get a note instead.
- Pacing summary: cuts per minute, plus the shortest and longest shot.

**Looks**
- Grey (soft shadows, contact shadows under every object, a sky gradient and horizon fog), sketch (white with ink edges) and depth.

**Exports**
- Shot sheet JSON.
- Timed prompt in the HappyWan style.
- 12-frame PNG key-frame sheet, and a stills sheet with one shot-camera frame from the middle of every shot.
- Blockout MP4.
- Blender scene: a `.py` script, or a `.blend` file when Blender is installed.
- Full project JSON.

**Comfort**
- Undo and redo with 200 steps.
- Keyboard shortcuts.
- Autosave to the browser and to `projects/`, with backups kept in `projects/<name>/history/`.

**Generate (optional)**
- Sends the blockout MP4 and the timed prompt to Kie.ai HappyWan.
- It shows the cost first and is off by default. See below.

![Camera templates](docs/screens/02-templates-hero-arc.png)

## Examples

Three example projects ship in `examples/`. Open them from the start screen.

- **Snowy Pass**: a rally car chased by an SUV down a mountain pass. Wheel-level chase, dive, bullet time, follow and reveal.
- **Rooftop Runner**: a parkour courier and a drone. Low hero, threading the needle, a hang-time leap.
- **The Offer**: a two-person dialogue in a cafe. Establishing shot, two-shot, over-the-shoulders, close-up.

Each example starts as a story sheet: one small JSON file with one line per shot (`examples/*.sheet.json`). Running `npm run examples` rebuilds them.

One shot-camera still from the middle of every shot:

![Snowy Pass stills](docs/screens/05-stills-snowy-pass.png)
![Rooftop Runner stills](docs/screens/06-stills-rooftop-runner.png)
![The Offer stills](docs/screens/07-stills-the-offer.png)

![Prompt and checks, sketch look](docs/screens/03-prompt-and-checks-sketch-look.png)

## Command line

```bash
node tools/previs.mjs build   story.sheet.json            # story sheet -> projects/<name>/
node tools/previs.mjs check   projects/x/project.json     # conflicts + pacing (exit 1 on errors)
node tools/previs.mjs describe projects/x/project.json    # one camera sentence per shot
node tools/previs.mjs prompt  projects/x/project.json     # timed prompt
node tools/previs.mjs sheet   projects/x/project.json     # shot sheet JSON
node tools/previs.mjs apply   projects/x/project.json --shot 2 --preset dive --subject car --speed hang-time
node tools/previs.mjs note    projects/x/project.json --from 4 --to 9 --what "..." --fix "..."
node tools/previs.mjs render  projects/x/project.json --out x.mp4 [--width 1280] [--look grey|sketch|depth]
node tools/previs.mjs render  projects/x/project.json --frames --out frames.png
node tools/previs.mjs render  projects/x/project.json --stills --out stills.png   # one still per shot
node tools/previs.mjs blender projects/x/project.json --blend scene.blend
node tools/previs.mjs cost    15 --res 720P [--prime] [--ref 15]
node tools/previs.mjs presets
```

`render` drives the same editor in headless Chrome, so the MP4 matches what you see in the app.

## Blender

```bash
node tools/previs.mjs blender examples/snowy-pass/project.json --blend snowy.blend
```

This writes `export_scene.py` next to the project. If Blender is installed, it also runs `blender -b` to save the `.blend` file.

The scene contains:
- grey-box stand-ins for every object, animated along their paths
- the camera, with lens, focus and keyframes baked at the project frame rate
- a timeline marker at the start of each shot, named after it

Replace the stand-ins with real models and render.

## Claude Code skill

`skills/camera-control/SKILL.md` teaches an agent to use the command-line tool. It covers:
- reviewing shots
- fixing camera keys
- writing "what happens" notes
- previewing the prompt with the conflict check
- checking pacing

To install it, copy the folder into `~/.claude/skills/`.

## Generate with Kie.ai HappyWan (off by default)

The Generate button shows the cost estimate and the exact request. By default this is a dry run and it never sends anything.

A real, paid request needs both of the following, set up by you:

1. **A Kie.ai key.** Set env `KIE_API_KEY`, or store the key in the macOS Keychain:
   ```bash
   security add-generic-password -s mind-previs-kie -a kie -w
   ```
2. **Sending turned on.** Start the helper with:
   ```bash
   MIND_PREVIS_SEND=1 npm start
   ```
   With `MIND_PREVIS_SEND=0`, or with the variable unset, every paid call is disabled.

Even with both set, the editor asks you to confirm the price before it sends. The key is read only by the local helper. It is never sent to the browser and never printed.

![Dialogue example, depth look and notes](docs/screens/04-dialogue-depth-look-notes.png)

## Shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| K / Shift+K | Add or update a camera key / jump to the next key |
| S | Split the shot at the playhead |
| C | Toggle a hard cut at the shot start |
| T | Track the selected subject in this shot |
| N | Note for the current shot |
| B | Beat marker at the playhead |
| W / E / R | Move / rotate / scale gizmo |
| F | Frame the selection |
| V | Put the 3D view where the shot camera is |
| 1 / 2 / 3 | Grey / sketch / depth look |
| ← → | Step one frame (Shift: one second) |
| ↑ ↓ | Previous / next shot |
| Delete | Delete the selection |
| Ctrl/Cmd+Z, Shift+Z | Undo, redo |
| Ctrl/Cmd+S | Save to `projects/` |
| ? | Help |

## Development

```bash
npm run dev                 # helper + Vite dev server with hot reload
npm test                    # core tests (no browser, no network)
node tools/ui-check.mjs     # headless end-to-end check against a running `npm start`
```

The code is split into:
- `src/core`: the model, curves, evaluation, presets, descriptions, sheets and the Blender export. Plain JavaScript that runs in both Node and the browser.
- `src/editor`: the Three.js editor.
- `server`: the local helper and the headless renderer.

## Credits

Inspired by the idea of AI-video blockout editors: plan the camera in 3D first, then hand the video model a reference it can follow. Built by MIND (m-i-n-d.ai) with three.js, Vite and puppeteer-core.

Background reading:
- [Dreamina Seedance 2.5 3D blockout to video](https://dreamina.capcut.com/seedance/seedance-2-5-3d-blockout-to-video)
- [AIVideoSensei previz workflow](https://aivideosensei.com/guides/seedance-2-5-previz-workflow)

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
