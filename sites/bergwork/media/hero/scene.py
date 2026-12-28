"""Draws the craft-paper pictures of the home page's hero into src/assets/img/hero/.
Usage: python3 scene.py [sky far hills front board cloud note models]. Needs numpy, scipy, Pillow, rsvg-convert and node.
x = 0 is the middle of the page, one unit is 1 px at 1440 x 900 (scene.css places the pictures by the same units)."""
import sys, os, json, subprocess, numpy as np, paper as P, pen as G
HIER = os.path.dirname(os.path.abspath(__file__))
AUS = os.path.join(HIER, '..', '..', 'src', 'assets', 'img', 'hero')
L, R = -1300, 1300; S = 1.5
SCHNEE = '#fcf5e8'
nur = sys.argv[1:]
def will(n): return not nur or n in nur
def flaeche(oben, box): return [(box[0] - 60, box[1] + box[3] + 80)] + oben + [(box[0] + box[2] + 60, box[1] + box[3] + 80)]
def licht(polys, box, S):
    """Faltflächen: heller oder dunkler als der Bogen."""
    v = np.ones((round(box[3] * S), round(box[2] * S)), 'f4')
    for pts, f in polys:
        m = P.weich(P.polymaske(pts, box, S), .6)
        v *= 1 + (f - 1) * m
    return v
def teil(bild, body, box, S, seed=0, sch=(4, 6, 5, .34), k=.03, f=.03):
    a = P.svg(P_FILTER + body, box, S); m = a[..., 3]
    P.schatten(bild, m, S, *sch); h, d = P.kante(m, S, 1.1)
    return P.ueber(bild, np.clip(P.struktur(a[..., :3], seed, k=k, f=f) * (1 + .15 * h - .2 * d)[..., None], 0, 1), m)
P_FILTER = G.FILTER

HANDY = (-1060, 220)
def speichern(b, name, box, q=66):
    P.webp(b, f'{AUS}/{name}.webp', q); i, j = (round((x - box[0]) * S) for x in HANDY); P.webp(b[:, i:j], f'{AUS}/{name}-m.webp', q, .72)
def kreis(x, y, r, box): return P.pfadmaske(f'M{x-r} {y}a{r} {r} 0 1 0 {2*r} 0a{r} {r} 0 1 0 {-2*r} 0Z', box, S)

if will('sky'):
    # Kacheln: Himmelspapier und eine graue Faser zum Multiplizieren (Karten, Schilder)
    alt = P.N; leeren = lambda: [f.cache_clear() for f in (P.faser, P.fleck, P.knitter)]
    P.N = 900; leeren(); t = 1 + .02 * P.faser() + .008 * P.fleck(2, 9)
    b = np.dstack([np.clip(P.hexrgb('#c9d5d9') * t[..., None], 0, 1), np.ones((900, 900))]); P.bildchen(b).convert('RGB').save(f'{AUS}/sky.webp', 'WEBP', quality=48, method=6)
    P.N = 600; leeren(); g = np.clip(.95 * np.ones((600, 600, 3), 'f4') * (1 + .024 * P.faser(4))[..., None], 0, 1)
    P.bildchen(np.dstack([g, np.ones((600, 600))])).convert('RGB').save(f'{AUS}/fibre.webp', 'WEBP', quality=45, method=6)
    P.N = alt; leeren()

