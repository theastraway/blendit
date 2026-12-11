# BlendIt

A free, open-source 3D camera blockout and previz editor for AI video.

Block out a scene with grey-box people, cars and props, then plan every shot. You set the lens, the move, the timing and the cuts, and you can see each one in 3D. BlendIt exports what a video model needs: a timed prompt, a shot sheet, a 12-frame key-frame sheet and a blockout MP4 to use as a reference video.

**Beats.** Give BlendIt a transcript, a script or a reference video and it cuts it into beats: one idea each, tied to the words. Each beat gets a job (hook, setup, explain, action, reveal, turn, question, payoff, call to action), and BlendIt designs a camera shot for every beat, so every cut lands on a beat. You review a storyboard with two stills per beat, write notes per beat, approve, then render. Each beat renders as its own clip, so changing one beat re-renders only that beat.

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

The editor works without them. Only those exports need them. Other settings are `BLENDIT_PORT` (default 5830) and `BLENDIT_PROJECTS` (default `./projects`).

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

**Beats**
- Import an SRT, a WebVTT (YouTube auto-captions keep word timing), a Whisper or faster-whisper JSON, or plain text (timings are estimated). Or point the CLI at a video: it transcribes locally when faster-whisper or whisper.cpp is installed, or falls back to the pauses in the audio.
- Beats break at sentence ends, pauses and the reference video's own scene cuts, between about 1.6 and 7 seconds each. Filler words and dead air are marked for the rough cut.
- Each beat has an intent and energy. The intent picks the camera: establishing or a pull-back for setup, a crash zoom or push-in for the hook, a tilt-up or crane for a reveal, a Dutch angle or vertigo for a turn, a chase or follow for action, a hero arc or orbit for the payoff. A presenter on their own gets front-side moves only. The same template is never used twice in a row, and beats longer than 6 s get a second, tighter shot.
- The Beats tab lists every beat with its words, intent, "what happens", notes and an approve box; click the words to jump there. The timeline shows a colored beat lane.
- Storyboard PNG: two shot-camera stills per beat with the words, job and notes. Approve this before rendering.
- `render --beats` writes one MP4 per beat to `beats/`, with a fingerprint per beat, and joins them. Re-running it renders only the beats whose camera, shots or scene changed.
- The Blender export adds a timeline marker per beat, a `blendit_beats.txt` text block and `--beat b03` to set the frame range to one beat.
- Re-edit: a note on one beat (typed in the Beats tab, passed on the command line, or left as a `note: ...` marker in `edit.blend`) re-designs that beat's camera, re-renders only its blockout, runs `render --real` for only that beat, and swaps only its strip in `edit.blend` (same frames, same trim). Every other beat's files stay byte-identical, and a report shows what re-billed with sha256 before and after. Real clips are cached by the beat's exact frames, prompt, model and resolution, so `reedit --undo` costs nothing. `render --real` uses the same exact key now, so editing one beat no longer re-bills its neighbours. See [docs/REEDIT.md](docs/REEDIT.md).
- Match-move: `blendit track` pins a title, logo or image to a surface in a real clip (planar tracking), so overlays stick without another video-to-video pass. The tracks also go into a `.blend` Movie Clip for Blender's camera solver or `pcam_solver`.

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

![Beats tab and beat lane](docs/screens/08-beats-tab.png)

![Storyboard: two stills per beat](docs/screens/09-storyboard-talk.png)

## Command line

