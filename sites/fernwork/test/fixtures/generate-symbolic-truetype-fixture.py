#!/usr/bin/env python3
"""Builds test/fixtures/pdf-symbolic-truetype.pdf.base64 (PDF-F43).

Ghostscript's pdfwrite (and with it PDF24, the common office PDF printer) writes
Windows TrueType text as a *symbolic* subset: no /Encoding, no /ToUnicode, a
(3,0) Microsoft Symbol cmap at 0xF000 + code and a (1,0) Mac cmap with the same
codes, no glyph names. The codes are the Windows code page (WinAnsi): 0xE4 is
"ä", 0xDF is "ß". PDFium and PDF.js read such a font as Mac Roman (0xE4 = "‰",
0xDF = "ﬂ"); Ghostscript, Poppler and Acrobat read WinAnsi. This fixture
reproduces dense plan A's RRRBDY+ArialMT with free glyphs.

The glyph outlines come from Liberation Sans (SIL OFL 1.1, see
packages/pdf-editor/assets/fallback-fonts/latin/LICENSE-LIBERATION.txt). The
subset is a Modified Version and therefore does not carry the Reserved Font
Name. Needs fontTools (pip install fonttools).
"""
import base64
import io
import pathlib
import zlib

from fontTools import subset
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT.parents[1] / 'packages/pdf-editor/assets/fallback-fonts/latin/LiberationSans-Regular.ttf'
TARGET = ROOT / 'test/fixtures/pdf-symbolic-truetype.pdf.base64'
LINES = ['Neubau Verwaltungsgebäude', 'Ahornstraße 7+9']
# Glyphs the tests type: they are in the subset, so the source font takes them.
EXTRA = 'öüÄÖÜ'
FONT_NAME = 'FWGSTX+GhostSans'

text = ''.join(LINES) + EXTRA
options = subset.Options()
options.notdef_outline = True
options.name_IDs = []
options.layout_features = []
options.hinting = False
options.glyph_names = False
font = TTFont(SOURCE)
subsetter = subset.Subsetter(options)
subsetter.populate(text=text)
subsetter.subset(font)
for record in list(font['name'].names):
    font['name'].removeNames(nameID=record.nameID)
# Unicode, Mac and Windows name records, as in Arial: PDF.js reads a symbolic font whose names are all Windows records
# as WinAnsi already; this one it reads as Mac Roman.
for name_id, value in ((1, 'GhostSans'), (2, 'Regular'), (4, 'GhostSans'), (6, 'GhostSans')):
    font['name'].setName(value, name_id, 0, 3, 0)
    font['name'].setName(value, name_id, 1, 0, 0)
    font['name'].setName(value, name_id, 3, 1, 0x409)

unicode_cmap = font.getBestCmap()
by_code = {}
for char in sorted(set(text + ' ')):
    code = char.encode('cp1252')[0]
    by_code[code] = unicode_cmap[ord(char)]
symbol = CmapSubtable.newSubtable(4)
symbol.platformID, symbol.platEncID, symbol.language = 3, 0, 0
symbol.cmap = {0xF000 + code: glyph for code, glyph in by_code.items()}
mac = CmapSubtable.newSubtable(6)
mac.platformID, mac.platEncID, mac.language = 1, 0, 0
mac.cmap = dict(by_code)
cmap = newTable('cmap')
cmap.tableVersion = 0
cmap.tables = [mac, symbol]
font['cmap'] = cmap
font['post'].formatType = 3.0
# Code page Latin 1 (cp1252) only, as Ghostscript keeps it from Arial: the codes are WinAnsi.
font['OS/2'].ulCodePageRange1 = 1
font['OS/2'].ulCodePageRange2 = 0
# Ghostscript's subsets carry usWinAscent 0, which makes PDF.js replace the OS/2 table with its own.
font['OS/2'].usWinAscent = 0
buffer = io.BytesIO()
font.save(buffer)
program = buffer.getvalue()

upem = font['head'].unitsPerEm
hmtx = font['hmtx']
scale = 1000 / upem
first, last = 32, max(by_code)
widths = [round(hmtx[by_code[code]][0] * scale) if code in by_code else 0 for code in range(first, last + 1)]
head, hhea, os2 = font['head'], font['hhea'], font['OS/2']
bbox = [round(value * scale) for value in (head.xMin, head.yMin, head.xMax, head.yMax)]


def literal(line):
    return line.encode('cp1252').replace(b'\\', b'\\\\').replace(b'(', b'\\(').replace(b')', b'\\)')


content = (
    b'BT /F1 18 Tf 72 720 Td (' + literal(LINES[0]) + b') Tj ET\n'
    b'BT /F1 18 Tf 72 680 Td (' + literal(LINES[1]) + b') Tj ET\n'
)
compressed_program = zlib.compress(program, 9)

objects = [
    b'<< /Type /Catalog /Pages 2 0 R >>',
    b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R '
    b'/Resources << /Font << /F1 5 0 R >> >> >>',
    b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
    # No /Encoding and no /ToUnicode, as Ghostscript writes it.
    (f'<< /Type /Font /Subtype /TrueType /BaseFont /{FONT_NAME} /FirstChar {first} /LastChar {last} '
     f'/Widths [{" ".join(map(str, widths))}] /FontDescriptor 6 0 R >>').encode('ascii'),
    # Flags: Symbolic (4).
    (f'<< /Type /FontDescriptor /FontName /{FONT_NAME} /Flags 4 /FontBBox [{" ".join(map(str, bbox))}] '
     f'/ItalicAngle 0 /Ascent {round(hhea.ascent * scale)} /Descent {round(hhea.descent * scale)} '
     f'/CapHeight {round(getattr(os2, "sCapHeight", 716) * scale)} /StemV 80 '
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
