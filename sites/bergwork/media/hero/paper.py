"""Papierwerkzeug: macht aus flachen Formen Bastelpapier (Faser, Knitter, Risskante, Schnittkante, Schatten).
Alle Größen in Bühneneinheiten u (1 px bei 1440 x 900); S ist die Auflösung je u."""
import subprocess, numpy as np
from functools import lru_cache
from io import BytesIO
from PIL import Image
from scipy.ndimage import gaussian_filter as weich, distance_transform_edt as abstand
from scipy.interpolate import LinearNDInterpolator

N = 1536  # Kachel der Papierstruktur

def norm(a): a = a - a.mean(); return a / (a.std() + 1e-9)

@lru_cache(None)
def faser(seed=1):
    """Filzige Papierfaser, von oben links beleuchtet; kachelbar, Mittel 0, Streuung 1."""
    r = np.random.default_rng(seed)
    h = (norm(weich(r.normal(size=(N, N)), (1.2, 2.0), mode='wrap')) + .9 * norm(weich(r.normal(size=(N, N)), (2.4, 1.7), mode='wrap'))
         + .8 * norm(weich(r.normal(size=(N, N)), (4.5, 5.5), mode='wrap')))
    licht = (np.roll(h, 1, 0) - np.roll(h, -1, 0)) + .7 * (np.roll(h, 1, 1) - np.roll(h, -1, 1))
    return (norm(-licht) + .35 * norm(r.normal(size=(N, N)))).astype('f4')

@lru_cache(None)
def fleck(seed=2, s=26):
    r = np.random.default_rng(seed)
    return norm(weich(r.normal(size=(N, N)), s, mode='wrap')).astype('f4')

@lru_cache(None)
def knitter(seed=3, dichte=130):
    """Zerknülltes Blatt: ebene Facetten mit Knicken, kachelbar."""
    r = np.random.default_rng(seed); aus = np.zeros((N, N), 'f4')
    yy, xx = np.mgrid[0:N:2, 0:N:2]
    for n, w in ((dichte, 1.), (dichte * 5, .5)):
        p = r.uniform(0, N, (n, 2)); z = r.normal(size=n) * N / n ** .5
        q = np.concatenate([p + (a * N, b * N) for a in (-1, 0, 1) for b in (-1, 0, 1)]); zz = np.tile(z, 9)
        k = ((q > -N * .35) & (q < N * 1.35)).all(1)
        h = LinearNDInterpolator(q[k], zz[k])(yy, xx).astype('f4')
        gy, gx = np.gradient(h); l = np.clip(norm(gy * .8 + gx * .6), -2.2, 2.2)
        aus += w * weich(np.kron(l, np.ones((2, 2), 'f4')), 1.1, mode='wrap')
    return norm(aus)

def kachel(t, h, w, dy=0, dx=0):
    return np.take(np.take(t, (np.arange(h) + dy) % N, 0), (np.arange(w) + dx) % N, 1)

def struktur(rgb, seed=0, f=.03, k=.03, m=.018):
    """Papierstruktur auf ein RGB-Bild (0..1) legen."""
    h, w = rgb.shape[:2]; r = np.random.default_rng(seed + 77); o = r.integers(0, N, 6)
    t = 1 + f * kachel(faser(), h, w, o[0], o[1]) + k * kachel(knitter(), h, w, o[2], o[3]) + m * kachel(fleck(), h, w, o[4], o[5])
    return rgb * t[..., None]

def hexrgb(s): return np.array([int(s[i:i + 2], 16) for i in (1, 3, 5)], 'f4') / 255

def svg(body, box, S):
    """SVG-Text rastern -> RGBA 0..1 (nicht vormultipliziert)."""
    x, y, w, h = box
    q = f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="{x} {y} {w} {h}" width="{w}" height="{h}">{body}</svg>'
    p = subprocess.run(['rsvg-convert', '--unlimited', '-w', str(round(w * S)), '-h', str(round(h * S))], input=q.encode(), stdout=subprocess.PIPE, check=True).stdout
    return np.asarray(Image.open(BytesIO(p)).convert('RGBA'), 'f4') / 255

def leer(h, w): return np.zeros((h, w, 4), 'f4')

def ueber(unten, rgb, a):
    """rgb mit Deckung a über ein RGBA-Bild legen."""
    b = unten[..., 3]; n = a + b * (1 - a); d = np.maximum(n, 1e-6)[..., None]
    unten[..., :3] = (rgb * a[..., None] + unten[..., :3] * (b * (1 - a))[..., None]) / d; unten[..., 3] = n
    return unten

def schatten(bild, maske, S, dx=5, dy=8, r=7, st=.34, farbe='#2b1712'):
    m = weich(maske, r * S); m = np.roll(np.roll(m, round(dy * S), 0), round(dx * S), 1)
    if dy > 0: m[:round(dy * S)] = 0
    if dx > 0: m[:, :round(dx * S)] = m[:, round(dx * S)][:, None]
    return ueber(bild, hexrgb(farbe)[None, None] * np.ones((*maske.shape, 3), 'f4'), m * st)

def kante(maske, S, b=1.1):
    """Schnittkante: Licht oben links, Schatten unten rechts."""
    d = max(1, round(b * S)); hell = np.clip(maske - np.roll(np.roll(maske, d, 0), d, 1), 0, 1); dunkel = np.clip(maske - np.roll(np.roll(maske, -d, 0), -d, 1), 0, 1)
    return weich(hell, .5), weich(dunkel, .5)

