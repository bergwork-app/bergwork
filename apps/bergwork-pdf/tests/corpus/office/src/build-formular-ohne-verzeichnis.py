#!/usr/bin/env python3
"""formular-ohne-verzeichnis.pdf: one page taken out of a longer form, as page extractors leave it: the fields are on the page
(/Annots, with value and appearance), the document has no /AcroForm. A viewer has to show "Erika Beispiel" and the tick.
Everything invented. build-formular-ohne-verzeichnis.py > ../formular-ohne-verzeichnis.pdf"""
import sys
stream = lambda extra, body: b'<<%s/Length %d>>stream\n%s\nendstream' % (extra, len(body), body)
page = b'BT /F1 18 Tf 60 740 Td (Antrag, Seite 3 von 7) Tj ET BT /F1 11 Tf 60 690 Td (Name:) Tj ET BT /F1 11 Tf 60 650 Td (Unterlagen liegen bei:) Tj ET 0.6 G 180 680 240 22 re S'
form = b'/Type/XObject/Subtype/Form/Resources<</Font<</F1 5 0 R>>>>'
objects = [b'<</Type/Catalog/Pages 2 0 R>>', b'<</Type/Pages/Kids[3 0 R]/Count 1>>',
  b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>/Annots[6 0 R 8 0 R]>>', stream(b'', page),
  b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>',
  b'<</Type/Annot/Subtype/Widget/FT/Tx/T(Name)/V(Erika Beispiel)/DA(/F1 12 Tf 0 g)/F 4/Rect[180 680 420 702]/AP<</N 7 0 R>>>>',
  stream(form + b'/BBox[0 0 240 22]', b'/Tx BMC q BT /F1 12 Tf 0 g 4 6 Td (Erika Beispiel) Tj ET Q EMC'),
  b'<</Type/Annot/Subtype/Widget/FT/Btn/T(Unterlagen)/V/Ja/AS/Ja/F 4/Rect[200 646 214 660]/AP<</N<</Ja 9 0 R/Off 10 0 R>>>>>>',
  stream(form + b'/BBox[0 0 14 14]', b'0 G 0.5 0.5 13 13 re S 1.5 w 3 7 m 6 3 l 11 11 l S'), stream(form + b'/BBox[0 0 14 14]', b'0 G 0.5 0.5 13 13 re S')]
out, at = b'%PDF-1.7\n', []
for number, body in enumerate(objects, 1): at.append(len(out)); out += b'%d 0 obj\n%s\nendobj\n' % (number, body)
start = len(out); out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(at) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n' % (len(at) + 1, start)
sys.stdout.buffer.write(out)
