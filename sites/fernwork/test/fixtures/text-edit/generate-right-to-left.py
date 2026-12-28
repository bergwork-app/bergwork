#!/usr/bin/env python3
"""Writes right-to-left.pdf: one Arabic word as Quartz writes it, the letters in drawing order from left to right.

A reader turns them around, so in reading order every next letter stands to the left. The letters keep their unjoined
forms, that does not matter here. The font is a subset of Noto Naskh Arabic 1.00
(Apache-2.0, node_modules/@embedpdf/fonts-arabic), Identity-H with ToUnicode; a newer version gives a different file.

  python3 -I generate-right-to-left.py <NotoNaskhArabic-Regular.ttf>
"""
import io
import sys
from pathlib import Path

import pikepdf
from fontTools import subset
from fontTools.ttLib import TTFont

WORD = 'العربية'

font = TTFont(sys.argv[1], recalcTimestamp=False)
options = subset.Options()
options.layout_features = []
options.name_IDs = []
options.drop_tables += ['GSUB', 'GPOS', 'GDEF', 'kern']
cutter = subset.Subsetter(options)
cutter.populate(text=WORD)
cutter.subset(font)
cmap, order = font.getBestCmap(), font.getReverseGlyphMap()
gid = {letter: order[cmap[ord(letter)]] for letter in sorted(set(WORD))}
scale = 1000 / font['head'].unitsPerEm
program = io.BytesIO()
font.save(program)
pdf = pikepdf.new()
name = pikepdf.Name('/ABCDEF+NotoNaskhArabic')
descriptor = pdf.make_indirect(pikepdf.Dictionary(
    Type=pikepdf.Name.FontDescriptor, FontName=name, Flags=4, FontBBox=[-200, -500, 1400, 1100], ItalicAngle=0,
    Ascent=1069, Descent=-634, CapHeight=700, StemV=80, FontFile2=pdf.make_stream(program.getvalue())))
widths = [item for letter, code in sorted(gid.items(), key=lambda pair: pair[1])
          for item in (code, pikepdf.Array([round(font['hmtx'][cmap[ord(letter)]][0] * scale)]))]
descendant = pdf.make_indirect(pikepdf.Dictionary(
    Type=pikepdf.Name.Font, Subtype=pikepdf.Name.CIDFontType2, BaseFont=name, FontDescriptor=descriptor,
    CIDSystemInfo=pikepdf.Dictionary(Registry=pikepdf.String('Adobe'), Ordering=pikepdf.String('Identity'), Supplement=0),
    CIDToGIDMap=pikepdf.Name.Identity, DW=1000, W=pikepdf.Array(widths)))
rows = '\n'.join(f'<{code:04X}> <{ord(letter):04X}>' for letter, code in sorted(gid.items(), key=lambda pair: pair[1]))
to_unicode = ('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def\n'
              '1 begincodespacerange <0000> <FFFF> endcodespacerange\n'
              f'{len(gid)} beginbfchar\n{rows}\nendbfchar\nendcmap end end')
type0 = pdf.make_indirect(pikepdf.Dictionary(
    Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type0, BaseFont=name, Encoding=pikepdf.Name('/Identity-H'),
    DescendantFonts=[descendant], ToUnicode=pdf.make_stream(to_unicode.encode())))
page = pdf.add_blank_page(page_size=(400, 300))
page.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=type0))
drawn = ''.join(f'{gid[letter]:04X}' for letter in reversed(WORD))
page.Contents = pdf.make_stream(f'BT /F1 24 Tf 60 200 Td <{drawn}> Tj ET'.encode())
pdf.save(Path(__file__).resolve().parent / 'right-to-left.pdf', deterministic_id=True)
