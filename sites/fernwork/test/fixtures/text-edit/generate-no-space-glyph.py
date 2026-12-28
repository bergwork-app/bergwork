#!/usr/bin/env python3
"""Writes no-space-glyph.pdf and simple-subset.pdf.

no-space-glyph.pdf: text as XeTeX (xdvipdfmx) writes it.

The heading's font is a subset with Identity-H and without a space glyph, so its .notdef box answers for a space and for
every letter that is missing. Words are separated by TJ offsets only: 0.113 em in the heading, which is narrower than
usual, and 0.25 em in the running text. The font is the bundled Source Serif 4 (OFL).

simple-subset.pdf: one line in a simple TrueType subset with WinAnsiEncoding, as Quartz and older Word drivers write it.
Every letter that is missing has a code, a width and the .notdef box.

  python3 -I generate-no-space-glyph.py
"""
import io
from pathlib import Path

import pikepdf
from fontTools import subset
from fontTools.ttLib import TTFont

HERE = Path(__file__).resolve().parent
FONT = HERE.parents[4] / 'packages/pdf-editor/assets/fallback-fonts/latin/SourceSerif4-Regular.ttf'
HEADING = ['Beratung für Bad', 'und Küchen in Oberfran-', 'ken']
BODY = ['Wir messen Gebäude und Grundstücke in der Region', 'und liefern die Pläne für den Antrag beim Amt.']


def build(target):
    font = TTFont(FONT, recalcTimestamp=False)
    letters = sorted(set(''.join(HEADING + BODY)) - {' '})
    options = subset.Options()
    options.notdef_outline = True
    options.retain_gids = False
    options.layout_features = []
    options.name_IDs = []
    options.drop_tables += ['GSUB', 'GPOS', 'GDEF', 'kern']
    cutter = subset.Subsetter(options)
    cutter.populate(text=''.join(letters))
    cutter.subset(font)
    cmap = font.getBestCmap()
    order = font.getReverseGlyphMap()
    gid = {letter: order[cmap[ord(letter)]] for letter in letters}
    scale = 1000 / font['head'].unitsPerEm
    widths = {gid[letter]: round(font['hmtx'][cmap[ord(letter)]][0] * scale) for letter in letters}
    program = io.BytesIO()
    font.save(program)

    pdf = pikepdf.new()
    name = pikepdf.Name('/ABCDEF+SourceSerif4-Regular')
    descriptor = pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.FontDescriptor, FontName=name, Flags=4, FontBBox=[-200, -300, 1200, 1000], ItalicAngle=0,
        Ascent=1036, Descent=-335, CapHeight=670, StemV=80, FontFile2=pdf.make_stream(program.getvalue())))
    descendant = pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.Font, Subtype=pikepdf.Name.CIDFontType2, BaseFont=name, FontDescriptor=descriptor,
        CIDSystemInfo=pikepdf.Dictionary(Registry=pikepdf.String('Adobe'), Ordering=pikepdf.String('Identity'), Supplement=0),
        CIDToGIDMap=pikepdf.Name.Identity, DW=1000,
        W=pikepdf.Array([item for code, width in sorted(widths.items()) for item in (code, pikepdf.Array([width]))])))
    rows = '\n'.join(f'<{code:04X}> <{ord(letter):04X}>' for letter, code in sorted(gid.items(), key=lambda pair: pair[1]))
    unicode_map = ('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def\n'
                   '1 begincodespacerange <0000> <FFFF> endcodespacerange\n'
                   f'{len(gid)} beginbfchar\n{rows}\nendbfchar\nendcmap end end')
    face = pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type0, BaseFont=name, Encoding=pikepdf.Name('/Identity-H'),
        DescendantFonts=[descendant], ToUnicode=pdf.make_stream(unicode_map.encode())))

    def line(text, size, x, y, gap):
        words = [''.join(f'{gid[letter]:04X}' for letter in word) for word in text.split(' ')]
        return f'BT /F1 {size} Tf {x} {y} Td [' + f' {-gap} '.join(f'<{word}>' for word in words) + '] TJ ET\n'

    content = ''.join(line(text, 32, 80, 640 - 34 * index, 113) for index, text in enumerate(HEADING))
    content += ''.join(line(text, 12, 80, 500 - 16 * index, 250) for index, text in enumerate(BODY))
    pdf.add_blank_page(page_size=(595.28, 841.89))
    page = pdf.pages[0]
    page.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=face))
    page.Contents = pdf.make_stream(content.encode())
    pdf.save(target, deterministic_id=True, compress_streams=True)


def build_simple(target, text='Neue Pläne für die Region'):
    font = TTFont(FONT, recalcTimestamp=False)
    options = subset.Options()
    options.notdef_outline = True
    options.layout_features = []
    options.name_IDs = []
    options.drop_tables += ['GSUB', 'GPOS', 'GDEF', 'kern']
    metrics = font['hmtx'].metrics.copy()
    names = font.getBestCmap()
    scale = 1000 / font['head'].unitsPerEm
    cutter = subset.Subsetter(options)
    cutter.populate(text=text)
    cutter.subset(font)
    program = io.BytesIO()
    font.save(program)
    pdf = pikepdf.new()
    name = pikepdf.Name('/ABCDEF+SourceSerif4-Regular')
    descriptor = pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.FontDescriptor, FontName=name, Flags=32, FontBBox=[-200, -300, 1200, 1000], ItalicAngle=0,
        Ascent=1036, Descent=-335, CapHeight=670, StemV=80, FontFile2=pdf.make_stream(program.getvalue())))
    widths = [round(metrics[names.get(ord(bytes([code]).decode('cp1252', 'replace')), '.notdef')][0] * scale) for code in range(32, 256)]
    face = pdf.make_indirect(pikepdf.Dictionary(
        Type=pikepdf.Name.Font, Subtype=pikepdf.Name.TrueType, BaseFont=name, Encoding=pikepdf.Name.WinAnsiEncoding,
        FirstChar=32, LastChar=255, Widths=widths, FontDescriptor=descriptor))
    pdf.add_blank_page(page_size=(595.28, 841.89))
    page = pdf.pages[0]
    page.Resources = pikepdf.Dictionary(Font=pikepdf.Dictionary(F1=face))
    page.Contents = pdf.make_stream(f'BT /F1 24 Tf 80 700 Td <{text.encode("cp1252").hex()}> Tj ET'.encode())
    pdf.save(target, deterministic_id=True, compress_streams=True)


build(HERE / 'no-space-glyph.pdf')
build_simple(HERE / 'simple-subset.pdf')
