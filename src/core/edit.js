// Edit stage: cut the beats' clips (real v2v clip when there is one, else the blockout) on a Blender VSE
// timeline, and round-trip trims between BlendIt and Blender through project.json.
//
// A beat's edit fields live on the beat itself:
//   beats[].clip     path (relative to the project folder) of the clip the trim applies to
//   beats[].in/out   seconds inside that clip (in < out <= clip length)
//   beats[].clipDur  the clip's length in seconds (so the editor can draw the trim without probing)
// The project's edit settings live in p.edit = { music, bpm, offset }.
// Pure JS; shared by the editor, the CLI, the helper and the tests.

const r3 = (x) => Math.round(x * 1000) / 1000;

export const EDIT_BLEND = 'edit.blend';
export const EDIT_DIR = 'edit';
/** Add-ons from the MIND Builder Pack that edit.blend switches on (blender/addons/pack.json, stage "edit"). */
export const EDIT_ADDONS = ['power_sequencer', 'VSE_SRT_Subtitle_Importer_4_2_extension', 'audio_trigger_lite', 'BL_FastStart'];

export const blockoutClip = (b) => `beats/${b.id}.mp4`;
/** Where `render --real` (server/real.mjs) writes a beat's v2v clip, trimmed to the beat. */
export const realClip = (b) => `real/real_${b.id}.mp4`;
const REAL_CLIPS = (b) => [realClip(b), `real/${b.id}.mp4`];
export const isBlockoutClip = (clip) => /^beats\/[^/]+\.mp4$/.test(String(clip || ''));

/**
 * The clip a beat cuts from. Order: an explicit real clip (beats[].clip that is not a blockout clip),
 * then real/real_<id>.mp4 (where `render --real` writes; real/<id>.mp4 also works), then the blockout
 * clip beats/<id>.mp4, else none.
 * `exists(relPath)` says whether a file is there.
 */
export function beatSource(b, exists = () => false) {
  if (b.clip && !isBlockoutClip(b.clip) && exists(b.clip)) return { kind: 'real', clip: b.clip };
  for (const c of REAL_CLIPS(b)) if (exists(c)) return { kind: 'real', clip: c };
  if (exists(blockoutClip(b))) return { kind: 'blockout', clip: blockoutClip(b) };
  return { kind: 'none', clip: null };
}

/** in/out for a clip of `len` seconds, clamped and snapped to whole frames. Defaults to the whole clip. */
export function trimOf(b, len, fps = 24) {
  const lenF = Math.max(1, Math.round(len * fps));
  let inF = Math.round((Number.isFinite(b.in) ? b.in : 0) * fps);
  let outF = Math.round((Number.isFinite(b.out) ? b.out : len) * fps);
  inF = Math.max(0, Math.min(lenF - 1, inF));
  outF = Math.max(inF + 1, Math.min(lenF, outF));
  return { inF, outF, lenF, in: r3(inF / fps), out: r3(outF / fps) };
}

/**
 * The cut list: one entry per beat, laid end to end from frame 1 (Blender's first frame).
 * durations: { relClipPath: seconds } from ffprobe; a blockout clip defaults to the beat's own length.
 */
export function editPlan(p, { exists = () => false, durations = {} } = {}) {
  const fps = p.fps || 24;
  let pos = 1;
  const strips = (p.beats || []).map((b) => {
    const src = beatSource(b, exists);
    const beatLen = Math.max(1 / fps, b.end - b.start);
    const len = src.clip ? (durations[src.clip] || (b.clip === src.clip && b.clipDur) || beatLen) : beatLen;
    const t = src.clip ? trimOf(b, len, fps) : { inF: 0, outF: Math.max(1, Math.round(beatLen * fps)), lenF: Math.max(1, Math.round(beatLen * fps)) };
    const durF = t.outF - t.inF;
    const s = { id: b.id, kind: src.kind, clip: src.clip, intent: b.intent || 'explain', text: b.text || '', inF: t.inF, outF: t.outF, lenF: t.lenF, durF, startF: pos, endF: pos + durF };
    pos += durF;
    return s;
  });
  return { fps, strips, frames: pos - 1, seconds: r3((pos - 1) / fps) };
}

