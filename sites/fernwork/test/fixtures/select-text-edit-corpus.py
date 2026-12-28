#!/usr/bin/env python3
"""Picks the real-world PDFs for the text editing measurement (test/e2e/pdf-real-text-edit.spec.ts).

  python3 -I select-text-edit-corpus.py [--root ~/Workspace/bergwork-pdf-corpus] [--total 100]

Reads apps/bergwork-pdf/tests/corpus/manifest.json, groups the files by producer and takes them round robin, so that no
producer dominates. A file qualifies by what is on its first pages only, never by how the editor behaves on it:
horizontal, visible Latin text with a line of at least five words. Writes text-edit-corpus.json next to this script.
"""
import argparse
import concurrent.futures
import json
import os
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
MANIFEST = HERE.parents[3] / 'apps/bergwork-pdf/tests/corpus/manifest.json'
OUT = HERE / 'text-edit-corpus.json'
PAGES = 3
GROUPS = [
    ('XeTeX', r'xdvipdfmx|xetex'), ('LuaTeX', r'luatex|luahbtex'), ('pdfTeX', r'pdftex|pdfetex'),
    ('dvips', r'dvips'), ('Word', r'\bword\b'), ('Office', r'powerpoint|excel|publisher|print to pdf'),
    ('LibreOffice', r'libreoffice|openoffice|staroffice'), ('Chrome/Skia', r'skia|chrom'),
    ('InDesign/Adobe', r'indesign|adobe pdf library|illustrator'), ('Distiller', r'distiller|pdfwriter'),
    ('Ghostscript', r'ghostscript'), ('Quartz', r'quartz|mac os x'),
    ('Scan/OCR', r'scan|ocr|abbyy|paper capture|luradocument|tesseract|internet archive|capture'),
    ('CAD/Karte', r'autocad|\bcad\b|plot|microstation|terrago|esri|arcgis'),
    ('Bibliothek', r'itext|pdflib|fop|reportlab|tcpdf|fpdf|prince|wkhtml|qt|cairo|pdfbox|antenna|pdf-lib|pdfkit|corel'),
]
EXCLUDE = {'broken', 'encrypted', 'encrypted-user-password', 'xfa', 'rotated-pages', 'large-file'}


def group_of(item):
    producer = item.get('producer') or ''
    if {'scanned', 'ocr-layer'} & set(item['tags']):
        return 'Scan/OCR'
    if 'cad' in item['tags'] or 'map' in item['tags']:
        return 'CAD/Karte'
    for name, pattern in GROUPS:
        if re.search(pattern, producer, re.I):
            return name
    return 'andere' if producer else 'ohne Angabe'


def qualifies(root, item):
    """First page (1-based, of the first three) with a five-word line, or None."""
    try:
        html = subprocess.run(['pdftotext', '-bbox-layout', '-l', str(PAGES), str(root / item['id']), '-'],
                              capture_output=True, timeout=30, check=True).stdout.decode('utf8', 'replace')
    except (subprocess.SubprocessError, OSError):
        return None
    for number, page in enumerate(html.split('<page ')[1:], 1):
        for line in re.findall(r'<line .*?</line>', page, re.S):
            words = re.findall(r'<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<', line)
            latin = [w for w in words if re.fullmatch(r"[A-Za-zÀ-ÿ]{3,}[.,;:]?", w[4])]
            if len(latin) >= 5 and all(float(w[2]) - float(w[0]) > 0 for w in words) and \
                    max(float(w[1]) for w in words) - min(float(w[1]) for w in words) < 4:
                return number
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', default=os.path.expanduser('~/Workspace/bergwork-pdf-corpus'))
    parser.add_argument('--total', type=int, default=100)
    args = parser.parse_args()
    root = Path(args.root)
    files = [item for item in json.loads(MANIFEST.read_text())['files']
             if 'text' in item['tags'] and not EXCLUDE & set(item['tags']) and item['bytes'] < 6_000_000
             and not item.get('expect') and (root / item['id']).exists()]
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        pages = list(pool.map(lambda item: qualifies(root, item), files))
    groups = {}
    for item, page in zip(files, pages):
        if page:
            groups.setdefault(group_of(item), []).append((item, page))
    # By hash: arbitrary, but the same on every machine and not in favour of small files.
    for members in groups.values():
        members.sort(key=lambda pair: pair[0]['sha256'])
    print({name: len(members) for name, members in groups.items()})
    chosen = []
    round_number = 0
    while len(chosen) < args.total and any(len(members) > round_number for members in groups.values()):
        for name in sorted(groups):
            if len(groups[name]) > round_number and len(chosen) < args.total:
                item, page = groups[name][round_number]
                chosen.append({'id': item['id'], 'group': name, 'producer': item.get('producer') or '', 'page': page,
                               'bytes': item['bytes'], 'sha256': item['sha256']})
        round_number += 1
    # The small set (`small`, 15 files that are in order in both lines) is chosen by hand from a run and kept.
    small = {item['id'] for item in json.loads(OUT.read_text())['files'] if item.get('small')} if OUT.exists() else set()
    for item in chosen:
        if item['id'] in small:
            item['small'] = True
    chosen.sort(key=lambda item: (item['group'], item['id']))
    OUT.write_text(json.dumps({'files': chosen}, indent=1, ensure_ascii=False) + '\n')
    counts = {}
    for item in chosen:
        counts[item['group']] = counts.get(item['group'], 0) + 1
    print(len(chosen), counts, f"{sum(item['bytes'] for item in chosen) / 1e6:.0f} MB")


main()