```bash
node tools/blendit.mjs build   story.sheet.json            # story sheet -> projects/<name>/
node tools/blendit.mjs check   projects/x/project.json     # conflicts + pacing (exit 1 on errors)
node tools/blendit.mjs describe projects/x/project.json    # one camera sentence per shot
node tools/blendit.mjs prompt  projects/x/project.json     # timed prompt
node tools/blendit.mjs sheet   projects/x/project.json     # shot sheet JSON
node tools/blendit.mjs apply   projects/x/project.json --shot 2 --preset dive --subject car --speed hang-time
node tools/blendit.mjs note    projects/x/project.json --from 4 --to 9 --what "..." --fix "..."
node tools/blendit.mjs render  projects/x/project.json --out x.mp4 [--width 1280] [--look grey|sketch|depth]
node tools/blendit.mjs render  projects/x/project.json --frames --out frames.png
node tools/blendit.mjs render  projects/x/project.json --stills --out stills.png   # one still per shot
node tools/blendit.mjs blender projects/x/project.json --blend scene.blend
node tools/blendit.mjs cost    15 --res 720P [--prime] [--ref 15]
node tools/blendit.mjs presets

# Beats
node tools/blendit.mjs beats   talk.srt --build projects/talk           # transcript -> beats -> shots -> project
node tools/blendit.mjs beats   talk.vtt --video ref.mp4 --sheet base.sheet.json --out talk.sheet.json
node tools/blendit.mjs beats   ref.mp4 --build projects/ref             # transcribes locally, or uses pauses
node tools/blendit.mjs cuts    ref.mp4                                  # scene cuts + pauses (ffmpeg)
node tools/blendit.mjs transcribe ref.mp4                               # word timings (faster-whisper / whisper.cpp)
node tools/blendit.mjs beat    projects/talk/project.json --id b03 --note "tighter on the host" --approve
node tools/blendit.mjs redesign projects/talk/project.json              # re-design shots from the beats
node tools/blendit.mjs render  projects/talk/project.json --storyboard  # two stills per beat
node tools/blendit.mjs render  projects/talk/project.json --beats [--only b03,b04] [--force]
node tools/blendit.mjs reedit  projects/talk --beat b03 --note "tighter on her"   # one beat: redesign, render, v2v, swap
node tools/blendit.mjs reedit  projects/talk --vse                     # apply Beats-tab notes and edit.blend "note:" markers
node tools/blendit.mjs reedit  projects/talk --undo                    # put the last re-edit back (free)
node tools/blendit.mjs track   real_b03.mp4 --region 0.4,0.4,0.2,0.1 --text MIND --blend tracks.blend
```

With `--sheet`, the beats keep that sheet's cast, props, roads and style and stretch its cast timing to the new length. Without it, BlendIt uses a talking-head stage: a presenter, a back wall and two lights.

To transcribe locally: `python3 -m venv ~/.blendit/venv && ~/.blendit/venv/bin/pip install faster-whisper` (the first run downloads the `base.en` model; set `BLENDIT_WHISPER_MODEL` for another). Or `brew install whisper-cpp` and set `BLENDIT_WHISPER_MODEL` to a ggml model file.

`render` drives the same editor in headless Chrome, so the MP4 matches what you see in the app.

## Blender

```bash
node tools/blendit.mjs blender examples/snowy-pass/project.json --blend snowy.blend
```

This writes `export_scene.py` next to the project. If Blender is installed, it also runs `blender -b` to save the `.blend` file.

The scene contains:
- grey-box stand-ins for every object, animated along their paths
- the camera, with lens, focus and keyframes baked at the project frame rate
- a timeline marker at the start of each shot, named after it
- every Sim object baked for real (see below)

Replace the stand-ins with real models and render.

### Sims: sand pour, snow, jello, mud, water, fracture, cloth

Add a **Sim** from the palette (or `blendit sim add <project.json> --preset pour`), pick one of seven one-click
presets, place and time it. On Blender export it is baked into the `.blend`: grains with the free GPU MPM solver
(`blender/addons/mpm_grains.py`), fracture with Cell Fracture plus rigid body baked to keyframes, cloth with
Blender's cloth solver baked to shape keys. Free stand-in for Grain Operator's presets. Details: [docs/SIMS.md](docs/SIMS.md).

## Blender add-ons (free MIND Builder Pack)