/** Write each beat's resolved clip, in/out and clip length back onto the beats (what the editor and Blender read). */
export function stampPlan(p, plan) {
  const fps = plan.fps;
  for (const s of plan.strips) {
    const b = p.beats.find((x) => x.id === s.id); if (!b || !s.clip) continue;
    b.clip = s.clip; b.in = r3(s.inF / fps); b.out = r3(s.outF / fps); b.clipDur = r3(s.lenF / fps);
  }
  return p;
}

const srtTime = (sec) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};

/** Beat captions as SRT on the edit timeline (frame 1 = 0 s). A beat without words gets its id and job. */
export function planSrt(plan) {
  return plan.strips.map((s, i) => {
    const text = (s.text || `${s.id.toUpperCase()} ${s.intent}`).replace(/\s+/g, ' ').trim();
    return `${i + 1}\n${srtTime((s.startF - 1) / plan.fps)} --> ${srtTime((s.endF - 1) / plan.fps)}\n${text}\n`;
  }).join('\n');
}

/** Frames (from 1) of a BPM grid over `frames` frames. division 1 = every beat, 2 = every other beat. */
export function bpmFrames(bpm, frames, fps = 24, { offset = 0, division = 1 } = {}) {
  if (!(bpm > 0) || !(frames > 0)) return [];
  const step = (60 / bpm) * division * fps;
  const out = [];
  for (let f = 1 + offset * fps; f <= frames + 1e-6; f += step) if (f >= 1) out.push(Math.round(f));
  return [...new Set(out)];
}

/**
 * Tempo of a mono signal (Float32Array, `rate` Hz) by autocorrelating its onset envelope, folded into
 * [lo, hi] BPM. Returns { bpm, confidence } or null for silence.
 */
export function estimateBpm(samples, rate, { lo = 70, hi = 180 } = {}) {
  const hop = Math.max(1, Math.round(rate / 100)); // 100 envelope frames a second
  const n = Math.floor(samples.length / hop);
  if (n < 400) return null;
  const env = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let e = 0; for (let k = i * hop, z = k + hop; k < z; k++) e += samples[k] * samples[k];
    e = Math.sqrt(e / hop);
    env[i] = Math.max(0, e - prev); prev = e;
  }
  let mean = 0; for (const v of env) mean += v; mean /= n;
  if (mean <= 1e-6) return null;
  for (let i = 0; i < n; i++) env[i] -= mean;
  const lagMin = Math.floor((60 / hi) * 100), lagMax = Math.ceil((60 / lo) * 100);
  const ac = (lag) => { let s = 0; for (let i = lag; i < n; i++) s += env[i] * env[i - lag]; return s / (n - lag); };
  let best = 0, bestLag = 0, sum = 0, cnt = 0;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    // Reward lags whose double also lines up (the beat, not an off-beat).
    const v = ac(lag) + 0.5 * (2 * lag < n ? ac(2 * lag) : 0);
    sum += Math.abs(v); cnt++;
    if (v > best) { best = v; bestLag = lag; }
  }
  if (!bestLag || best <= 0) return null;
  // Parabolic refinement around the peak.
  const a = ac(bestLag - 1), b = ac(bestLag), c = ac(bestLag + 1);
  const shift = (a - 2 * b + c) ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
  const bpm = 6000 / (bestLag + Math.max(-0.5, Math.min(0.5, shift)));
  return { bpm: Math.round(bpm * 10) / 10, confidence: Math.round((best / (sum / cnt || 1)) * 100) / 100 };
}

/**
 * Apply trims read back from Blender (or from the editor) to the beats.
 * strips: [{ beat, clip, inF, outF, lenF }] in frames. Returns the changes [{ id, from, to }].
 */
export function applyTrims(p, strips, fps = p.fps || 24) {
  const changes = [];
  for (const s of strips) {
    const b = (p.beats || []).find((x) => x.id === s.beat); if (!b) continue;
    const lenF = Math.max(1, s.lenF || Math.round((b.clipDur || b.end - b.start) * fps));
    const inF = Math.max(0, Math.min(lenF - 1, Math.round(s.inF)));
    const outF = Math.max(inF + 1, Math.min(lenF, Math.round(s.outF)));
    const to = { clip: s.clip || b.clip, in: r3(inF / fps), out: r3(outF / fps), clipDur: r3(lenF / fps) };
    const from = { clip: b.clip, in: b.in, out: b.out, clipDur: b.clipDur };
    if (from.clip !== to.clip || from.in !== to.in || from.out !== to.out || from.clipDur !== to.clipDur) changes.push({ id: b.id, from, to });
    Object.assign(b, to);
  }
  return changes;
}

