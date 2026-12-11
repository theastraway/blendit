# The BlendIt loop: build → simulate → blockout → real video → edit → re-edit

Plan, Dec 11 2026. Goal: one editor where you build a 3D scene, render it to **real video** with
video-to-video AI (HappyWan via Kie), then cut that real video in the same project and send only the
beats you changed back for another pass. It combines Tein's blockout editor (camera templates, shot
sheet), the Chase AI editing workflow (beats, storyboard before render, per-beat renders), NeDO cloth,
MPFB humans, and the free Blender add-on pack (`blender/addons`, see `blendit addons list`).

## What exists today (v0.1 + beats, `c636bbd`, + add-ons)
| Stage | Where | State |
|---|---|---|
| Story → beats → shots | `src/core/beats.js`, Beats tab, `blendit beats` | Shipped |
| 3D blockout, 26 camera templates, timeline | editor, `src/core/presets.js` | Shipped |
| Blockout MP4, storyboard, per-beat clips | `render --beats`, `--storyboard` | Shipped (reuses unchanged beats) |
| Blender export (.blend with beat markers) | `src/core/blender.js`, `/api/blender` | Shipped |
| Free add-on pack (build, sim, camera, animate, render, edit) | `blender/addons`, Add-ons tab, `blendit addons` | Shipped (this change) |
| GPU sand/snow/jello/mud/water | `blender/addons/mpm_grains.py` | Shipped (this change) |
| HappyWan v2v generate (whole clip) | `/api/generate`, `server/kie.mjs` | Verified live Dec 11 (PR #1): upload + `happywan/video-prime` edit, 3 s 1080P = 257.6 credits |
| Edit the real video (VSE edit.blend, REAL lane, trim round-trip, H.264 fast-start export) | `src/core/edit.js`, `server/edit.mjs`, `blendit edit`, `/api/edit` | Shipped (to-do edcb5835) |
| Sim objects (sand/snow/jello/mud/water, fracture, cloth) baked into the .blend | `src/core/sims.js`, `blendit sim`, docs/SIMS.md | Shipped (follow-up 5) |
| Re-edit loop | none | To build |

## The loop
```
 story/transcript ─► beats ─► shots (BlendIt camera) ─► Blender scene (add-on pack, sims, MPFB)
                                                            │ render per beat (Eevee, 1-tree method)
                                                            ▼
                         blockout_b01.mp4 … b0N.mp4  (+ depth / mask passes)
                                                            │ HappyWan video-prime, reference_task_type=edit
                                                            ▼
                         real_b01.mp4 … (one Kie task per beat, cached by beat fingerprint)
                                                            │
                                                            ▼
     EDIT: Blender VSE project (power_sequencer, SRT beats, audio_trigger_lite BPM grid)
           + BlendIt timeline mirrors it (same beats, same cuts)
                                                            │ notes on a beat ("tighter", "swap car")
                                                            ▼
     RE-EDIT: change camera/scene for that beat only ─► re-render that beat ─► re-v2v that beat ─► swap clip
```

### 1. Render passes for v2v (build)
Per beat, render the blockout plus a depth pass and an object-ID mask from Blender (Eevee, fast).
HappyWan `edit` keeps layout and motion from Video1. The prompt comes from `buildPrompt()` per beat
("Video1 is a rough Blender animation used only as a layout guide…", proven on the GT3 and street films).

### 2. Video-to-video per beat (render)
- Model `happywan/video-prime` (or `happywan/video`), `reference_task_type: "edit"`, `duration: -1`,
  `aspect_ratio: "adaptive"`, `reference_video_urls: [blockout_bNN.mp4]` (2-45 s each; in + out ≤ 90 s).
- Cache key = beat fingerprint (already in `beats.js`) + prompt + model + resolution. Unchanged beats
  never re-bill. Cost shown before sending (`estimateCost`); paid sending stays behind `BLENDIT_SEND=1`.
- Continuity: pass the previous beat's last frame as an image reference so beats cut together.
- Kie upload and the Prime model id are verified (PR #1, fixtures in `tools/fixtures/kie/`); per-beat calls
  reuse `server/kie.mjs`. Paid sends render at 1080P (Anthony's rule, Dec 11 decision).

### 3. Edit the real video (edit)
- `blendit edit <project>` writes `edit.blend`: a VSE timeline with one strip per beat (real clip if present,
  else blockout), SRT beat captions, music strip, and BPM markers. Blender's sequencer plus the
  pack's power_sequencer, SRT importer and audio_trigger_lite do the cutting.
- BlendIt's timeline gets a **Real** lane that shows the real clip for each beat, so trims made in
  BlendIt (beat in/out) and in the VSE round-trip through `project.json` (`beats[].clip`, `in`, `out`).
- Final export: `blender -b edit.blend -a` (FFmpeg H.264 + BL_FastStart), or ffmpeg concat for speed.

### 4. Re-edit loop
A note on a beat (Beats tab or VSE marker) → `redesign` that beat only → re-render blockout for that beat
→ re-v2v that beat → swap the strip. Everything else stays byte-identical. Match-move (auto_track /
pcam_solver) lets 3D overlays (logos, titles, MIND props) stick to the real clip without another v2v pass.

## Staged follow-ups (MIND to-dos)
1. ~~**v2v live test**~~: done in PR #1 (Dec 11, task d93b296c, 1080P).
2. **Per-beat v2v with cache**: `render --real` per beat, fingerprint cache, continuity frame, cost gate.
3. **Edit stage**: `blendit edit` → VSE `.blend` with beat strips, SRT, music, BPM markers; Real lane in the editor.
4. **Re-edit loop**: note → redesign one beat → re-render → re-v2v → swap, with a diff view of what re-billed.
5. **Sims in BlendIt** (shipped, see docs/SIMS.md): a "Sim" object type (sand pour, snow, fracture, cloth) that exports to Blender via
   `mpm_grains` / cell_fracture / NeDO and shows a proxy in the 3D view.
