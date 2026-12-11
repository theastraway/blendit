# BlendIt match-move -> Blender: load the real clip as a Movie Clip and write the 2D tracks from
# tools/track.py into it, plus the overlay's four corner tracks, so Blender's own tools take over:
# Solve Camera Motion, the pcam_solver add-on, or a Plane Track (select the four "corner" tracks,
# Track > Create Plane Track) feeding a Plane Track Deform node.
#
#   blender -b --factory-startup --python blender/reedit/clip_tracks.py -- tracks.json out.blend
#
# Blender's tracking operators need a Clip Editor window, which headless Blender does not have, so the
# tracking itself runs in tools/track.py and this script only writes the data (bpy data API, no ops).
# Prints: BLENDIT_CLIP {"tracks": N, "markers": M, "frames": [a, b], "blend": "..."}
import json
import os
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1:]
data = json.load(open(argv[0]))
out = os.path.abspath(argv[1])

clip = bpy.data.movieclips.load(os.path.abspath(data["clip"]))
w, h = data["width"], data["height"]
f0 = data["start_frame"] + 1                      # movie clip frames count from 1
f1 = f0 + data["frames"] - 1
sc = bpy.context.scene
sc.render.fps = int(round(data["fps"]))
sc.render.resolution_x, sc.render.resolution_y = w, h
sc.frame_start, sc.frame_end = f0, f1
sc.active_clip = clip
tracking = clip.tracking
markers = 0


def add_track(name, frames):
    global markers
    first = min(int(k) for k in frames) + 1
    tr = tracking.tracks.new(name=name, frame=first)  # starts where tracking found it (re-seeded tracks start late)
    for fk, (x, y) in sorted(frames.items(), key=lambda kv: int(kv[0])):
        m = tr.markers.insert_frame(int(fk) + 1, co=(x / w, 1.0 - y / h))
        m.mute = False
        markers += 1
    last = max(int(k) for k in frames) + 1
    if last < f1:  # mark the track as ended where tracking lost it
        tr.markers.insert_frame(last + 1, co=tr.markers.find_frame(last).co).mute = True
    return tr


for t in data.get("tracks", []):
    add_track("klt_%d" % t["id"], t["frames"])

# The overlay quad's corners as four tracks (top-left, top-right, bottom-right, bottom-left).
for i, label in enumerate(["corner_tl", "corner_tr", "corner_br", "corner_bl"]):
    add_track(label, {str(fr["f"]): fr["quad"][i] for fr in data["per_frame"]})

os.makedirs(os.path.dirname(out), exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=out, compress=False)
print("BLENDIT_CLIP " + json.dumps({"tracks": len(tracking.tracks), "markers": markers, "frames": [f0, f1], "blend": out}))