BlendIt sets up **45 free, open-source Blender add-ons** for the whole loop: build (MPFB humans,
Bagapie, Gorani city blocks, terrain, trees), simulate (Cell Fracture, RBD nodes, ClothDrop, particle
baking), light, camera (Camera Shakify, camera rigs, dolly zoom, motion blur), animate (Rigify, Moveset,
retargeting), render and **edit** (Power Sequencer, SRT subtitles, BPM beat grid, motion tracking), so
you can cut the real video in Blender's sequencer. Every one comes from extensions.blender.org
(GPL-compatible) or ships with Blender. Nothing paid is ever installed: paid add-ons are only listed.

```bash
npm run blendit -- addons list                  # what each one does and when to use it
npm run blendit -- addons install               # install + enable in your Blender (5.2+), needs internet
npm run blendit -- addons check --smoke         # which are enabled (also shown in the Add-ons tab)
```

The first install downloads about 40 packages: allow 5-10 minutes. The list lives in
`blender/addons/pack.json`.

**Sand, snow, jello, mud and water:** `blender/addons/mpm_grains.py` is a free GPU MPM simulator
(Taichi, runs on Apple Metal, CUDA, Vulkan or CPU). It bakes a point cache that
`mpm_to_blender.py` brings into Blender as an animated point cloud or meshed surface:

```bash
uv venv -p 3.12 ~/.cache/mind-mpm && uv pip install -p ~/.cache/mind-mpm/bin/python taichi numpy
~/.cache/mind-mpm/bin/python blender/addons/mpm_grains.py --preset pour --material sand --collider sphere --out /tmp/sand
blender -b --python blender/addons/mpm_to_blender.py -- --cache /tmp/sand --save sand.blend
```

Where this is going (render to real video and edit it in the same project): [docs/LOOP.md](docs/LOOP.md).

## Edit the real video (Blender VSE)

