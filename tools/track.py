#!/usr/bin/env python3
"""BlendIt match-move: track a planar region of a real clip and pin an overlay (text or image) to it.

    python tools/track.py --clip real_b03.mp4 --out tracked.mp4 --text "MIND" --region 0.35,0.55,0.3,0.15

How it works (the same idea as Blender's KLT tracker + plane track + Plane Track Deform node):
  1. Find corner features inside the region (expanded a little) on the first frame.
  2. Track them frame to frame with pyramidal Lucas-Kanade, forward and backward; a point is kept only
     if tracking it back lands within 1 px of where it started (drops occlusions and smears).
  3. Fit the homography from each point's first-frame position to where it is now (RANSAC, then a least
     squares refit on the inliers), so the region's four corners follow the surface with no chained drift.
     When too few points survive, re-detect inside the current quad (mapped back to frame 0) and go on.
  4. Warp the overlay onto that quad every frame and alpha-blend it.

Proof it sticks: 1 in 5 features are held out of the fit. Every frame, where the chained homography
predicts them vs where they really are is the drift, in pixels. The JSON reports it per frame and summed.

Prints:  BLENDIT_TRACK {"frames": N, "drift_px": {"median": .., "p95": ..}, ...}
Needs: opencv-python-headless and numpy (blendit track installs them into ~/.cache/blendit/track-venv).
"""
import argparse
import json
import subprocess
import sys

import cv2
import numpy as np


def parse_region(s, w, h):
    x, y, rw, rh = [float(v) for v in s.split(",")]
    return np.float32([[x * w, y * h], [(x + rw) * w, y * h], [(x + rw) * w, (y + rh) * h], [x * w, (y + rh) * h]])


def quad_mask(shape, quad, grow=1.0):
    c = quad.mean(axis=0)
    q = (quad - c) * grow + c
    m = np.zeros(shape[:2], np.uint8)
    cv2.fillConvexPoly(m, q.astype(np.int32), 255)
    return m


def detect(gray, quad, n=240, grow=1.6):
    pts = cv2.goodFeaturesToTrack(gray, maxCorners=n, qualityLevel=0.01, minDistance=7, blockSize=7, mask=quad_mask(gray.shape, quad, grow))
    return np.zeros((0, 1, 2), np.float32) if pts is None else pts.astype(np.float32)


