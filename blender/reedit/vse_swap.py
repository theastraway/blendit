# BlendIt re-edit: swap the strips of re-done beats in an edit .blend (made by `blendit edit`), leaving
# every other strip, caption, music strip and marker alone.
#
#   blender -b edit.blend --factory-startup --python blender/reedit/vse_swap.py -- job.json
#
# job.json: {"blend": "/abs/edit.blend",
#            "swap": [{"id": "b03", "path": "/abs/real/real_b03.mp4", "clip": "real/real_b03.mp4", "kind": "real"}],
#            "done_markers": ["note: tighter"]}
# A beat's strip is the one whose "blendit_beat" property (or name) is the beat id. It is replaced by a new
# movie strip on the same channel, at the same timeline frames, with the same trim into the clip (frame
# offsets), the same props and colour tag, so the cut does not move and `blendit edit --pull` still reads it.
# Note markers that were applied are renamed "done: ..." so the next re-edit does not apply them twice.
# Prints: BLENDIT_SWAP {"swapped": [{"id", "from", "to", "start", "end", "inF"}], "strips": [...]}
import json
import os
import sys

import bpy

job = json.load(open(sys.argv[sys.argv.index("--") + 1]))
sc = bpy.context.scene
ed = sc.sequence_editor or sc.sequence_editor_create()
coll = ed.strips if hasattr(ed, "strips") else ed.sequences


def all_strips():
    return list(ed.strips_all if hasattr(ed, "strips_all") else ed.sequences_all)


def beat_strip(bid):
    for s in all_strips():
        if s.get("blendit_beat") == bid and s.type in ("MOVIE", "COLOR"):
            return s
    for s in all_strips():
        if s.name == bid and s.type in ("MOVIE", "COLOR"):
            return s
    return None


swapped = []
for j in job.get("swap", []):
    bid = j["id"]
    old = beat_strip(bid)
    if old is None:
        print("BlendIt: no strip for beat", bid)
        continue
    channel, start, dur = old.channel, old.frame_final_start, old.frame_final_duration
    in_f = int(round(old.frame_offset_start)) if old.type == "MOVIE" else 0
    was = bpy.path.abspath(old.filepath) if hasattr(old, "filepath") else None
    props = {k: old[k] for k in old.keys() if k.startswith("blendit_")}
    mute, color_tag = old.mute, getattr(old, "color_tag", None)
    coll.remove(old)
    # add it on a free channel first: untrimmed it can overlap the next beat, and Blender would bump it
    free = max([s.channel for s in all_strips()] + [channel]) + 1
    st = coll.new_movie(name=bid, filepath=j["path"], channel=free, frame_start=start)
    length = st.frame_duration
    in_f = max(0, min(length - 1, in_f))
    out_f = max(in_f + 1, min(length, in_f + dur))
    # trim first, then slide (moving an untrimmed strip left would overlap the previous beat)
    st.frame_offset_start = in_f
    st.frame_offset_end = length - out_f
    st.frame_start = start - in_f
    st.channel = channel
    st.name = bid
    st.mute = mute
    for k, v in props.items():
        st[k] = v
    st["blendit_beat"] = bid
    st["blendit_clip"] = j.get("clip") or ""
    st["blendit_kind"] = j.get("kind") or "real"
    try:
        st.color_tag = "COLOR_04" if j.get("kind") == "real" else "COLOR_09"
    except Exception:
        if color_tag:
            st.color_tag = color_tag
    swapped.append({"id": bid, "from": was, "to": j["path"], "start": st.frame_final_start, "end": st.frame_final_end, "inF": in_f})

done = set(job.get("done_markers", []))
for m in sc.timeline_markers:
    if m.name in done:
        m.name = ("done: " + m.name.split(":", 1)[-1].strip())[:63]

bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(job["blend"]), compress=False)
out = {
    "swapped": swapped,
    "strips": [{"name": s.name, "type": s.type, "channel": s.channel, "start": s.frame_final_start, "end": s.frame_final_end,
                "beat": s.get("blendit_beat"), "path": bpy.path.abspath(s.filepath) if hasattr(s, "filepath") else None} for s in all_strips()],
}
print("BLENDIT_SWAP " + json.dumps(out))
