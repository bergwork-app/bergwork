#!/usr/bin/env python3
"""compare.py <baseDir> <candDir>: ranges per (pdf, mode), before -> after, as a markdown table.
Each directory holds <mode>/<pdf>/run-N from measure.mjs and the summary.json written by analyse.py."""
import json, statistics, sys, collections


def load(label):
    rows = json.load(open(f'{label}/summary.json'))
    groups = collections.defaultdict(list)
    for row in rows:
        mode, pdf = row['dir'].split('/')[:2]
        groups[(pdf, mode)].append(row)
    return groups


def med(values):
    values = [v for v in values if v is not None]
    return round(statistics.median(values)) if values else None


def rng(values):
    values = [v for v in values if v is not None]
    return f'{min(values)}–{max(values)}' if values else '–'


base, cand = load(sys.argv[1]), load(sys.argv[2])
print('| PDF | Modus | Vorschau beim Ziehen (vorher → nachher) | Druck → Glyphen-Vorschau ms | Loslassen → Ergebnis sichtbar ms | Loslassen → endgültiges Seitenbild ms | Worker-Transaktion ms |')
print('|---|---|---|---|---|---|---|')
for key in sorted(set(base) | set(cand)):
    b, c = base.get(key, []), cand.get(key, [])
    kinds = lambda rows: '/'.join(f"{k}×{v}" for k, v in collections.Counter(r['previewAtRelease'] for r in rows).items())
    cell = lambda field: f"{rng([r[field] for r in b])} → **{rng([r[field] for r in c])}**"
    print(f"| {key[0]} | {key[1]} | {kinds(b)} → {kinds(c)} | {cell('nativeReadyFromPressMs')} | {cell('visualDoneMs')} | {cell('exactDoneMs')} | {cell('applyWorkerMs')} |")
