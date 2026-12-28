#!/usr/bin/env python3
"""Builds test/fixtures/pdf-greek-cid-font.pdf.base64.

A one-page PDF like an office export: two lines in an embedded CID TrueType
subset (Type0, Identity-H, ToUnicode), the second with a Greek letter outside
WinAnsi: "Zweite Zeile Welt α". Choosing a standard face (Helvetica, Times,
Courier) for that line from the font menu must not write the α as "ÿ".
Needs fontTools (pip install fonttools).

The glyph outlines come from Liberation Sans (SIL OFL 1.1, see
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
SOURCE = ROOT / 'tools/vendor/pdf-tools/fallback-fonts/latin/LiberationSans-Regular.ttf'
TARGET = ROOT / 'test/fixtures/pdf-greek-cid-font.pdf.base64'
FIRST = 'Erste Zeile Hallo'
SECOND = 'Zweite Zeile Welt α'
FONT_NAME = 'FWGRKS+GreekSans'

options = subset.Options()
options.notdef_outline = True
options.name_IDs = []
options.layout_features = []
options.hinting = False
options.retain_gids = True
font = TTFont(SOURCE)
cmap = font.getBestCmap()
gid_of = {char: font.getGlyphID(cmap[ord(char)]) for char in set(FIRST + SECOND)}
subsetter = subset.Subsetter(options)
subsetter.populate(text=FIRST + SECOND)
subsetter.subset(font)
for record in list(font['name'].names):
    font['name'].removeNames(nameID=record.nameID)
for name_id, value in ((1, 'GreekSans'), (2, 'Regular'), (4, 'GreekSans Regular'), (6, 'GreekSans')):
    font['name'].setName(value, name_id, 3, 1, 0x409)
buffer = io.BytesIO()
font.save(buffer)
program = buffer.getvalue()

upem = font['head'].unitsPerEm
scale = 1000 / upem
hmtx = font['hmtx']
glyph_order = font.getGlyphOrder()
widths = ' '.join(f'{gid} [{round(hmtx[glyph_order[gid]][0] * scale)}]' for gid in sorted(set(gid_of.values())))
head, hhea, os2 = font['head'], font['hhea'], font['OS/2']
bbox = [round(value * scale) for value in (head.xMin, head.yMin, head.xMax, head.yMax)]


def hex_of(text):
    return ''.join(f'{gid_of[char]:04X}' for char in text)


content = (
    f'BT /F1 24 Tf 80 480 Td <{hex_of(FIRST)}> Tj ET\n'
    f'BT /F1 24 Tf 80 420 Td <{hex_of(SECOND)}> Tj ET\n'
).encode('ascii')
bfchars = '\n'.join(f'<{gid:04X}> <{ord(char):04X}>' for char, gid in sorted(gid_of.items(), key=lambda item: item[1]))
to_unicode = (
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
    '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n'
    f'{len(gid_of)} beginbfchar\n{bfchars}\nendbfchar\n'
    'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n'
).encode('ascii')
compressed_program = zlib.compress(program, 9)

objects = [
    b'<< /Type /Catalog /Pages 2 0 R >>',
    b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents 4 0 R '
    b'/Resources << /Font << /F1 5 0 R >> >> >>',
    b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
    (f'<< /Type /Font /Subtype /Type0 /BaseFont /{FONT_NAME} /Encoding /Identity-H '
     f'/DescendantFonts [6 0 R] /ToUnicode 9 0 R >>').encode('ascii'),
    (f'<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{FONT_NAME} '
     f'/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> '
     f'/FontDescriptor 7 0 R /CIDToGIDMap /Identity /DW 1000 /W [{widths}] >>').encode('ascii'),
    # Flags: Nonsymbolic (32).
    (f'<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 32 /FontBBox [{" ".join(map(str, bbox))}] '
     f'/ItalicAngle 0 /Ascent {round(hhea.ascent * scale)} /Descent {round(hhea.descent * scale)} '
     f'/CapHeight {round(getattr(os2, "sCapHeight", 700) * scale)} /StemV 80 /FontFile2 8 0 R >>').encode('ascii'),
    b'<< /Length %d /Length1 %d /Filter /FlateDecode >>\nstream\n' % (len(compressed_program), len(program))
    + compressed_program + b'\nendstream',
    b'<< /Length %d >>\nstream\n' % len(to_unicode) + to_unicode + b'endstream',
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