/** Set one beat's trim from the editor, in seconds inside its clip. Returns the beat or null. */
export function setBeatTrim(p, id, { in: tin, out: tout, clip, clipDur } = {}, fps = p.fps || 24) {
  const b = (p.beats || []).find((x) => x.id === id); if (!b) return null;
  const len = clipDur || b.clipDur || (b.end - b.start);
  const t = trimOf({ in: tin ?? b.in, out: tout ?? b.out }, len, fps);
  b.clip = clip || b.clip || blockoutClip(b); b.in = t.in; b.out = t.out; b.clipDur = r3(t.lenF / fps);
  return b;
}

/** Edit-lane view of a beat for the editor: the trimmed part as fractions of the beat's lane box. */
export function laneTrim(b, fps = 24) {
  const len = b.clipDur || (b.end - b.start);
  const t = trimOf(b, len, fps);
  return { a: t.inF / t.lenF, z: t.outF / t.lenF, in: t.in, out: t.out, len: r3(t.lenF / fps), trimmed: t.inF > 0 || t.outF < t.lenF };
}

// --------------------------------------------------------------------------------- Blender scripts

const py = (obj) => `json.loads(r'''${JSON.stringify(obj).replace(/'''/g, "' ' '")}''')`;

/**
 * Python that builds edit.blend: one movie strip per beat (channel 2, named by beat id), beat captions from
 * edit.srt through the SRT importer add-on (native text strips if it is missing), a music strip
 * (channel 1), BPM markers through audio_trigger_lite (plain markers if it is missing), a marker per beat,
 * and H.264 + Fast Start output settings. Prints one "BLENDIT_EDIT {json}" line with the real layout.
 * data: { fps, resolution, strips: [{ id, kind, path, clip, inF, outF, intent, text, color }], srt, music, bpm, bpmOffset, out, render }
 */
