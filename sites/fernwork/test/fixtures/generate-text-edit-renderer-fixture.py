#!/usr/bin/env python3
"""Builds test/fixtures/pdf-text-edit-renderer.pdf.base64 (PDF-F1, inline editor drawn by PDFium).

The case of a Word export: one line in an embedded TrueType *subset* named like Word's Times New Roman, written with
TJ kerning, that contains only the glyphs of its own text (no digits). Typing letters of the line reuses the subset
(positioned pieces at the native origins); typing a digit makes the commit refuse the subset and retry with the
bundled metric twin (Liberation Serif) as shaped text. The inline editor's PDFium preview must draw exactly what each
of these commits writes. Needs fontTools (pip install fonttools).

The glyph outlines come from Liberation Serif (SIL OFL 1.1, see
tools/vendor/pdf-tools/fallback-fonts/latin/LICENSE-LIBERATION.txt). The subset is a Modified Version and does not
carry the Reserved Font Name.
"""
import base64
import io
import pathlib
import zlib

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSerif-Regular.ttf'
TARGET = ROOT / 'test/fixtures/pdf-text-edit-renderer.pdf.base64'
LINE = 'Gerechtigkeit und Frieden in der Welt'
FONT_NAME = 'FWWORD+TimesNewRomanPSMT'

options = subset.Options()
options.notdef_outline = True
options.name_IDs = []
options.layout_features = []
options.hinting = False
font = TTFont(SOURCE)
subsetter = subset.Subsetter(options)
subsetter.populate(text=LINE)
subsetter.subset(font)
for record in list(font['name'].names):
    font['name'].removeNames(nameID=record.nameID)
for name_id, value in ((1, 'FixtureSerif'), (2, 'Regular'), (4, 'FixtureSerif'), (6, 'FixtureSerif')):
    font['name'].setName(value, name_id, 3, 1, 0x409)
buffer = io.BytesIO()
font.save(buffer)
program = buffer.getvalue()

upem = font['head'].unitsPerEm
cmap = font.getBestCmap()
hmtx = font['hmtx']
scale = 1000 / upem
widths = []
for code in range(32, 256):
    try:
        char = bytes([code]).decode('cp1252')
    except UnicodeDecodeError:
        widths.append(0)
        continue
    glyph = cmap.get(ord(char))
    widths.append(round(hmtx[glyph][0] * scale) if glyph else 0)
head, hhea, os2 = font['head'], font['hhea'], font['OS/2']
bbox = [round(value * scale) for value in (head.xMin, head.yMin, head.xMax, head.yMax)]

# Word writes a justified line as kerned pieces: a TJ array with offsets after some words and inside them.
pieces = ['(Gerechtigkeit ) -60 (und Frie) 12 (den ) -45 (in der ) 50 (W) 40 (elt)']
content = (
    'BT /F1 12 Tf 1 0 0 1 72 720 Tm [' + ' '.join(pieces) + '] TJ ET\n'
).encode('ascii')
compressed_program = zlib.compress(program, 9)

objects = [
    b'<< /Type /Catalog /Pages 2 0 R >>',
    b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 760] /Contents 4 0 R '
    b'/Resources << /Font << /F1 5 0 R >> >> >>',
    b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
    (f'<< /Type /Font /Subtype /TrueType /BaseFont /{FONT_NAME} /FirstChar 32 /LastChar 255 '
     f'/Widths [{" ".join(map(str, widths))}] /Encoding /WinAnsiEncoding /FontDescriptor 6 0 R >>').encode('ascii'),
    # Flags: Serif (2) + Nonsymbolic (32).
    (f'<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 34 /FontBBox [{" ".join(map(str, bbox))}] '
     f'/ItalicAngle 0 /Ascent {round(hhea.ascent * scale)} /Descent {round(hhea.descent * scale)} '
     f'/CapHeight {round(getattr(os2, "sCapHeight", 660) * scale)} /StemV 80 /FontWeight 400 '
     f'/FontFile2 7 0 R >>').encode('ascii'),
    b'<< /Length %d /Length1 %d /Filter /FlateDecode >>\nstream\n' % (len(compressed_program), len(program))
    + compressed_program + b'\nendstream',
]

pdf = bytearray(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
offsets = []
for index, body in enumerate(objects, start=1):
    offsets.append(len(pdf))
    pdf += b'%d 0 obj\n' % index + body + b'\nendobj\n'
xref = len(pdf)
pdf += b'xref\n0 %d\n' % (len(objects) + 1) + b'0000000000 65535 f \n'
for offset in offsets:
    pdf += b'%010d 00000 n \n' % offset
pdf += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objects) + 1, xref)

TARGET.write_text(base64.encodebytes(bytes(pdf)).decode('ascii'))
print(f'{TARGET.relative_to(ROOT)}: {len(pdf)} bytes PDF, {len(program)} bytes font program')
