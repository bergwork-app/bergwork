#!/usr/bin/env python3
"""Builds test/fixtures/pdf-edit-subset-font.pdf.base64.

A one-page PDF whose only font is a bold serif TrueType *subset* that contains
just the glyphs of its own two lines (no umlauts, no digits). The BaseFont name
"FWAUDT+AuditSerif-Bold" matches no bundled metric-compatible family, so typing
a missing character ends in the "Choose a font" banner instead of a silent
library substitution. Needs fontTools (pip install fonttools).

The glyph outlines come from Liberation Serif Bold (SIL OFL 1.1, see
tools/vendor/pdf-tools/fallback-fonts/latin/LICENSE-LIBERATION.txt). The subset
is a Modified Version and therefore does not carry the Reserved Font Name.
"""
import base64
import io
import pathlib
import zlib

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSerif-Bold.ttf'
TARGET = ROOT / 'test/fixtures/pdf-edit-subset-font.pdf.base64'
HEADING = 'Quarterly report'
BODY = 'Signed by the board'
FONT_NAME = 'FWAUDT+AuditSerif-Bold'

options = subset.Options()
options.notdef_outline = True
options.name_IDs = []
options.layout_features = []
options.hinting = False
font = TTFont(SOURCE)
subsetter = subset.Subsetter(options)
subsetter.populate(text=HEADING + BODY)
subsetter.subset(font)
for record in list(font['name'].names):
    font['name'].removeNames(nameID=record.nameID)
for name_id, value in ((1, 'AuditSerif'), (2, 'Bold'), (4, 'AuditSerif Bold'), (6, 'AuditSerif-Bold')):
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

content = (
    f'BT /F1 26 Tf 72 720 Td ({HEADING}) Tj ET\n'
    f'BT /F1 12 Tf 72 680 Td ({BODY}) Tj ET\n'
).encode('ascii')
compressed_program = zlib.compress(program, 9)

objects = [
    b'<< /Type /Catalog /Pages 2 0 R >>',
    b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R '
    b'/Resources << /Font << /F1 5 0 R >> >> >>',
    b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
    (f'<< /Type /Font /Subtype /TrueType /BaseFont /{FONT_NAME} /FirstChar 32 /LastChar 255 '
     f'/Widths [{" ".join(map(str, widths))}] /Encoding /WinAnsiEncoding /FontDescriptor 6 0 R >>').encode('ascii'),
    # Flags: Serif (2) + Nonsymbolic (32) + ForceBold (262144).
    (f'<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 262178 /FontBBox [{" ".join(map(str, bbox))}] '
     f'/ItalicAngle 0 /Ascent {round(hhea.ascent * scale)} /Descent {round(hhea.descent * scale)} '
     f'/CapHeight {round(getattr(os2, "sCapHeight", 660) * scale)} /StemV 140 /FontWeight 700 '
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
