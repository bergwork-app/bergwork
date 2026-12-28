#!/usr/bin/env python3
"""Pixel analysis of screencast frames written by measure.mjs.

For every run: source box (before drag) and destination box (source + delta).
score(frame, region) = mean|frame - final| / mean|orig - final| over the region
(orig = last frame before pointerdown, final = last frame after settle).
0 means "looks like the final result", 1 means "looks like before the move".
"""
import glob, json, os, sys
import numpy as np
from PIL import Image

VISIBLE = 0.35  # glyphs visibly at the destination / original visibly gone
EXACT = 0.08    # final committed raster on screen


def load(path):
    return np.asarray(Image.open(path).convert('L'), dtype=np.int16)


def crop(img, box, pad=3):
    x0, y0 = int(max(0, box['x'] - pad)), int(max(0, box['y'] - pad))
    x1, y1 = int(min(img.shape[1], box['x'] + box['w'] + pad)), int(min(img.shape[0], box['y'] + box['h'] + pad))
    return img[y0:y1, x0:x1]


def first_stable(times, scores, start, DONE):
    """Earliest time >= start after which every score stays below DONE."""
    done = None
    for t, s in zip(times, scores):
        if t < start:
            continue
        if s <= DONE:
            if done is None:
                done = t
        else:
            done = None
    return done


def analyse_run(run_dir):
    timeline = json.load(open(os.path.join(run_dir, 'timeline.json')))
    files = sorted(glob.glob(os.path.join(run_dir, 'f*.jpg')))
    if len(files) < 3:
        return None
    times = [float(os.path.basename(f).split('-', 1)[1][:-4]) for f in files]
    events = timeline['events']
    down = next(e['at'] for e in events if e['type'] == 'pointerdown')
    up = [e['at'] for e in events if e['type'] == 'pointerup'][-1]
    box = timeline['target']['box']
    dest = dict(box, x=box['x'] + timeline['delta']['dx'], y=box['y'] + timeline['delta']['dy'])
    before = [i for i, t in enumerate(times) if t < down]
    orig = load(files[before[-1] if before else 0])
    final = load(files[-1])
    norm_src = max(1e-6, np.abs(crop(orig, box) - crop(final, box)).mean())
    norm_dst = max(1e-6, np.abs(crop(orig, dest) - crop(final, dest)).mean())
    src_scores, dst_scores = [], []
    for f in files:
        img = load(f)
        src_scores.append(float(np.abs(crop(img, box) - crop(final, box)).mean() / norm_src))
        dst_scores.append(float(np.abs(crop(img, dest) - crop(final, dest)).mean() / norm_dst))
    rel = [t - up for t in times]
    at_release = max([i for i, t in enumerate(times) if t <= up] or [0])
    dst_done = first_stable(rel, dst_scores, 0, VISIBLE)
    src_done = first_stable(rel, src_scores, 0, VISIBLE)
    dst_exact = first_stable(rel, dst_scores, 0, EXACT)
    src_exact = first_stable(rel, src_scores, 0, EXACT)
    # Destination ink while dragging: last frame before release vs. final destination.
    # Grey-only outline frames keep dst score near 1.
    drag_frames = [i for i, t in enumerate(times) if down + 350 <= t <= up]
    samples = timeline['samples']

    def first_sample(predicate, after):
        for s in samples:
            if s['at'] >= after and predicate(s):
                return s['at']
        return None
    native_ready = first_sample(lambda s: s['comp'] == 'native-dest', down)
    outline_seen = any(s['outline'] for s in samples if down <= s['at'] <= up)
    committed = first_sample(lambda s: s['rev'] > timeline['revisionBefore'], up)
    shown = first_sample(lambda s: s['rev'] > timeline['revisionBefore'] and s['shown'] >= s['rev'], up)
    apply = next((w for w in timeline['worker'] if w['type'] == 'applyTransaction' and w['at'] >= up - 5), None)
    # Frames where the destination was not yet showing ink after release (gap) or
    # source still showing original.
    return {
        'pdf': timeline['pdf'], 'mode': timeline['mode'], 'run': timeline['run'],
        'text': timeline['target']['text'], 'frames': len(files),
        'nativeReadyFromPressMs': None if native_ready is None else round(native_ready - down),
        'previewAtRelease': ('native' if any(s['comp'] == 'native-dest' for s in samples if s['at'] <= up and s['at'] >= down) and
                             next((s['comp'] for s in reversed(samples) if s['at'] <= up), '') == 'native-dest'
                             else ('outline' if outline_seen else 'none')),
        'dstScoreAtRelease': round(dst_scores[at_release], 2),
        'srcScoreAtRelease': round(src_scores[at_release], 2),
        'dstDoneMs': None if dst_done is None else round(dst_done),
        'srcDoneMs': None if src_done is None else round(src_done),
        'applySendMs': None if not apply else round(apply['at'] - up),
        'applyWorkerMs': None if not apply or not apply.get('replyAt') else round(apply['replyAt'] - apply['at']),
        'commitMs': None if committed is None else round(committed - up),
        'shownMs': None if shown is None else round(shown - up),
        'visualDoneMs': None if dst_done is None or src_done is None else round(max(dst_done, src_done)),
        'exactDoneMs': None if dst_exact is None or src_exact is None else round(max(dst_exact, src_exact)),
        'settled': timeline['settled'],
    }


def main():
    rows = []
    for run_dir in sorted(glob.glob(os.path.join(sys.argv[1], '**', 'run-*'), recursive=True)):
        row = analyse_run(run_dir)
        if row:
            row['dir'] = os.path.relpath(run_dir, sys.argv[1])
            rows.append(row)
    print(json.dumps(rows, indent=1) if '--json' in sys.argv else '')
    keys = ['dir', 'text', 'nativeReadyFromPressMs', 'previewAtRelease', 'dstScoreAtRelease', 'srcScoreAtRelease',
            'applySendMs', 'applyWorkerMs', 'commitMs', 'shownMs', 'dstDoneMs', 'srcDoneMs', 'visualDoneMs', 'exactDoneMs']
    print('\t'.join(keys))
    for row in rows:
        print('\t'.join(str(row.get(k)) for k in keys))
    json.dump(rows, open(os.path.join(sys.argv[1], 'summary.json'), 'w'), indent=1)


main()
