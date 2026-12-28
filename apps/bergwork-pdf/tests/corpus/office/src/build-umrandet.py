#!/usr/bin/env python3
"""umrandeter-text.pdf: text that is filled and outlined (render mode 2, how many programs make a bold that the font does
not have), once at full size and once drawn in a coordinate system scaled to 0.24, as macOS (Quartz) prints. Written by
hand so that the content stays exactly this: build-umrandet.py > ../umrandeter-text.quartz.pdf"""
import sys
content = b'''q 0.5 w 2 Tr BT /F1 24 Tf 60 740 Td (Umrandet in voller Groesse) Tj ET Q
q 0.24 0 0 0.24 0 0 cm 2.1 w 2 Tr BT /F1 100 Tf 250 2750 Td (Umrandet, verkleinert) Tj ET Q
BT /F1 12 Tf 60 600 Td (Eine gewoehnliche Zeile darunter.) Tj ET
0.2 0.4 0.8 rg 60 480 120 60 re f
'''
objects = [b'<</Type/Catalog/Pages 2 0 R>>', b'<</Type/Pages/Kids[3 0 R]/Count 1>>', b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
           b'<</Length %d>>stream\n%sendstream' % (len(content), content), b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>']
out, at = b'%PDF-1.4\n', []
for number, body in enumerate(objects, 1): at.append(len(out)); out += b'%d 0 obj\n%s\nendobj\n' % (number, body)
start = len(out); out += b'xref\n0 6\n0000000000 65535 f \n' + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n' % start
sys.stdout.buffer.write(out)