def overlay_image(args, qw, qh):
    """RGBA overlay at the quad's pixel size: an image file, or text on a translucent plate."""
    if args.image:
        img = cv2.imread(args.image, cv2.IMREAD_UNCHANGED)
        if img is None:
            sys.exit(f"Cannot read {args.image}")
        if img.shape[2] == 3:
            img = np.dstack([img, np.full(img.shape[:2], 255, np.uint8)])
        return img
    W, H = max(64, int(qw * 2)), max(32, int(qh * 2))
    img = np.zeros((H, W, 4), np.uint8)
    plate = tuple(int(args.plate[i:i + 2], 16) for i in (4, 2, 0))  # hex rrggbb -> bgr
    cv2.rectangle(img, (0, 0), (W - 1, H - 1), (*plate, int(255 * args.plate_alpha)), -1)
    cv2.rectangle(img, (2, 2), (W - 3, H - 3), (255, 255, 255, 255), max(2, H // 24))
    text = args.text or "BLENDIT"
    scale = 1.0
    (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_DUPLEX, scale, 2)
    scale = min((W * 0.86) / tw, (H * 0.62) / th)
    thick = max(2, int(scale * 2))
    (tw, th), base = cv2.getTextSize(text, cv2.FONT_HERSHEY_DUPLEX, scale, thick)
    cv2.putText(img, text, ((W - tw) // 2, (H + th) // 2), cv2.FONT_HERSHEY_DUPLEX, scale, (255, 255, 255, 255), thick, cv2.LINE_AA)
    return img


def composite(frame, ov, quad):
    h, w = ov.shape[:2]
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    M = cv2.getPerspectiveTransform(src, quad.astype(np.float32))
    warped = cv2.warpPerspective(ov, M, (frame.shape[1], frame.shape[0]), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    a = warped[:, :, 3:4].astype(np.float32) / 255.0
    return (frame.astype(np.float32) * (1 - a) + warped[:, :, :3].astype(np.float32) * a).astype(np.uint8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clip", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--json")
    ap.add_argument("--text")
    ap.add_argument("--image")
    ap.add_argument("--region", default="0.35,0.4,0.3,0.2", help="x,y,w,h of the surface on the first frame, 0-1")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=0.0)
    ap.add_argument("--plate", default="1a1a2e")
    ap.add_argument("--plate-alpha", type=float, default=0.72)
    ap.add_argument("--ffmpeg", default="ffmpeg")
    ap.add_argument("--min-points", type=int, default=30)
    ap.add_argument("--grow", type=float, default=1.25, help="look for features this much beyond the region")
    ap.add_argument("--ransac", type=float, default=2.0, help="RANSAC inlier threshold, px")
    a = ap.parse_args()

    cap = cv2.VideoCapture(a.clip)
    if not cap.isOpened():
        sys.exit(f"Cannot open {a.clip}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 24.0
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    f_start = int(round(a.start * fps))
    f_end = int(round(a.end * fps)) if a.end > 0 else int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.set(cv2.CAP_PROP_POS_FRAMES, f_start)
    ok, frame = cap.read()
    if not ok:
        sys.exit("No frames")

    quad0 = parse_region(a.region, w, h)
    ov = overlay_image(a, np.linalg.norm(quad0[1] - quad0[0]), np.linalg.norm(quad0[3] - quad0[0]))
    enc = subprocess.Popen([a.ffmpeg, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", f"{fps}", "-i", "-",
                            "-ss", f"{f_start / fps:.4f}", "-t", f"{(f_end - f_start) / fps:.4f}", "-i", a.clip, "-map", "0:v", "-map", "1:a?",
                            "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart", a.out], stdin=subprocess.PIPE)

    lk = dict(winSize=(21, 21), maxLevel=4, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
    prev = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    pts = detect(prev, quad0, grow=a.grow)
    rng = np.random.default_rng(7)
    held = rng.random(len(pts)) < 0.2  # held out of the fit, used only to measure drift
    origin = pts.copy()                # where each point was when the chain last saw it, mapped back to frame 0 by Hinv
    H = np.eye(3)
    quad = quad0.copy()
    out_frames, tracks = [], {}
    next_id = len(pts)
    ids = np.arange(len(pts))
    reseeds = 0

    def emit(fr, f, drift, inl, err):
        enc.stdin.write(composite(fr, ov, quad).tobytes())
        diag = float(np.linalg.norm(quad[2] - quad[0])) or 1.0
        out_frames.append({"f": f, "quad": quad.round(2).tolist(), "inliers": inl, "fit_err_px": err, "drift_px": drift, "drift_pct": None if drift is None else 100.0 * drift / diag, "points": int(len(pts))})

    emit(frame, f_start, None, int((~held).sum()), 0.0)
    for i, p in enumerate(pts[:, 0]):
        tracks.setdefault(int(ids[i]), {})[f_start] = [float(p[0]), float(p[1])]

    f = f_start
    while f + 1 < f_end:
        ok, frame = cap.read()
        if not ok:
            break
        f += 1
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        drift, inl, err = None, 0, None
        if len(pts):
            nxt, st, _ = cv2.calcOpticalFlowPyrLK(prev, gray, pts, None, **lk)
            back, st2, _ = cv2.calcOpticalFlowPyrLK(gray, prev, nxt, None, **lk)
            fb = np.linalg.norm((back - pts).reshape(-1, 2), axis=1)
            good = (st.ravel() == 1) & (st2.ravel() == 1) & (fb < 1.0)
            fit = good & ~held
            if fit.sum() >= 8:
                # Fit frame 0 -> this frame directly from each point's frame-0 position (no chained
                # frame-to-frame error), seeded by the chained guess and refined on its inliers.
                Hd, mask = cv2.findHomography(origin[fit], nxt[fit], cv2.RANSAC, a.ransac)
                if Hd is not None:
                    inliers = mask.ravel().astype(bool)
                    if inliers.sum() >= 8:
                        Hr, _ = cv2.findHomography(origin[fit][inliers], nxt[fit][inliers], 0)
                        Hd = Hr if Hr is not None else Hd
                    proj = cv2.perspectiveTransform(origin[fit][inliers], Hd)
                    err = float(np.sqrt(np.mean(np.sum((proj - nxt[fit][inliers]) ** 2, axis=2)))) if inliers.any() else None
                    inl = int(inliers.sum())
                    H = Hd
                    quad = cv2.perspectiveTransform(quad0.reshape(-1, 1, 2), H).reshape(-1, 2)
            # drift: held-out points, predicted from their frame-0 position through the whole chain
            hv = good & held
            if hv.any():
                pred = cv2.perspectiveTransform(origin[hv], H)
                d = np.linalg.norm((pred - nxt[hv]).reshape(-1, 2), axis=1)
                drift = float(np.median(d))
            pts, origin, held, ids = nxt[good], origin[good], held[good], ids[good]
            for k, p in enumerate(pts[:, 0]):
                tracks.setdefault(int(ids[k]), {})[f] = [float(p[0]), float(p[1])]
        if len(pts) < a.min_points:
            new = detect(gray, quad, grow=min(a.grow, 1.2))
            if len(new):
                Hinv = np.linalg.inv(H)
                pts = np.concatenate([pts, new])
                origin = np.concatenate([origin, cv2.perspectiveTransform(new, Hinv)])
                held = np.concatenate([held, rng.random(len(new)) < 0.2])
                ids = np.concatenate([ids, np.arange(next_id, next_id + len(new))])
                next_id += len(new)
                reseeds += 1
        emit(frame, f, drift, inl, err)
        prev = gray

    enc.stdin.close()
    enc.wait()
    cap.release()
    d = np.array([x["drift_px"] for x in out_frames if x["drift_px"] is not None])
    dp = np.array([x["drift_pct"] for x in out_frames if x["drift_pct"] is not None])
    e = np.array([x["fit_err_px"] for x in out_frames if x["fit_err_px"] is not None])
    q = np.array([x["quad"] for x in out_frames])
    centre = q.mean(axis=1)
    travel = float(np.sum(np.linalg.norm(np.diff(centre, axis=0), axis=1))) if len(centre) > 1 else 0.0
    long_tracks = sorted(tracks.items(), key=lambda kv: -len(kv[1]))[:48]
    summary = {
        "clip": a.clip, "out": a.out, "fps": fps, "width": w, "height": h, "frames": len(out_frames), "start_frame": f_start,
        "drift_px": {"median": float(np.median(d)) if len(d) else None, "p95": float(np.percentile(d, 95)) if len(d) else None, "max": float(d.max()) if len(d) else None, "frames_measured": int(len(d))},
        "drift_pct_of_overlay": {"median": float(np.median(dp)) if len(dp) else None, "p95": float(np.percentile(dp, 95)) if len(dp) else None},
        "fit_err_px": {"median": float(np.median(e)) if len(e) else None},
        "overlay_travel_px": round(travel, 1), "reseeds": reseeds,
        "min_inliers": int(min(x["inliers"] for x in out_frames[1:])) if len(out_frames) > 1 else None,
    }
    if a.json:
        json.dump({**summary, "per_frame": out_frames, "tracks": [{"id": k, "frames": {str(fk): v for fk, v in fr.items()}} for k, fr in long_tracks]}, open(a.json, "w"))
    print("BLENDIT_TRACK " + json.dumps(summary))
    if enc.returncode:
        sys.exit("ffmpeg failed")


if __name__ == "__main__":
    main()
