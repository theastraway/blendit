# BlendIt re-edit: read an edit .blend's timeline markers and sequencer strips as JSON.
#
#   blender -b edit.blend --python blender/reedit/vse_read.py
#
# Prints one line:  BLENDIT_VSE {"fps": 24, "frame_start": 1, "markers": [...], "strips": [...]}
# A marker whose name starts with "note" is a re-edit note on the beat under it, for example
#   "note: tighter on her face"   or   "NOTE b03 swap the car for a truck"
# Strips are named by beat id (b01, b02, ...) in a BlendIt edit, so a note's frame finds its strip.
import json

import bpy


def strips_of(ed):
    # Blender 4.4+ renamed sequences_all -> strips_all; support both.
    for attr in ("strips_all", "sequences_all"):
        if hasattr(ed, attr):
            return list(getattr(ed, attr))
    return []


sc = bpy.context.scene
ed = sc.sequence_editor
out = {
    "fps": sc.render.fps / (sc.render.fps_base or 1.0),
    "frame_start": sc.frame_start,
    "frame_end": sc.frame_end,
    "markers": [{"name": m.name, "frame": m.frame} for m in sorted(sc.timeline_markers, key=lambda m: m.frame)],
    "strips": [],
}
if ed:
    for s in strips_of(ed):
        out["strips"].append({
            "name": s.name,
            "type": s.type,
            "channel": s.channel,
            "start": s.frame_final_start,
            "end": s.frame_final_end,
            "path": bpy.path.abspath(s.filepath) if hasattr(s, "filepath") else None,
            "beat": s.get("blendit_beat"),
        })
print("BLENDIT_VSE " + json.dumps(out))
