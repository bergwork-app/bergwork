#!/usr/bin/env python3
"""Everyday office documents for the matrix (all names and figures invented), each printed by several programs.

  python3 -I apps/bergwork-pdf/tests/corpus/office/build-office.py [name ...] | --tex

Writes src/<name>.html (the content), <name>.chrome.pdf (Chromium, Skia/PDF) and <name>.writer.pdf / .calc.pdf /
.impress.pdf (LibreOffice). The PDFs are committed: a new program version makes other bytes, and a test must not change
with the machine. Build again only on purpose. Fonts: Liberation (SIL OFL) and Noto Serif (SIL OFL)."""
import html, os, pathlib, shutil, subprocess, sys, tempfile

here = pathlib.Path(__file__).resolve().parent
src = here / 'src'
CSS = '''@page { size: A4; margin: 22mm 20mm } body { font: 11pt "Liberation Sans"; line-height: 1.35; color: #1a1a1a }
h1 { font-size: 20pt; margin: 0 0 8pt } h2 { font-size: 13pt; margin: 14pt 0 4pt } p { margin: 0 0 7pt }
table { border-collapse: collapse; width: 100%; margin: 8pt 0 } th, td { border: 0.6pt solid #666; padding: 3pt 5pt; text-align: left; font-size: 10pt }
th { background: #e6ebf2 } .r { text-align: right } .s { font-size: 9pt; color: #555 } .serif { font-family: "Noto Serif" }'''
rows = lambda items, tag='td': ''.join('<tr>' + ''.join(f'<{tag}{" class=r" if i and str(c)[:1].isdigit() else ""}>{html.escape(str(c))}</{tag}>' for i, c in enumerate(row)) + '</tr>' for row in items)
table = lambda head, items: f'<table>{rows([head], "th")}{rows(items)}</table>'
P = lambda *texts: ''.join(f'<p>{t}</p>' for t in texts)
SENDER = '<p class="s">Muster &amp; Söhne Vermessung GbR · Beispielweg 12 · 01234 Musterstadt</p>'

DOCS = {
  'brief': SENDER + P('Frau<br>Erika Beispiel<br>Am Hang 3<br>01234 Musterstadt', '<span class="s">Musterstadt, 4. März 2026</span>') + '<h1>Ihre Anfrage zur Grenzfeststellung</h1>'
    + P('Sehr geehrte Frau Beispiel,', 'vielen Dank für Ihre Anfrage vom 27. Februar. Gern übernehmen wir die Feststellung der Grundstücksgrenze am Flurstück 118/4. Für den Ortstermin schlagen wir <b>Dienstag, den 17. März, um 9:30 Uhr</b> vor.',
        'Bitte halten Sie den Zugang zum Garten frei. Die Kosten richten sich nach der <i>Gebührenordnung</i>; über Änderungen über 10&nbsp;% informieren wir Sie vorab.', 'Mit freundlichen Grüßen', 'Jürgen Muster'),
  'rechnung': SENDER + '<h1>Rechnung Nr. 2026-0147</h1>' + P('Leistungszeitraum: 1. bis 28. Februar 2026<br>Kundennummer: 30815')
    + table(['Pos.', 'Leistung', 'Menge', 'Einzelpreis', 'Betrag'], [['1', 'Lageplan im Maßstab 1:500', '1 Stk.', '480,00 €', '480,00 €'], ['2', 'Höhenaufnahme, Gelände', '6,5 Std.', '92,00 €', '598,00 €'], ['3', 'Fahrtkosten', '84 km', '0,52 €', '43,68 €']])
    + P('Nettobetrag: 1.121,68 €<br>Umsatzsteuer 19 %: 213,12 €<br><b>Gesamtbetrag: 1.334,80 €</b>', 'Zahlbar ohne Abzug bis zum 30. März 2026.', '<span class="s">IBAN DE00 0000 0000 0000 0000 00 · Finanzamt Musterstadt</span>'),
  'angebot': SENDER + '<div class="serif"><h1>Angebot: Bestandsaufnahme Schulhof</h1>' + P('Gültig bis 15. April 2026. Ausführung in den Osterferien möglich.') + '<h2>Umfang</h2><ul><li>Aufmaß aller Gebäudekanten und Bäume über 20 cm Stammdurchmesser</li><li>Höhenraster 5 × 5 m, Genauigkeit ± 2 cm</li><li>Übergabe als DXF, DWG und PDF</li></ul><h2>Preis</h2>'
    + P('Pauschal <b>3.950,00 €</b> zuzüglich Umsatzsteuer. Zusätzliche Flächen berechnen wir mit 0,35 € je m².') + '</div>',
  'protokoll': '<h1>Protokoll der Baubesprechung Nr. 7</h1>' + P('Ort: Rathaus, Zimmer 204 · Beginn: 14:05 Uhr · Ende: 15:40 Uhr') + ''.join(f'<h2>{i}. {h}</h2>' + P(t) for i, (h, t) in enumerate([
      ('Stand der Arbeiten', 'Die Gründung ist abgeschlossen. Der Aushub für den Regenrückhalt beginnt nächste Woche; die Leitungsauskunft liegt vor.'), ('Offene Punkte', 'Die Prüfung der Statik dauert zwei Wochen länger. Folge: Der Kran kommt erst am 22. Mai.'),
      ('Nächste Schritte', 'Frau Öztürk klärt die Zufahrt mit der Stadt. Herr Groß schickt den geänderten Plan bis Freitag.')], 1)) + table(['Aufgabe', 'Wer', 'Bis'], [['Zufahrt klären', 'Öztürk', '08.05.'], ['Plan schicken', 'Groß', '30.04.'], ['Kran umbuchen', 'Weiß', '02.05.']]),
  'formular': '<h1>Antrag auf Fristverlängerung</h1>' + P('Bitte in Druckbuchstaben ausfüllen.') + ''.join(f'<p>{t}: ______________________________</p>' for t in ['Name, Vorname', 'Straße, Hausnummer', 'Aktenzeichen', 'Neue Frist']) + P('☐ Unterlagen liegen bei&nbsp;&nbsp;&nbsp;☐ Unterlagen folgen', 'Ort, Datum, Unterschrift: ____________________'),
}
CSV = [['Monat', 'Aufträge', 'Umsatz netto', 'Kosten', 'Ergebnis']] + [[m, a, f'{u:,}'.replace(',', '.') + ',00 €', f'{k:,}'.replace(',', '.') + ',00 €', f'{u - k:,}'.replace(',', '.') + ',00 €'] for m, a, u, k in [('Januar', 11, 18400, 14950), ('Februar', 9, 15120, 13800), ('März', 17, 27890, 19240), ('April', 14, 23310, 17005), ('Mai', 21, 34750, 22680), ('Juni', 19, 31200, 21900)]]
SLIDES = [('Halbjahr im Überblick', ['91 Aufträge, 14 mehr als im Vorjahr', 'Größter Zuwachs bei Lageplänen', 'Zwei neue Kolleginnen im Außendienst']), ('Was als Nächstes kommt', ['Drohnenbefliegung ab September', 'Einheitliche Ablage für Pläne', 'Schulung: Qualität prüfen, Fehler früh finden'])]