`blendit edit` cuts the beats in Blender's sequencer. Each beat gets one strip on channel 2: its real v2v clip
(`beats[].clip`, or `real/real_<beat>.mp4` from `render --real`) when there is one, otherwise its blockout clip `beats/<beat>.mp4`
(rendered on demand). It also adds a caption per beat from `edit/edit.srt`, a music strip, BPM markers
(audio_trigger_lite, tempo detected from the music when you don't give one), a marker per beat, and
H.264 MP4 output with BL_FastStart switched on.

```bash
node tools/blendit.mjs edit projects/talk --music song.mp3 --bpm auto   # write projects/talk/edit.blend
node tools/blendit.mjs edit projects/talk --pull                        # trims made in Blender -> project.json
node tools/blendit.mjs edit projects/talk --trim b02 --in 0.4 --out 2.9 # trim a beat from the command line
node tools/blendit.mjs edit projects/talk --export [--fast]             # edit/final.mp4, H.264 + fast start
```

Trims round-trip through `project.json`: `beats[].clip`, `in`, `out` (seconds inside the clip) and `clipDur`.
In the editor the timeline has a **REAL** lane: green is a real clip, grey is the blockout. Drag the white
handles to trim, or type in/out on the beat's card in the Beats tab. **Build edit.blend**, **Pull trims from Blender**
and **Export MP4** are in the Beats tab. Rebuilding first pulls any trims you made in Blender (when edit.blend is
newer than project.json), so neither side loses work. Clips at another frame rate are conformed to the project's
rate in `edit/conform/` first.

Blender 5.3 note: the SRT Subtitle Importer add-on's import fails on 5.3 (it passes `move_strips`, which Blender
removed), so BlendIt builds the same captions as native text strips from `edit/edit.srt`. Its SRT export still works.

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
   security add-generic-password -s blendit-kie -a kie -w
   ```
2. **Sending turned on.** Start the helper with:
   ```bash
   BLENDIT_SEND=1 npm start
   ```
   With `BLENDIT_SEND=0`, or with the variable unset, every paid call is disabled.

Even with both set, the editor asks you to confirm the price before it sends. The key is read only by the local helper. It is never sent to the browser and never printed.

The request path was verified live on 2026-12-11: the helper uploads the MP4 to Kie's file upload (`kieai.redpandaai.co/api/file-stream-upload`, under a unique file name), then calls `createTask` on `happywan/video-prime` in edit mode (`reference_task_type: "edit"`, `duration: -1`, `aspect_ratio: "adaptive"`). A 3 s edit at 1080P cost 257.6 credits and finished in about 2 minutes. `GET /api/generate/<taskId>` returns `state`, `urls` and `credits`. The request and response shapes live in `server/kie.mjs`, and the captured responses in `tools/fixtures/kie/` are checked by `npm test`.

### Real footage per beat: `render --real`

```bash
node tools/blendit.mjs render projects/x/project.json --real                     # plan + cost only, sends nothing
BLENDIT_SEND=1 node tools/blendit.mjs render projects/x/project.json --real --yes --max-usd 5
#   [--prime] [--res 1080P|720P] [--only b02,b05] [--force] [--no-continuity]
```

For each beat, BlendIt renders the blockout clip (`beats/bNN.mp4`), uploads it, and runs one HappyWan edit task. The result is trimmed to the beat's exact length and frame size as `real/real_bNN.mp4`. The beats are then joined into `real.mp4`. A beat with no real clip yet (for example one left out by `--only`) is filled with its blockout, so the cut is always full length.

- **Cost first.** Every run prints each beat's action (`send`, `cached`, `resume`) and the estimated credits. Kie bills input plus output seconds. Nothing is sent unless `BLENDIT_SEND=1` and `--yes` are both set and the total is under `--max-usd`. The Kie balance is checked (free) before the first upload.
- **Never pays twice.** `real/manifest.json` stores a key per beat: the beat fingerprint (camera, shots, scene) plus the prompt, model and resolution. A re-run with no changes sends nothing. Changing one beat re-sends only that beat. A task that was created but not finished (crash, timeout) is resumed on the next run without a new charge. Kie does not bill failed tasks, so a failed beat is simply sent again.
- **Continuity.** The previous beat's last real frame is sent as Image1, so the people, vehicles, location and grade carry across the cut. It is deliberately not part of the cache key, so re-doing one beat never re-bills its neighbours.
- **Short beats.** HappyWan needs at least 2 s of reference video, so shorter beats are padded by holding the last frame, then trimmed back.
- **Short prompts.** Each beat's prompt follows Kie's official edit example: what changes (cast, style, what happens, notes), what stays (camera, framing, timing, motion from Video1), and one exclusions line. It is about 100 words.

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
npm test                    # core + re-edit tests (no browser, no network, no paid calls)
node tools/ui-check.mjs     # headless end-to-end check against a running `npm start`
npm run test:edit           # edit stage against real Blender + ffmpeg (build, round-trip trims, export)
node tools/ui-edit-check.mjs  # headless check of the REAL lane and the Beats tab edit buttons
```

The code is split into:
- `src/core`: the model, curves, evaluation, presets, descriptions, sheets and the Blender export. Plain JavaScript that runs in both Node and the browser.
- `src/editor`: the Three.js editor.
- `server`: the local helper and the headless renderer.

## Credits

Inspired by the idea of AI-video blockout editors: plan the camera in 3D first, then hand the video model a reference it can follow. Built by MIND (m-i-n-d.ai) with three.js, Vite and puppeteer-core.

The Blender add-on pack installs other people's free add-ons from extensions.blender.org; each keeps its own license and authors (listed in `blender/addons/pack.json`). `mpm_grains.py` uses [Taichi](https://github.com/taichi-dev/taichi) (Apache-2.0) and the MLS-MPM method of Hu et al. 2018, with sand plasticity after Klar et al. 2016 and snow after Stomakhin et al. 2013.

Background reading:
- [Dreamina Seedance 2.5 3D blockout to video](https://dreamina.capcut.com/seedance/seedance-2-5-3d-blockout-to-video)
- [AIVideoSensei previz workflow](https://aivideosensei.com/guides/seedance-2-5-previz-workflow)

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
