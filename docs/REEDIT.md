# Re-edit: a note on one beat re-does only that beat

Step 4 of the BlendIt loop (build → blockout → `render --real` → `blendit edit` → re-edit). You watch the
cut, leave a note on one beat, and BlendIt re-does that beat and nothing else:

```
note on b03 ─► redesign b03's camera ─► re-render beats/b03.mp4 ─► render --real b03 only (or the cache)
            ─► swap strip b03 in edit.blend (same frames, same trim)
               every other beat: same bytes, same strip, no charge, and a sha256 report that proves it
```

## Leaving a note

All handled by `blendit reedit <project dir>`:

| Where | How |
|---|---|
| Command line | `blendit reedit projects/talk --beat b03 --note "tighter on her"` (or `--t 9.2` seconds, `--frame 220`) |
| Beats tab | Type a note on the beat and save. The next `blendit reedit projects/talk` picks up every note added since the last re-edit. |
| Blender edit | In `edit.blend`, add a timeline marker named `note: tighter` over the beat's strip (or `note b03: ...` to name the beat), then `blendit reedit projects/talk --vse`. The strip under the marker decides the beat, so trims in the edit don't confuse it. Applied markers are renamed `done: ...`. |
| Undo | `blendit reedit projects/talk --undo` puts the project back as it was before the last re-edit. Its real clips come back from the cache, so an undo costs nothing. Run it again to redo. |

`--preset <template>` forces a camera template. Otherwise the note's words pick one: "tighter / closer /
face" → close-up or push-in, "wider / establish" → pull-back or establishing, "heroic / from below" →
low hero, "from above" → high angle, "orbit", "reveal", "uneasy / dutch", "follow / chase", "calmer",
"punchier". A template id or label in the note wins ("use orbit-360"). With no match, the beat gets the
next best template for its job that differs from its current shot and its neighbours.

The redesign keeps the beat's shot timing and speed ramp, so scene time for every later beat is unchanged.

## How "only that beat" is proven

- **Exact frame hash.** For each beat, every frame it owns is evaluated (camera position, rotation, lens,
  focus, every object's pose) and hashed with the static scene. A beat re-renders only when its own frames
  change. A change that really does leak, like a speed ramp that shifts scene time for everything after
  it, is caught and re-billed honestly.
- **One cache key for both paths.** `render --real` now keys its cache on that frame hash too (material
  v2). The old key looked at camera keys within 0.5 s of a beat, so editing one beat also invalidated its
  neighbours, and a plain `render --real` would have re-billed them. Clips made under the old v1 keys still
  count as cached, so nothing re-bills on upgrade. `render --beats` reuses blockouts by the same hash.
- **Frame ownership.** A beat owns the frames whose time falls inside it (`ceil(start × fps)` up to
  `ceil(end × fps)`). Before, clips started at `round(start × fps)`, so a beat's first frame could still
  show the previous beat's shot: a one-frame flash in its v2v clip. `render --beats`, the Blender beat
  markers and the re-edit all use the new ranges.
- **Every real clip is kept.** `real/cache/<key>.mp4` holds every clip `render --real` finished, by key,
  so a note that is undone, or a camera that goes back, brings its clip back for free.
- **Report.** `reedit/report-<time>.md` (and `.json`) lists each beat: re-rendered or kept, v2v sent / from
  cache / not sent / kept, the estimated credits, and sha256 of its blockout and real clip before → after.
  It ends with "Untouched beats byte-identical: N/N", and the CLI exits 1 if any untouched beat changed.

## Paying for v2v

The paid pass is `render --real` for the changed beats only: same prompt, same continuity frame (the last
frame of the previous beat's real clip), same balance check, same 2 s minimum, same manifest. Defaults
match it: `happywan/video`, 1080P, continuity on (`--prime`, `--res`, `--no-continuity` to change).

Nothing is sent unless `BLENDIT_SEND=1` **and** `--yes` (and the cost is under `--max-usd` if given). Without
them it is a dry run: the exact Kie request and its cost go to `real/pending/<beat>.json`, the stale real
clip leaves the edit (it stays in the cache), and the beat's strip shows the new blockout until a paid pass.

## Files

```
project.json             notes are saved on the beat; project.prev.json is the version before the re-edit
beats/bNN.mp4            blockout per beat (render --beats)
real/real_bNN.mp4        real clip per beat, real/manifest.json (render --real)
real/cache/<key>.mp4     every real clip made, by key
real/pending/bNN.json    dry run: the request that would be sent
real/reedit.json         beat states the clips were made from, applied markers, note counts
edit.blend               the edit (blendit edit); made on the first re-edit if missing
reedit/report-*.md|json  the proof
```

## Match-move: overlays that stick to the real clip

`blendit track real_b03.mp4 --region x,y,w,h --text "MIND" [--image logo.png] [--start s --end s] [--blend tracks.blend]`

`region` is the surface on the first frame (0-1 of the frame). BlendIt finds corner features on it,
tracks them with pyramidal Lucas-Kanade forward and backward (a point is dropped if tracking it back misses
by more than 1 px), fits the homography from each point's first-frame position with RANSAC and a least
squares refit, and warps the overlay onto the surface every frame. One in five features is held out of the
fit, and their distance from where the fit predicts is reported as drift, so you see how well it sticks.

Blender's own tracker needs a Clip Editor window, which headless Blender does not have, so the tracking
runs in OpenCV (installed once into `~/.cache/blendit/track-venv`, free). `--blend` writes the tracks into
a Blender Movie Clip, including four `corner_*` tracks for the overlay. In Blender, select the corner tracks
and use Track → Create Plane Track for a Plane Track Deform node, or run Solve Camera Motion or the
`pcam_solver` add-on (MIND Builder Pack) on the KLT tracks for a 3D camera.

Measured on the MIND GT3 film (HappyWan v2v, 1080×1920), 17.5-19.1 s, a fast push-in on the tunnel portal:
38 frames, the overlay grows about 2.8×, held-out drift median 1.9 px and p95 6.5 px, which is 0.7% / 1.5%
of the overlay's size. On a synthetic plane with a known homography the corners land within 2 px.