if will('far'):
    box = (L, 100, R - L, 700); b = P.leer(round(box[3] * S), round(box[2] * S))
    P.blatt(b, kreis(-238, 262, 140, box), '#c81e1e', S, 11, k=.02, sch=(3, 6, 8, .3))
    P.blatt(b, kreis(-238, 262, 100, box), '#d6322d', S, 12, k=.02, sch=(1, 2, 3, .2))
    P.blatt(b, P.polymaske(flaeche([(-1300, 520), (-1180, 430), (-1080, 520), (-960, 380), (-880, 470), (-760, 560), (-200, 560), (-120, 500), (-40, 566), (40, 600), (130, 640), (240, 590), (330, 640), (450, 570), (560, 640), (660, 560), (740, 500), (820, 590), (930, 480), (1030, 580), (1130, 460), (1300, 600)], box), box, S, 1.6, 1), '#b3c0c5', S, 1, riss=5, k=.045)
    berg = [(-1060, 800), (-985, 690), (-930, 600), (-870, 520), (-838, 440), (-780, 380), (-742, 290), (-700, 236), (-652, 168), (-612, 226), (-560, 274), (-500, 360), (-430, 402), (-340, 480), (-256, 540), (-180, 616), (-90, 660), (10, 730), (80, 800)]
    v = licht([([(-652, 150), (-640, 300), (-676, 420), (-610, 560), (-660, 800), (120, 820), (-520, 250)], .72), ([(-742, 290), (-652, 150), (-720, 330), (-770, 480), (-860, 640), (-940, 820), (-1100, 820), (-880, 400)], 1.3),
               ([(-500, 360), (-520, 480), (-440, 620), (-470, 820), (100, 820), (-300, 440)], .86), ([(-838, 440), (-820, 570), (-900, 700), (-1080, 820), (-960, 560)], .86), ([(-676, 420), (-720, 560), (-660, 800), (-820, 820), (-770, 480)], 1.12)], box, S)
    P.blatt(b, P.polymaske(berg, box, S, 1.4, 2), '#55514d', S, 2, riss=5, k=.085, verlauf=v, sch=(5, 5, 11, .4))
    kappe = [(-652, 168), (-612, 226), (-560, 274), (-520, 332), (-546, 350), (-566, 322), (-590, 374), (-612, 330), (-634, 392), (-654, 338), (-680, 398), (-704, 346), (-730, 372), (-752, 330), (-742, 290), (-700, 236)]
    P.blatt(b, P.polymaske(kappe, box, S, 1.8, 3), '#fbfaf7', S, 3, k=.03, sch=(3, 6, 5, .38), verlauf=licht([([(-652, 150), (-636, 300), (-634, 392), (-500, 340), (-540, 240)], .87)], box, S))
    speichern(b, 'far', box, 60)

if will('hills'):
    box = (L, 560, R - L, 260); b = P.leer(round(box[3] * S), round(box[2] * S))
    P.blatt(b, P.polymaske(flaeche([(-1300, 640), (-1150, 606), (-1010, 668), (-900, 638), (-780, 690), (-660, 660), (-540, 694), (-420, 668), (-250, 700), (-130, 652), (-20, 692), (110, 656), (230, 700), (400, 662), (520, 696), (610, 650), (720, 690), (850, 636), (1000, 690), (1140, 640), (1300, 680)], box), box, S, 1.6, 5), '#93a4ab', S, 5, riss=6, k=.06)
    P.blatt(b, P.polymaske(flaeche([(-1300, 710), (-1000, 690), (-860, 722), (-740, 700), (-600, 730), (-480, 712), (-340, 734), (-190, 706), (-70, 730), (60, 700), (300, 728), (560, 716), (680, 694), (790, 722), (960, 690), (1100, 724), (1300, 700)], box), box, S, 1.6, 6), '#a3ad99', S, 6, riss=6, k=.055)
    speichern(b, 'hills', box, 58)

def tanne(x, y, h, i=0):
    a, d = (('#5a6b5f', '#414f46'), ('#73836f', '#566554'))[i]
    ast = lambda oben, unten, w: f'<path fill="{a}" d="M0 {oben} L{-w} {unten} Q{-w*.5} {unten+5} 0 {unten+2}Z"/><path fill="{d}" d="M0 {oben} L{w} {unten} Q{w*.5} {unten+5} 0 {unten+2}Z"/>'
    return f'<g transform="translate({x} {y}) scale({h/100:.3f})"><path fill="#6f5237" d="M-5-14H5V4H-5Z"/>' + ''.join(f'<g filter="url(#q)">{ast(*t)}</g>' for t in ((-52, -10, 30), (-78, -36, 24), (-104, -62, 17))) + '</g>'