def blatt(bild, maske, farbe, S, seed=0, riss=0, sch=(4, 7, 7, .36), k=.05, f=.032, kern='#fbf5e8', verlauf=None):
    """Ein Bogen Papier auf bild legen. riss: Breite des weißen, gerissenen Randes in u (0 = geschnitten)."""
    h, w = maske.shape; r = np.random.default_rng(seed)
    if sch: schatten(bild, maske, S, *sch)
    rgb = np.ones((h, w, 3), 'f4') * hexrgb(farbe)
    if verlauf is not None: rgb = rgb * verlauf[..., None]
    rgb = struktur(rgb, seed, f=f, k=k)
    if riss:
        o = r.integers(0, N, 4); d = abstand(maske > .5) / S
        rau = kachel(fleck(5, 15), h, w, o[0], o[1]) * .42 + kachel(fleck(6, 4), h, w, o[2], o[3]) * .2 + kachel(fleck(7, 1.4), h, w, o[1], o[2]) * .1
        breite = riss * np.clip(1 + rau, .22, 2.2)
        farb = np.clip((d - breite) * S * .8 + .5, 0, 1)
        saum = struktur(np.ones((h, w, 3), 'f4') * hexrgb(kern), seed + 5, f=.045, k=.0, m=.01) * (1 - .10 * np.clip(d / (breite + .01), 0, 1))[..., None]
        s2 = np.clip(np.exp(-np.maximum(d - breite, 0) / 1.6), 0, 1) * .16  # die Farbschicht liegt hoch
        rgb = saum * (1 - farb[..., None]) + rgb * (1 + s2 * .6)[..., None] * farb[..., None]
    hell, dunkel = kante(maske, S, .8 if riss else 1.2)
    rgb = rgb * (1 + .16 * hell - .22 * dunkel)[..., None]
    return ueber(bild, np.clip(rgb, 0, 1), maske)

def polymaske(punkte, box, S, rau=0, seed=0):
    """Maske aus Punkten; rau franst den Rand in u aus."""
    d = 'M' + ' '.join(f'{x:.1f} {y:.1f}' for x, y in punkte) + 'Z'
    return pfadmaske(d, box, S, rau, seed)

def pfadmaske(d, box, S, rau=0, seed=0):
    m = svg(f'<path fill="#fff" d="{d}"/>', box, S)[..., 3]
    if rau:
        r = np.random.default_rng(seed + 9); h, w = m.shape; o = r.integers(0, N, 6)
        s = (abstand(m > .5) - abstand(m <= .5)) / S
        s = s + rau * (kachel(fleck(5, 15), h, w, o[0], o[1]) * .9 + kachel(fleck(6, 4), h, w, o[2], o[3]) * .45 + kachel(fleck(7, 1.4), h, w, o[4], o[5]) * .16)
        m = np.clip(s * S * .8 + .5, 0, 1).astype('f4')
    return m

def aufkleber(rgba, S, rand=8, seed=0, sch=(6, 10, 9, .42), f=.032, k=.03, farbe='#fff6e4'):
    """Figur mit cremefarbenem Schnittrand, Papierstruktur je Farbfläche und weichem Schatten."""
    a = rgba[..., 3]; h, w = a.shape; aus = leer(h, w)
    d = abstand(a < .5) / S; m = np.clip((rand - weich(d, 1.2 * S)) * S * .6 + .5, 0, 1)
    if sch: schatten(aus, m, S, *sch)
    grund = struktur(np.ones((h, w, 3), 'f4') * hexrgb(farbe), seed, f=f, k=.008)
    hell, dunkel = kante(m, S, 1.3); grund = grund * (1 + .1 * hell - .24 * dunkel)[..., None]
    ueber(aus, np.clip(grund, 0, 1), m)
    # kurzer Schatten der bedruckten Lage auf dem Rand
    schatten(aus, a, S, 1, 1.6, 1.4, .28)
    rgb = rgba[..., :3]; klasse = (np.round(rgb[..., 0] * 5) * 36 + np.round(rgb[..., 1] * 5) * 6 + np.round(rgb[..., 2] * 5)).astype(int)
    kn = np.zeros((h, w), 'f4')
    for c in np.unique(klasse[::4, ::4]):
        o = np.random.default_rng(int(c) + seed).integers(0, N, 2); s = klasse == c; kn[s] = kachel(knitter(3, 130), h, w, *o)[s]
    t = 1 + f * kachel(faser(), h, w, 40 + seed, 90) + k * weich(kn, .7) + .02 * kachel(fleck(), h, w)
    aus3 = np.clip(rgb * t[..., None] + .012 * kachel(faser(), h, w, 5, 7)[..., None], 0, 1)
    aus[..., :3] = aus3 * a[..., None] + aus[..., :3] * (1 - a[..., None]); aus[..., 3] = np.maximum(aus[..., 3], a)
    return aus

def bildchen(rgba): return Image.fromarray((np.clip(rgba, 0, 1) * 255 + .5).astype('u1'), 'RGBA')
def webp(rgba, pfad, q=78, faktor=1):
    b = bildchen(rgba)
    if faktor != 1: b = b.resize((round(b.width * faktor), round(b.height * faktor)), Image.LANCZOS)
    b.save(pfad, 'WEBP', quality=q, alpha_quality=80, method=6)
