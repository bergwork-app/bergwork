#!/usr/bin/env python3
"""Builds test/fixtures/pdf-japanese-cff-font.pdf.base64.

One page, one line "ABC" in an embedded CID font with a CFF program (CIDFontType0C), of the collection Adobe-Japan1 and without
ToUnicode. The collection counts A, B and C twice: as CID 34 to 36 and, half as wide, as 264 to 266. The line is written with the
second three, the only ones the program draws. Asked for "A", PDFium names the first, and nothing would be painted; it knows no
outline of any letter of the font. Needs fontTools (pip install fonttools). The drawings are plain shapes made here.
"""
import base64
import io
import pathlib
import zlib

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.ttLib import TTFont

TARGET = pathlib.Path(__file__).resolve().parent / 'pdf-japanese-cff-font.pdf.base64'
SHAPES = {264: [(50, 0), (450, 0), (250, 700)], 265: [(50, 0), (450, 0), (450, 700), (50, 700)], 266: [(50, 0), (450, 350), (50, 700)]}
order = ['.notdef'] + [f'g{index}' for index in range(1, 268)]
charstrings = {}
for index, name in enumerate(order):
    pen = T2CharStringPen(1000, None)
    if index in SHAPES:
        first, *rest = SHAPES[index]
        pen.moveTo(first)
        for point in rest:
            pen.lineTo(point)
        pen.closePath()
    charstrings[name] = pen.getCharString()
builder = FontBuilder(1000, isTTF=False)
builder.setupGlyphOrder(order)
builder.setupCharacterMap({})
builder.setupCFF('OwnMincho', {'FullName': 'OwnMincho'}, charstrings, {})
builder.setupHorizontalMetrics({name: (1000, 0) for name in order})
builder.setupHorizontalHeader(ascent=900, descent=-200)
builder.setupNameTable({'familyName': 'OwnMincho', 'styleName': 'Regular'})
builder.setupOS2()
builder.setupPost()
stream = io.BytesIO()
builder.font.save(stream)
stream.seek(0)
program = TTFont(stream).getTableData('CFF ')  # as it was written

packed = zlib.compress(program, 9)
content = b'BT /F 20 Tf 40 100 Td <01080109010A> Tj ET'
objects = [
    b'<</Type/Catalog/Pages 2 0 R>>',
    b'<</Type/Pages/Kids[3 0 R]/Count 1>>',
    b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Resources<</Font<</F 5 0 R>>>>/Contents 4 0 R>>',
    b'<</Length %d>>stream\n%s\nendstream' % (len(content), content),
    b'<</Type/Font/Subtype/Type0/BaseFont/ABCDEF+OwnMincho-Identity-H/Encoding/Identity-H/DescendantFonts[6 0 R]>>',
    b'<</Type/Font/Subtype/CIDFontType0/BaseFont/ABCDEF+OwnMincho/DW 1000/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 6>>/FontDescriptor 7 0 R>>',
    b'<</Type/FontDescriptor/FontName/ABCDEF+OwnMincho/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 900/Descent -200/CapHeight 700/StemV 80/FontFile3 8 0 R>>',
    b'<</Subtype/CIDFontType0C/Filter/FlateDecode/Length %d>>stream\n%s\nendstream' % (len(packed), packed),
]
pdf = b'%PDF-1.5\n'
offsets = []
for number, body in enumerate(objects, 1):
    offsets.append(len(pdf))
    pdf += b'%d 0 obj%s\nendobj\n' % (number, body)
start = len(pdf)
pdf += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1) + b''.join(b'%010d 00000 n \n' % offset for offset in offsets)
pdf += b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n' % (len(objects) + 1, start)
TARGET.write_text(base64.encodebytes(pdf).decode())