if will('front'):
    box = (L, 600, R - L, 200); b = P.leer(round(box[3] * S), round(box[2] * S))
    P.blatt(b, P.polymaske(flaeche([(-1300, 744), (-1040, 756), (-820, 738), (-640, 754), (-430, 744), (-240, 756), (-90, 740), (80, 750), (260, 742), (520, 752), (700, 736), (900, 752), (1120, 740), (1300, 750)], box), box, S, 1.2, 7), '#7d8a76', S, 7, riss=5, k=.05)
    for x, y, h, i in ((-690, 772, 128, 0), (-738, 776, 92, 1), (-644, 776, 76, 1), (-1000, 776, 130, 0), (-1070, 776, 96, 1), (-1180, 776, 140, 1), (-164, 776, 86, 1), (-120, 774, 122, 0), (104, 778, 70, 1), (664, 776, 108, 1), (712, 774, 148, 0), (764, 778, 92, 1), (930, 776, 120, 1), (990, 776, 150, 0), (1160, 776, 110, 1)):
        teil(b, tanne(x, y, h, i), box, S, int(abs(x)))
    speichern(b, 'front', box, 62)

if will('board'):
    box = (L, 750, R - L, 152); h, w = round(box[3] * S), round(box[2] * S); b = P.leer(h, w)
    m = P.polymaske([(L - 20, 766), (R + 20, 766), (R + 20, 920), (L - 20, 920)], box, S)
    P.blatt(b, m, '#dcb27e', S, 15, k=.022, f=.03, sch=(0, -4, 6, .4))
    welle = ''.join(f'q6.5-10 13 0t13 0' for _ in range(100))
    teil(b, f'<path fill="#b98957" d="M{L} 767h2600v14H{L}Z"/><path d="M{L} 773.5{welle}" fill="none" stroke="#f0d3a8" stroke-width="2.600"/><path fill="#f0d3a8" d="M{L} 766h2600v2.500H{L}zm0 13.500h2600v2.500H{L}z"/>', box, S, 16, sch=(0, 4, 4, .3), k=0)
    P.webp(b, f'{AUS}/board.webp', 55)

if will('cloud'):
    d = 'M22 88 Q8 84 14 70 Q22 56 44 60 Q46 28 80 28 Q98 10 124 20 Q144 28 148 46 Q172 38 184 58 Q212 56 212 76 Q212 90 194 90Z'
    b = P.leer(240, 460); P.blatt(b, P.pfadmaske(d, (0, 0, 230, 120), 2, .5, 21), '#fdfcfa', 2, 21, k=.02, f=.032, sch=(4, 7, 6, .32)); P.webp(b, f'{AUS}/cloud.webp', 66)

if will('models'):
    s = 1.3
    for n, body in json.loads(subprocess.run(['node', '--input-type=module', '-e', "import { models } from './paper.mjs'; console.log(JSON.stringify(models))"], cwd=os.path.join(HIER, '..', '..', 'src', 'lib'), check=True, capture_output=True, text=True).stdout).items():
        P.webp(P.aufkleber(P.svg(body[body.index('>') + 1:body.rindex('</svg>')], (-14, -10, 242, 220), s), s, rand=6, sch=(4, 6, 5, .36), k=.02, farbe='#fdfaf2'), f'{AUS}/model-{n}.webp', 78)

if will('note'):
    # Angerissener Zettel für den Text: oben und links geschnitten, rechts und unten abgerissen, mit Klebestreifen
    s = 1.7; box = (0, 0, 560, 560); r = np.random.default_rng(12)
    rechts = [(526 + r.uniform(-9, 9), y) for y in range(40, 520, 26)]; unten = [(x, 524 + r.uniform(-8, 8) + 7 * np.sin(x / 60)) for x in range(520, 20, -26)]
    b = P.leer(round(560 * s), round(560 * s))
    P.blatt(b, P.polymaske([(24, 34), (536, 26)] + rechts + unten + [(20, 520)], box, s, 1.8, 41), '#f4eee0', s, 41, riss=9, k=.022, f=.026, kern='#fffefa', sch=(6, 11, 10, .42))
    P.blatt(b, P.polymaske([(212, 14), (340, 8), (337, 22), (342, 42), (215, 48), (218, 32)], box, s, .5, 42), '#dcb27e', s, 42, k=.012, f=.026, sch=(1, 3, 3, .3))
    P.webp(b, f'{AUS}/note.webp', 62)