def slides():
    page = lambda i, t, items: (f'<draw:page draw:name="S{i}" draw:master-page-name="M"><draw:frame draw:style-name="F" svg:x="2cm" svg:y="1.5cm" svg:width="24cm" svg:height="2.5cm"><draw:text-box><text:p text:style-name="T1"><text:span text:style-name="H">{t}</text:span></text:p></draw:text-box></draw:frame>'
        '<draw:frame draw:style-name="F" svg:x="2cm" svg:y="5cm" svg:width="24cm" svg:height="9cm"><draw:text-box>' + ''.join(f'<text:p><text:span text:style-name="B">• {x}</text:span></text:p>' for x in items) + '</draw:text-box></draw:frame></draw:page>')
    ns = ' '.join(f'xmlns:{k}="urn:oasis:names:tc:opendocument:xmlns:{v}:1.0"' for k, v in dict(office='office', style='style', text='text', draw='drawing', fo='xsl-fo-compatible', svg='svg-compatible', presentation='presentation').items())
    return (f'<?xml version="1.0" encoding="UTF-8"?><office:document {ns} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:automatic-styles>'
        '<style:page-layout style:name="L"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape" fo:margin="0cm"/></style:page-layout>'
        '<style:style style:name="H" style:family="text"><style:text-properties style:font-name="Liberation Sans" fo:font-family="Liberation Sans" fo:font-size="32pt" fo:font-weight="bold" fo:color="#1f3a5f"/></style:style>'
        '<style:style style:name="B" style:family="text"><style:text-properties fo:font-family="Liberation Sans" fo:font-size="20pt"/></style:style><style:style style:name="T1" style:family="paragraph"/><style:style style:name="F" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style></office:automatic-styles>'
        '<office:master-styles><style:master-page style:name="M" style:page-layout-name="L"/></office:master-styles><office:body><office:presentation>' + ''.join(page(i, *s) for i, s in enumerate(SLIDES, 1)) + '</office:presentation></office:body></office:document>')

def run(*command): subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
def office(source, kind, target, work, extra=()):
    run('soffice', f'-env:UserInstallation=file://{work}/profile', '--headless', *extra, '--convert-to', f'pdf:{kind}_pdf_Export', '--outdir', str(work), str(source))
    shutil.move(work / (source.stem + '.pdf'), here / target)

def tex(work):
    """XeTeX through tectonic (one program, no installation): TECTONIC=<path>."""
    for source in sorted(src.glob('*.tex')):
        run(os.environ.get('TECTONIC', 'tectonic'), '-o', str(work), str(source))
        shutil.move(work / (source.stem + '.pdf'), here / f'{source.stem}.xetex.pdf')

def main():
    if '--tex' in sys.argv:
        with tempfile.TemporaryDirectory() as folder: return tex(pathlib.Path(folder))
    only = sys.argv[1:]  # names, to build a few again
    src.mkdir(exist_ok=True)
    sheet = '<h1>Auswertung erstes Halbjahr</h1>' + table(CSV[0], CSV[1:])
    with tempfile.TemporaryDirectory() as folder:
        work = pathlib.Path(folder)
        for name, body in {**DOCS, 'tabelle': sheet}.items():
            if only and name not in only: continue
            page = src / f'{name}.html'
            page.write_text(f'<!doctype html><html lang="de"><meta charset="utf-8"><title>{name}</title><style>{CSS}</style><body>{body}</body></html>\n', encoding='utf-8')
            run('chromium', '--headless=new', '--disable-gpu', '--no-pdf-header-footer', f'--user-data-dir={work}/chrome', f'--print-to-pdf={here}/{name}.chrome.pdf', page.as_uri())
            if name != 'tabelle': office(page, 'writer', f'{name}.writer.pdf', work, ('--infilter=HTML (StarWriter)',))
        if not only or 'tabelle' in only:
          (work / 'tabelle.csv').write_text('\n'.join(';'.join(map(str, row)) for row in CSV), encoding='utf-8')
          office(work / 'tabelle.csv', 'calc', 'tabelle.calc.pdf', work, ('--infilter=CSV:59,34,76',))
        if not only or 'praesentation' in only:
          (src / 'praesentation.fodp').write_text(slides(), encoding='utf-8')
          office(src / 'praesentation.fodp', 'impress', 'praesentation.impress.pdf', work)
main()