export function editScript(data) {
  return `# BlendIt -> Blender VSE edit (generated). Apache-2.0.
# Run:  blender -b --python edit_build.py
import bpy, json, sys, os, addon_utils

D = ${py(data)}
ADDONS = ${JSON.stringify(EDIT_ADDONS)}

def enable(name):
    for mod in ('bl_ext.blender_org.' + name, 'bl_ext.user_default.' + name, name):
        try:
            if addon_utils.check(mod)[1]:
                return mod
            m = addon_utils.enable(mod, default_set=True)
            if m: return mod
        except Exception:
            pass
    return None

def sequencer_context(sc):
    # The SRT importer calls sequencer operators, which need a Sequencer editor even in background mode.
    # Blender 5 shows the workspace's sequencer_scene in the VSE, so point that at our scene too.
    wm = bpy.context.window_manager
    if not wm.windows: return None
    win = wm.windows[0]
    if hasattr(win.workspace, 'sequencer_scene'): win.workspace.sequencer_scene = sc
    area = win.screen.areas[0]; area.type = 'SEQUENCE_EDITOR'
    region = [r for r in area.regions if r.type == 'WINDOW'][0]
    return dict(window=win, area=area, region=region, space_data=area.spaces.active, scene=sc)

def hex_rgb(h):
    h = h.lstrip('#'); return (int(h[0:2], 16) / 255, int(h[2:4], 16) / 255, int(h[4:6], 16) / 255)

def main():
    bpy.ops.wm.read_homefile(use_empty=True)
    on = {a: enable(a) for a in ADDONS}
    sc = bpy.context.scene
    sc.name = 'BlendIt Edit'
    sc.render.fps = D['fps']; sc.render.fps_base = 1
    sc.render.resolution_x, sc.render.resolution_y = D['resolution']; sc.render.resolution_percentage = 100
    se = sc.sequence_editor_create()
    pos = 1; layout = []
    for s in D['strips']:
        if s['kind'] == 'none' or not s.get('path') or not os.path.exists(s['path']):
            st = se.strips.new_effect(name=s['id'], type='COLOR', channel=2, frame_start=pos, length=s['outF'] - s['inF'])
            st.color = hex_rgb(s.get('color') or '#333333')
            lenF = s['outF'] - s['inF']; inF, outF = 0, lenF
        else:
            st = se.strips.new_movie(name=s['id'], filepath=s['path'], channel=2, frame_start=pos)
            lenF = st.frame_duration
            inF = max(0, min(lenF - 1, s['inF'])); outF = max(inF + 1, min(lenF, s['outF']))
            # Trim first, then slide: moving an untrimmed strip left would overlap the previous beat and
            # Blender would bump it to another channel.
            st.frame_offset_start = inF
            st.frame_offset_end = lenF - outF
            st.frame_start = pos - inF
        st['blendit_beat'] = s['id']; st['blendit_clip'] = s.get('clip') or ''; st['blendit_kind'] = s['kind']
        try: st.color_tag = 'COLOR_04' if s['kind'] == 'real' else 'COLOR_09'
        except Exception: pass
        layout.append({'beat': s['id'], 'kind': s['kind'], 'clip': s.get('clip'), 'inF': inF, 'outF': outF, 'lenF': lenF, 'startF': st.frame_final_start, 'endF': st.frame_final_end})
        mk = sc.timeline_markers.new(('%s %s' % (s['id'].upper(), s['intent']))[:63], frame=st.frame_final_start)
        pos = st.frame_final_end
    total = pos - 1
    sc.frame_start = 1; sc.frame_end = max(1, total)
    # captions: write the SRT from the real layout, import it with the SRT add-on
    def tc(f):
        ms = max(0, int(round((f - 1) * 1000.0 / D['fps'])))
        return '%02d:%02d:%02d,%03d' % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)
    texts = {s['id']: (s.get('text') or ('%s %s' % (s['id'].upper(), s['intent']))) for s in D['strips']}
    srt = '\\n'.join('%d\\n%s --> %s\\n%s\\n' % (i + 1, tc(l['startF']), tc(l['endF']), ' '.join(texts[l['beat']].split())) for i, l in enumerate(layout))
    with open(D['srt'], 'w', encoding='utf-8') as fh: fh.write(srt)
    captions = 'native'; caption_note = ''
    before = set(st.name for st in se.strips_all)
    if on.get('VSE_SRT_Subtitle_Importer_4_2_extension'):
        try:
            ctx = sequencer_context(sc)
            if ctx is None: raise RuntimeError('no window to run the importer in')
            with bpy.context.temp_override(**ctx):
                r = bpy.ops.sequencer.import_srt('EXEC_DEFAULT', filepath=D['srt'], use_frame_current=False, start_frame=1, subtitle_channel=4, use_scene_fps=True)
            if 'FINISHED' in r: captions = 'srt_importer'
        except Exception as e:
            caption_note = ' '.join(str(e).split())[:200]
            print('BlendIt: SRT importer failed, using text strips from the same SRT:', caption_note)
    new = [st for st in se.strips_all if st.name not in before and st.type == 'TEXT']
    if captions != 'srt_importer' or len(new) != len(layout):
        for st in new: se.strips.remove(st)
        new = []
        for l in layout:
            st = se.strips.new_effect(name=l['beat'] + ' caption', type='TEXT', channel=4, frame_start=l['startF'], length=l['endF'] - l['startF'])
            st.text = ' '.join(texts[l['beat']].split())
            new.append(st)
        if captions == 'srt_importer': caption_note = 'importer made %d strips for %d beats' % (len(new), len(layout))
        captions = 'native'
    new.sort(key=lambda st: st.frame_final_start)
    for st, l in zip(new, layout):
        st.name = l['beat'] + ' caption'; st['blendit_caption'] = l['beat']
        try:
            st.font_size = max(24, int(D['resolution'][1] * 0.05)); st.location = (0.5, 0.08)
            st.use_shadow = True
        except Exception: pass
    # music + BPM grid
    music = None
    if D.get('music') and os.path.exists(D['music']):
        music = se.strips.new_sound(name='music', filepath=D['music'], channel=1, frame_start=1)
        if music.frame_final_end > total + 1: music.frame_offset_end = music.frame_final_end - (total + 1)
        music['blendit_music'] = True
    bpm_mode = 'none'; bpm_count = 0
    if D.get('bpm'):
        if on.get('audio_trigger_lite') and hasattr(sc, 'audio_trigger'):
            try:
                bpy.ops.audio_trigger.add_input('EXEC_DEFAULT')
                st_ = sc.audio_trigger
                inp = st_.inputs[st_.active_input_index]
                try: inp.input_type = 'BPM'
                except Exception: pass
                try: inp.bpm_metronome = False
                except Exception: pass
                inp.bpm = float(D['bpm'])
                try: inp.offset_frames = float(D.get('bpmOffset', 0)) * D['fps']
                except Exception: pass
                bpy.ops.audio_trigger.create_markers('EXEC_DEFAULT')
                bpm_count = len([m for m in sc.timeline_markers if m.name.startswith('AT:')])
                if bpm_count: bpm_mode = 'audio_trigger_lite'
            except Exception as e:
                print('BlendIt: audio_trigger_lite failed, using plain markers:', e)
        if not bpm_count:
            step = 60.0 / float(D['bpm']) * D['fps']; f = 1 + float(D.get('bpmOffset', 0)) * D['fps']; i = 0
            while f <= total + 1e-6:
                if f >= 1: sc.timeline_markers.new('AT:BPM:%d' % i, frame=int(round(f))); i += 1
                f += step
            bpm_count = i; bpm_mode = 'markers'
        sc['blendit_bpm'] = float(D['bpm'])
    # output: H.264 MP4, AAC, Fast Start copy
    r = sc.render
    try: r.image_settings.media_type = 'VIDEO'
    except Exception: pass
    r.image_settings.file_format = 'FFMPEG'
    r.ffmpeg.format = 'MPEG4'; r.ffmpeg.codec = 'H264'
    try: r.ffmpeg.constant_rate_factor = 'HIGH'; r.ffmpeg.ffmpeg_preset = 'GOOD'
    except Exception: pass
    try: r.ffmpeg.audio_codec = 'AAC'; r.ffmpeg.audio_bitrate = 192
    except Exception: pass
    r.use_sequencer = True
    r.filepath = D['render']
    faststart = False
    if hasattr(sc, 'fast_start_settings_prop'):
        sc.fast_start_settings_prop.use_faststart_prop = True; faststart = True
    sc['blendit_edit'] = 1
    bpy.ops.wm.save_as_mainfile(filepath=D['out'], relative_remap=True)
    print('BLENDIT_EDIT ' + json.dumps({'out': D['out'], 'frames': total, 'strips': layout, 'captions': captions, 'captionNote': caption_note, 'captionCount': len(new), 'music': bool(music), 'bpm': D.get('bpm'), 'bpmMode': bpm_mode, 'bpmMarkers': bpm_count, 'faststart': faststart, 'addons': on}))

main()
`;
}

/** Python that reads the beat strips' trims out of an edit.blend. Prints "BLENDIT_PULL {json}". Run: blender -b edit.blend --python edit_pull.py */
export function pullScript() {
  return `# BlendIt <- Blender VSE trims (generated). Apache-2.0.
import bpy, json
sc = bpy.context.scene
out = []
if sc.sequence_editor:
    for st in sc.sequence_editor.strips_all:
        b = st.get('blendit_beat')
        if not b: continue
        lenF = st.frame_duration
        inF = st.frame_offset_start if st.type != 'COLOR' else 0
        out.append({'beat': b, 'clip': st.get('blendit_clip') or None, 'kind': st.get('blendit_kind'), 'inF': int(round(inF)), 'outF': int(round(inF + st.frame_final_duration)), 'lenF': int(lenF if st.type != 'COLOR' else st.frame_final_duration), 'startF': st.frame_final_start, 'channel': st.channel, 'mute': st.mute})
out.sort(key=lambda s: s['startF'])
print('BLENDIT_PULL ' + json.dumps({'fps': sc.render.fps / sc.render.fps_base, 'strips': out}))
`;
}
