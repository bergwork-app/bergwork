"""Kleine Zeichenhilfen: Form mit Kontur, Fläche, Linie, Gruppe mit Lagenschatten."""
INK = '#1b1a18'
FILTER = '''<defs>
<filter id="p" x="-20%" y="-20%" width="150%" height="150%"><feDropShadow dx="2.5" dy="4" stdDeviation="2.6" flood-color="#1b1a18" flood-opacity=".42"/></filter>
<filter id="q" x="-20%" y="-20%" width="150%" height="150%"><feDropShadow dx="1.4" dy="2.2" stdDeviation="1.3" flood-color="#1b1a18" flood-opacity=".4"/></filter>
</defs>'''
def z(d, fill, w=6, more=''): return f'<path d="{d}" fill="{fill}" stroke="{INK}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round" {more}/>'
def f(d, fill, more=''): return f'<path d="{d}" fill="{fill}" {more}/>'
def l(d, w=4, c=INK, more=''): return f'<path d="{d}" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" {more}/>'
def g(b, fil='p', t=''): return f'<g filter="url(#{fil})"{f" transform={chr(34)}{t}{chr(34)}" if t else ""}>{b}</g>'

