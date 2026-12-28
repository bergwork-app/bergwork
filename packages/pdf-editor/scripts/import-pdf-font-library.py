#!/usr/bin/env python3
"""Import the self-hosted PDF editor font library.

The nine original families are retained byte-for-byte because exported PDF
frames identify those programs by SHA-256.  The expansion is fetched from
pinned upstream revisions, and variable fonts are instanced to static 400 and
700 faces without subsetting or dropping glyphs.  The script writes the runtime
catalogue, including hashes, from the files that are actually shipped.

Requires Python 3.11+ and fontTools.  Run from the repository root:

    python3 scripts/import-pdf-font-library.py
"""

from __future__ import annotations

import hashlib
import io
import json
import sys
import tarfile
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont, newTable
from fontTools.varLib.instancer import instantiateVariableFont


ROOT = Path(__file__).resolve().parents[1]
FONT_DIR = ROOT / "assets/fallback-fonts/latin"
CATALOGUE = ROOT / "src/pdf-editor/interaction/bundled-font-catalogue.json"
GOOGLE_REVISION = "9710da1eacb3be272583c3224dcb70f9da6eadbb"
GOOGLE_RAW = f"https://raw.githubusercontent.com/google/fonts/{GOOGLE_REVISION}/"
GERMAN_SAMPLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 äöüÄÖÜß€„“"
REFRESH = "--refresh" in sys.argv[1:]


def face(file: str, weight: int, style: str) -> dict:
    return {"file": file, "weight": str(weight), "style": style}


def licence(spdx: str, file: str, url: str) -> dict:
    return {"spdx": spdx, "file": file, "url": url}


def family(id: str, label: str, category: str, faces: list[dict], license: dict,
           *, aliases: list[str] | None = None, fits: list[dict] | None = None,
           like: list[dict] | None = None, infer_weight_from_width: bool = False,
           source: dict | None = None) -> dict:
    entry = {
        "id": id, "label": label, "family": label, "category": category,
        "aliases": aliases or [], "fits": fits or [], "like": like or [],
        "license": license, "faces": faces,
    }
    if infer_weight_from_width:
        entry["inferWeightFromWidth"] = True
    if source:
        entry["source"] = source
    return entry


def match(label: str, aliases: list[str], reason: str) -> dict:
    return {"label": label, "aliases": aliases, "reason": reason}


OFL_URL = "https://openfontlicense.org/open-font-license-official-text/"
GUST_URL = "https://www.gust.org.pl/projects/e-foundry/licenses/GUST-FONT-LICENSE.txt"


# The original nine entries are intentionally local: changing their bytes
# would make old Fernwork subset frames impossible to prove and re-edit.  All
# added entries below have a pinned import source.
FAMILIES = [
    family("carlito", "Carlito", "sans", [face("Carlito-Regular.ttf", 400, "normal"), face("Carlito-Bold.ttf", 700, "normal"), face("Carlito-Italic.ttf", 400, "italic"), face("Carlito-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-CARLITO.txt", OFL_URL), aliases=["carlito"], fits=[match("Calibri", ["calibri*"], "Carlito uses Calibri-compatible advances")]),
    family("caladea", "Caladea", "serif", [face("Caladea-Regular.ttf", 400, "normal"), face("Caladea-Bold.ttf", 700, "normal"), face("Caladea-Italic.ttf", 400, "italic"), face("Caladea-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-CALADEA.txt", OFL_URL), aliases=["caladea"], fits=[match("Cambria", ["cambria*"], "Caladea uses Cambria-compatible advances")]),
    family("liberation-sans", "Liberation Sans", "sans", [face("LiberationSans-Regular.ttf", 400, "normal"), face("LiberationSans-Bold.ttf", 700, "normal"), face("LiberationSans-Italic.ttf", 400, "italic"), face("LiberationSans-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-LIBERATION.txt", OFL_URL), aliases=["liberationsans"], fits=[match("Arial", ["arial", "arialmt", "arialps*", "arimo*", "nimbussan*", "texgyreheros*"], "Liberation Sans uses Arial-compatible advances")], like=[match("Helvetica", ["helvetica"], "similar neo-grotesque proportions")]),
    family("liberation-serif", "Liberation Serif", "serif", [face("LiberationSerif-Regular.ttf", 400, "normal"), face("LiberationSerif-Bold.ttf", 700, "normal"), face("LiberationSerif-Italic.ttf", 400, "italic"), face("LiberationSerif-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-LIBERATION.txt", OFL_URL), aliases=["liberationserif"], fits=[match("Times New Roman", ["timesnewroman*", "tinos*", "nimbusrom*", "texgyretermes*"], "Liberation Serif uses Times New Roman-compatible advances")], like=[match("Times", ["times", "timesroman"], "similar transitional serif design")]),
    family("liberation-mono", "Liberation Mono", "mono", [face("LiberationMono-Regular.ttf", 400, "normal"), face("LiberationMono-Bold.ttf", 700, "normal"), face("LiberationMono-Italic.ttf", 400, "italic"), face("LiberationMono-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-LIBERATION.txt", OFL_URL), aliases=["liberationmono"], fits=[match("Courier New", ["couriernew*", "cousine*", "nimbusmon*", "texgyrecursor*"], "Liberation Mono uses Courier New-compatible advances")], like=[match("Courier", ["courier"], "similar fixed-pitch design")]),
    family("dejavu-sans", "DejaVu Sans", "sans", [face("DejaVuSans.ttf", 400, "normal"), face("DejaVuSans-Bold.ttf", 700, "normal"), face("DejaVuSans-Oblique.ttf", 400, "italic"), face("DejaVuSans-BoldOblique.ttf", 700, "italic")], licence("LicenseRef-DejaVu", "LICENSE-DEJAVU.txt", "https://dejavu-fonts.github.io/License.html"), aliases=["dejavusans", "bitstreamverasans"], like=[match("Verdana", ["verdana*"], "similar screen-oriented humanist sans"), match("Tahoma", ["tahoma*"], "similar screen-oriented humanist sans")]),
    family("roboto", "Roboto", "sans", [face("Roboto-Regular.ttf", 400, "normal"), face("Roboto-Bold.ttf", 700, "normal"), face("Roboto-Italic.ttf", 400, "italic"), face("Roboto-BoldItalic.ttf", 700, "italic")], licence("Apache-2.0", "LICENSE-ROBOTO.txt", "https://www.apache.org/licenses/LICENSE-2.0"), aliases=["roboto"], infer_weight_from_width=True),
    family("lato", "Lato", "sans", [face("Lato-Regular.ttf", 400, "normal"), face("Lato-Bold.ttf", 700, "normal"), face("Lato-Italic.ttf", 400, "italic"), face("Lato-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-LATO.txt", OFL_URL), aliases=["lato"]),
    family("open-sans", "Open Sans", "sans", [face("OpenSans-Regular.ttf", 400, "normal"), face("OpenSans-Bold.ttf", 700, "normal"), face("OpenSans-Italic.ttf", 400, "italic"), face("OpenSans-BoldItalic.ttf", 700, "italic")], licence("Apache-2.0", "LICENSE-OPEN-SANS.txt", "https://www.apache.org/licenses/LICENSE-2.0"), aliases=["opensans"]),
]


def google(id: str, label: str, category: str, directory: str, upright: str,
           italic: str | None = None, *, static: dict | None = None,
           weights: tuple[int, ...] = (400, 700), aliases: list[str] | None = None,
           fits: list[dict] | None = None, like: list[dict] | None = None,
           license_spdx: str = "OFL-1.1", upstream_license: str = "OFL.txt") -> dict:
    license_file = f"LICENSE-{id.upper()}.txt"
    if static:
        faces = [face(output, weight, style) for output, (weight, style, _) in static.items()]
    else:
        faces = []
        stem = label.replace(" ", "")
        for weight in weights:
            faces.append(face(f"{stem}-{'Bold' if weight == 700 else 'Regular'}.ttf", weight, "normal"))
            if italic:
                faces.append(face(f"{stem}-{'BoldItalic' if weight == 700 else 'Italic'}.ttf", weight, "italic"))
    license_url = "https://www.apache.org/licenses/LICENSE-2.0" if license_spdx == "Apache-2.0" else OFL_URL
    return family(id, label, category, faces, licence(license_spdx, license_file, license_url),
                  aliases=aliases or [], fits=fits, like=like, source={
                      "type": "google", "directory": directory, "upright": upright,
                      **({"italic": italic} if italic else {}),
                      **({"static": static} if static else {}), "revision": GOOGLE_REVISION,
                      "licenseFile": upstream_license,
                  })


FAMILIES += [
    google("gelasio", "Gelasio", "serif", "ofl/gelasio", "Gelasio[wght].ttf", "Gelasio-Italic[wght].ttf", aliases=["gelasio"], fits=[match("Georgia", ["georgia*"], "Gelasio was designed with Georgia-compatible advances")]),
    google("comic-neue", "Comic Neue", "handwriting", "ofl/comicneue", "ComicNeue-Regular.ttf", static={"ComicNeue-Regular.ttf": (400, "normal", "ComicNeue-Regular.ttf"), "ComicNeue-Bold.ttf": (700, "normal", "ComicNeue-Bold.ttf"), "ComicNeue-Italic.ttf": (400, "italic", "ComicNeue-Italic.ttf"), "ComicNeue-BoldItalic.ttf": (700, "italic", "ComicNeue-BoldItalic.ttf")}, aliases=["comicneue"], like=[match("Comic Sans", ["comicsans*"], "similar casual handwritten design")]),
    google("eb-garamond", "EB Garamond", "serif", "ofl/ebgaramond", "EBGaramond[wght].ttf", "EBGaramond-Italic[wght].ttf", aliases=["ebgaramond"], like=[match("Garamond", ["garamond*", "adobegaramond*", "agaramond*"], "open Garamond revival")]),
    google("jost", "Jost", "sans", "ofl/jost", "Jost[wght].ttf", "Jost-Italic[wght].ttf", aliases=["jost"], like=[match("Futura", ["futura*"], "similar geometric sans design")]),
    google("inter", "Inter", "sans", "ofl/inter", "Inter[opsz,wght].ttf", "Inter-Italic[opsz,wght].ttf", aliases=["inter"], like=[match("Helvetica Neue", ["helveticaneue*"], "similar modern neo-grotesque design")]),
    google("montserrat", "Montserrat", "sans", "ofl/montserrat", "Montserrat[wght].ttf", "Montserrat-Italic[wght].ttf", aliases=["montserrat"], like=[match("Gotham", ["gotham*"], "similar geometric sans design"), match("Proxima Nova", ["proximanova*"], "similar geometric sans design")]),
    google("poppins", "Poppins", "sans", "ofl/poppins", "Poppins-Regular.ttf", static={"Poppins-Regular.ttf": (400, "normal", "Poppins-Regular.ttf"), "Poppins-Bold.ttf": (700, "normal", "Poppins-Bold.ttf"), "Poppins-Italic.ttf": (400, "italic", "Poppins-Italic.ttf"), "Poppins-BoldItalic.ttf": (700, "italic", "Poppins-BoldItalic.ttf")}, aliases=["poppins"]),
    google("noto-sans", "Noto Sans", "sans", "ofl/notosans", "NotoSans[wdth,wght].ttf", "NotoSans-Italic[wdth,wght].ttf", aliases=["notosans"]),
    google("noto-serif", "Noto Serif", "serif", "ofl/notoserif", "NotoSerif[wdth,wght].ttf", "NotoSerif-Italic[wdth,wght].ttf", aliases=["notoserif"]),
    google("source-sans-3", "Source Sans 3", "sans", "ofl/sourcesans3", "SourceSans3[wght].ttf", "SourceSans3-Italic[wght].ttf", aliases=["sourcesans3", "sourcesanspro"], like=[match("Myriad", ["myriad*"], "similar Adobe humanist sans design")]),
    google("source-serif-4", "Source Serif 4", "serif", "ofl/sourceserif4", "SourceSerif4[opsz,wght].ttf", "SourceSerif4-Italic[opsz,wght].ttf", aliases=["sourceserif4", "sourceserifpro"]),
    google("raleway", "Raleway", "sans", "ofl/raleway", "Raleway[wght].ttf", "Raleway-Italic[wght].ttf", aliases=["raleway"]),
    google("nunito-sans", "Nunito Sans", "sans", "ofl/nunitosans", "NunitoSans[YTLC,opsz,wdth,wght].ttf", "NunitoSans-Italic[YTLC,opsz,wdth,wght].ttf", aliases=["nunitosans"], like=[match("Avenir", ["avenir*"], "similar rounded humanist sans design")]),
    google("work-sans", "Work Sans", "sans", "ofl/worksans", "WorkSans[wght].ttf", "WorkSans-Italic[wght].ttf", aliases=["worksans"]),
    google("fira-sans", "Fira Sans", "sans", "ofl/firasans", "FiraSans-Regular.ttf", static={"FiraSans-Regular.ttf": (400, "normal", "FiraSans-Regular.ttf"), "FiraSans-Bold.ttf": (700, "normal", "FiraSans-Bold.ttf"), "FiraSans-Italic.ttf": (400, "italic", "FiraSans-Italic.ttf"), "FiraSans-BoldItalic.ttf": (700, "italic", "FiraSans-BoldItalic.ttf")}, aliases=["firasans"], like=[match("Gill Sans", ["gillsans*"], "similar humanist sans design")]),
    google("pt-sans", "PT Sans", "sans", "ofl/ptsans", "PT_Sans-Web-Regular.ttf", static={"PTSans-Regular.ttf": (400, "normal", "PT_Sans-Web-Regular.ttf"), "PTSans-Bold.ttf": (700, "normal", "PT_Sans-Web-Bold.ttf"), "PTSans-Italic.ttf": (400, "italic", "PT_Sans-Web-Italic.ttf"), "PTSans-BoldItalic.ttf": (700, "italic", "PT_Sans-Web-BoldItalic.ttf")}, aliases=["ptsans"]),
    google("pt-serif", "PT Serif", "serif", "ofl/ptserif", "PT_Serif-Web-Regular.ttf", static={"PTSerif-Regular.ttf": (400, "normal", "PT_Serif-Web-Regular.ttf"), "PTSerif-Bold.ttf": (700, "normal", "PT_Serif-Web-Bold.ttf"), "PTSerif-Italic.ttf": (400, "italic", "PT_Serif-Web-Italic.ttf"), "PTSerif-BoldItalic.ttf": (700, "italic", "PT_Serif-Web-BoldItalic.ttf")}, aliases=["ptserif"]),
    google("merriweather", "Merriweather", "serif", "ofl/merriweather", "Merriweather[opsz,wdth,wght].ttf", "Merriweather-Italic[opsz,wdth,wght].ttf", aliases=["merriweather"]),
    google("playfair-display", "Playfair Display", "display", "ofl/playfairdisplay", "PlayfairDisplay[wght].ttf", "PlayfairDisplay-Italic[wght].ttf", aliases=["playfairdisplay"], like=[match("Didot", ["didot*"], "similar high-contrast display serif"), match("Bodoni", ["bodoni*"], "similar high-contrast display serif")]),
    google("lora", "Lora", "serif", "ofl/lora", "Lora[wght].ttf", "Lora-Italic[wght].ttf", aliases=["lora"]),
    google("libre-baskerville", "Libre Baskerville", "serif", "ofl/librebaskerville", "LibreBaskerville[wght].ttf", "LibreBaskerville-Italic[wght].ttf", aliases=["librebaskerville"], like=[match("Baskerville", ["baskerville*"], "open Baskerville revival")]),
    google("libre-franklin", "Libre Franklin", "sans", "ofl/librefranklin", "LibreFranklin[wght].ttf", "LibreFranklin-Italic[wght].ttf", aliases=["librefranklin"], like=[match("Franklin Gothic", ["franklingothic*"], "open Franklin Gothic revival")]),
    google("crimson-pro", "Crimson Pro", "serif", "ofl/crimsonpro", "CrimsonPro[wght].ttf", "CrimsonPro-Italic[wght].ttf", aliases=["crimsonpro"], like=[match("Minion", ["minion*"], "similar old-style book serif")]),
    google("cormorant-garamond", "Cormorant Garamond", "display", "ofl/cormorantgaramond", "CormorantGaramond[wght].ttf", "CormorantGaramond-Italic[wght].ttf", aliases=["cormorantgaramond"]),
    google("oswald", "Oswald", "display", "ofl/oswald", "Oswald[wght].ttf", weights=(400, 700), aliases=["oswald"]),
    google("bebas-neue", "Bebas Neue", "display", "ofl/bebasneue", "BebasNeue-Regular.ttf", static={"BebasNeue-Regular.ttf": (400, "normal", "BebasNeue-Regular.ttf")}, aliases=["bebasneue"]),
    google("archivo", "Archivo", "sans", "ofl/archivo", "Archivo[wdth,wght].ttf", "Archivo-Italic[wdth,wght].ttf", aliases=["archivo"]),
    google("ibm-plex-sans", "IBM Plex Sans", "sans", "ofl/ibmplexsans", "IBMPlexSans[wdth,wght].ttf", "IBMPlexSans-Italic[wdth,wght].ttf", aliases=["ibmplexsans"]),
    google("ibm-plex-serif", "IBM Plex Serif", "serif", "ofl/ibmplexserif", "IBMPlexSerif-Regular.ttf", static={"IBMPlexSerif-Regular.ttf": (400, "normal", "IBMPlexSerif-Regular.ttf"), "IBMPlexSerif-Bold.ttf": (700, "normal", "IBMPlexSerif-Bold.ttf"), "IBMPlexSerif-Italic.ttf": (400, "italic", "IBMPlexSerif-Italic.ttf"), "IBMPlexSerif-BoldItalic.ttf": (700, "italic", "IBMPlexSerif-BoldItalic.ttf")}, aliases=["ibmplexserif"]),
    google("ibm-plex-mono", "IBM Plex Mono", "mono", "ofl/ibmplexmono", "IBMPlexMono-Regular.ttf", static={"IBMPlexMono-Regular.ttf": (400, "normal", "IBMPlexMono-Regular.ttf"), "IBMPlexMono-Bold.ttf": (700, "normal", "IBMPlexMono-Bold.ttf"), "IBMPlexMono-Italic.ttf": (400, "italic", "IBMPlexMono-Italic.ttf"), "IBMPlexMono-BoldItalic.ttf": (700, "italic", "IBMPlexMono-BoldItalic.ttf")}, aliases=["ibmplexmono"]),
    google("source-code-pro", "Source Code Pro", "mono", "ofl/sourcecodepro", "SourceCodePro[wght].ttf", "SourceCodePro-Italic[wght].ttf", aliases=["sourcecodepro"], like=[match("Consolas", ["consolas*"], "similar coding monospace"), match("Lucida Console", ["lucidaconsole*"], "similar coding monospace")]),
    google("libertinus-serif", "Libertinus Serif", "serif", "ofl/libertinusserif", "LibertinusSerif-Regular.ttf", static={"LibertinusSerif-Regular.ttf": (400, "normal", "LibertinusSerif-Regular.ttf"), "LibertinusSerif-Bold.ttf": (700, "normal", "LibertinusSerif-Bold.ttf"), "LibertinusSerif-Italic.ttf": (400, "italic", "LibertinusSerif-Italic.ttf"), "LibertinusSerif-BoldItalic.ttf": (700, "italic", "LibertinusSerif-BoldItalic.ttf")}, aliases=["libertinusserif", "linuxlibertine"]),
    google("dancing-script", "Dancing Script", "handwriting", "ofl/dancingscript", "DancingScript[wght].ttf", weights=(400, 700), aliases=["dancingscript"]),
    google("caveat", "Caveat", "handwriting", "ofl/caveat", "Caveat[wght].ttf", weights=(400, 700), aliases=["caveat"]),
    google("cinzel", "Cinzel", "display", "ofl/cinzel", "Cinzel[wght].ttf", weights=(400, 700), aliases=["cinzel"], like=[match("Trajan", ["trajan*"], "similar classical Roman capitals")]),
    google("roboto-slab", "Roboto Slab", "serif", "apache/robotoslab", "RobotoSlab[wght].ttf", weights=(400, 700), aliases=["robotoslab"], like=[match("Rockwell", ["rockwell*"], "similar geometric slab serif")], license_spdx="Apache-2.0", upstream_license="LICENSE.txt"),
]


def special_family(id: str, label: str, category: str, faces: list[dict], license: dict,
                   source: dict, **kwargs) -> dict:
    return family(id, label, category, faces, license, source=source, **kwargs)


# Merriweather 4's multi-axis variable program takes several minutes per
# static face to compile in fontTools.  CTAN publishes the upstream project's
# complete static OpenType faces under the same OFL, so use that reproducible
# archive instead of weakening or subsetting the program.
_merriweather = next(entry for entry in FAMILIES if entry["id"] == "merriweather")
_merriweather["faces"] = [
    face("Merriweather-Regular.otf", 400, "normal"), face("Merriweather-Bold.otf", 700, "normal"),
    face("Merriweather-Italic.otf", 400, "italic"), face("Merriweather-BoldItalic.otf", 700, "italic"),
]
_merriweather["source"] = {
    "type": "ctan-merriweather", "url": "https://mirrors.ctan.org/fonts/merriweather.zip",
    "sha256": "bfc90c56bbd6b373c8e3c2f1c663c159a8bd72ff1282e5a0de182ae785e6b702",
}


FAMILIES += [
    special_family("liberation-sans-narrow", "Liberation Sans Narrow", "sans", [face("LiberationSansNarrow-Regular.ttf", 400, "normal"), face("LiberationSansNarrow-Bold.ttf", 700, "normal"), face("LiberationSansNarrow-Italic.ttf", 400, "italic"), face("LiberationSansNarrow-BoldItalic.ttf", 700, "italic")], licence("GPL-2.0-with-font-exception", "LICENSE-LIBERATION-SANS-NARROW.txt", "https://github.com/liberationfonts/liberation-sans-narrow"), {"type": "liberation-narrow", "url": "https://releases.pagure.org/liberation-fonts/liberation-fonts-ttf-1.07.4.tar.gz", "sha256": "61a7e2b6742a43c73e8762cdfeaf6dfcf9abdd2cfa0b099a9854d69bc4cfee5c"}, aliases=["liberationsansnarrow"], fits=[match("Arial Narrow", ["arialnarrow*"], "Liberation Sans Narrow uses Arial Narrow-compatible advances")]),
    special_family("selawik", "Selawik", "sans", [face("Selawik-Regular.ttf", 400, "normal"), face("Selawik-Bold.ttf", 700, "normal")], licence("OFL-1.1", "LICENSE-SELAWIK.txt", "https://github.com/microsoft/Selawik"), {"type": "selawik", "revision": "69b880c07fb8bc14a043aaa3d09b6e9a7912025d"}, aliases=["selawik"], fits=[match("Segoe UI", ["segoeui*"], "Selawik uses Segoe UI-compatible advances")]),
]


for id, label, stem, category, aliases, likes in [
    ("tex-gyre-pagella", "TeX Gyre Pagella", "texgyrepagella", "serif", ["texgyrepagella"], [match("Palatino / Book Antiqua", ["palatino*", "bookantiqua*", "palladio*"], "similar old-style serif design")]),
    ("tex-gyre-adventor", "TeX Gyre Adventor", "texgyreadventor", "sans", ["texgyreadventor"], [match("Century Gothic / Avant Garde", ["centurygothic*", "avantgarde*"], "similar geometric sans design")]),
    ("tex-gyre-bonum", "TeX Gyre Bonum", "texgyrebonum", "serif", ["texgyrebonum"], [match("Bookman", ["bookman*"], "similar soft old-style serif design")]),
]:
    FAMILIES.append(special_family(id, label, category, [face(f"{stem}-regular.otf", 400, "normal"), face(f"{stem}-bold.otf", 700, "normal"), face(f"{stem}-italic.otf", 400, "italic"), face(f"{stem}-bolditalic.otf", 700, "italic")], licence("GUST-Font-License-1.0", f"LICENSE-{id.upper()}.txt", GUST_URL), {"type": "tex-gyre", "stem": stem, "url": "https://mirrors.ctan.org/fonts/tex-gyre.zip", "sha256": "1773c470f9e388e087b68e3426e115af2cd236845a7e05ceb25b2a503409a7a3"}, aliases=aliases, like=likes))


# The fonts of TeX documents, which name them cmr10, cmbx12, SFRM1095, ecti1000, LMRoman10 … The upstream name is reserved
# (OFL 1.1), and these are converted outlines, hence the names.
for id, label, category, aliases, upstream in [
    ("tex-modern-serif", "TeX Modern Serif", "serif", ["cmr*", "cmbx*", "cmb1*", "cmti*", "cmsl*", "cmcsc*", "cmbxti*", "cmbxsl*", "cmu serif*", "cmunrm", "cmunbx", "cmunti", "cmunbi", "sfrm*", "sfbx*", "sfrb*", "sfti*", "sfsl*", "sfbi*", "sfcc*", "ecrm*", "ecbx*", "ecti*", "ecsl*", "lmroman*"], ["cmunrm", "cmunbx", "cmunti", "cmunbi"]),
    ("tex-modern-sans", "TeX Modern Sans", "sans", ["cmss*", "cmssbx*", "cmssi*", "cmu sans*", "cmunss", "cmunsx", "sfss*", "sfsx*", "sfsi*", "ecss*", "lmsans*"], ["cmunss", "cmunsx", "cmunsi", "cmunso"]),
    ("tex-modern-mono", "TeX Modern Mono", "mono", ["cmtt*", "cmitt*", "cmsltt*", "cmu typewriter*", "cmuntt", "sftt*", "ectt*", "lmmono*"], ["cmuntt", "cmuntb", "cmunit", "cmuntx"]),
]:
    stem = label.replace(" ", "")
    FAMILIES.append(special_family(id, label, category, [face(f"{stem}-Regular.ttf", 400, "normal"), face(f"{stem}-Bold.ttf", 700, "normal"), face(f"{stem}-Italic.ttf", 400, "italic"), face(f"{stem}-BoldItalic.ttf", 700, "italic")], licence("OFL-1.1", "LICENSE-TEX-MODERN.txt", OFL_URL), {"type": "tex-modern", "upstream": upstream, "url": "https://mirrors.ctan.org/fonts/cm-unicode.zip", "sha256": "9631fe99640da97875755db86cbb85fe99bd06526b65f0c42b4df266e1091af0"}, aliases=aliases))


def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Fernwork PDF font importer/1"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read()


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def licence_text(data: bytes) -> bytes:
    text = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    return ("\n".join(line.rstrip() for line in text.split("\n")).rstrip() + "\n").encode()


def google_bytes(directory: str, name: str) -> bytes:
    path = urllib.parse.quote(f"{directory}/{name}", safe="/")
    return download(GOOGLE_RAW + path)


def canonicalize_instance_names(font: TTFont, family_name: str, weight: int, style: str) -> None:
    """Give generated instances stable four-face names.

    Some variable fonts encode the axis instance in the family name (for
    example, ``EB Garamond Italic`` + ``Italic``). PDFium then sees a new
    family after embedding and cannot keep the edited object bound. Keep the
    library family fixed and express the face only through the subfamily.
    """
    subfamily = ("Bold " if weight == 700 else "") + ("Italic" if style == "italic" else "")
    subfamily = subfamily.strip() or "Regular"
    full_name = family_name if subfamily == "Regular" else f"{family_name} {subfamily}"
    postscript_family = "".join(char for char in family_name if char.isalnum())
    postscript_style = subfamily.replace(" ", "")
    values = {
        1: family_name,
        2: subfamily,
        4: full_name,
        6: f"{postscript_family}-{postscript_style}",
        16: family_name,
        17: subfamily,
    }
    names = font["name"]
    names.names = [record for record in names.names if record.nameID not in values]
    for name_id, value in values.items():
        names.setName(value, name_id, 0, 4, 0)
        names.setName(value, name_id, 1, 0, 0)
        names.setName(value, name_id, 3, 1, 0x409)


def static_font(data: bytes, family_name: str, weight: int, style: str) -> bytes:
    font = TTFont(io.BytesIO(data), recalcTimestamp=False)
    if "fvar" in font:
        axes = {axis.axisTag: (weight if axis.axisTag == "wght" else axis.defaultValue) for axis in font["fvar"].axes}
        font = instantiateVariableFont(
            font, axes, inplace=False, optimize=True, overlap=True, updateFontNames=True,
        )
        canonicalize_instance_names(font, family_name, weight, style)
    out = io.BytesIO()
    font.save(out, reorderTables=True)
    return out.getvalue()


def write_if_changed(path: Path, data: bytes) -> None:
    if not path.exists() or path.read_bytes() != data:
        path.write_bytes(data)


def import_google(entry: dict) -> None:
    source = entry["source"]
    write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(
        google_bytes(source["directory"], source.get("licenseFile", "OFL.txt")),
    ))
    if source.get("static"):
        for output, (_, _, upstream) in source["static"].items():
            write_if_changed(FONT_DIR / output, google_bytes(source["directory"], upstream))
        return
    programs = {"normal": google_bytes(source["directory"], source["upright"])}
    if source.get("italic"):
        programs["italic"] = google_bytes(source["directory"], source["italic"])
    for output in entry["faces"]:
        write_if_changed(
            FONT_DIR / output["file"],
            static_font(programs[output["style"]], entry["family"], int(output["weight"]), output["style"]),
        )


def import_liberation_narrow(entry: dict) -> None:
    source = entry["source"]
    archive = download(source["url"])
    if source["sha256"] and sha256(archive) != source["sha256"]:
        raise RuntimeError("Liberation Sans Narrow archive hash changed")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        members = {Path(member.name).name: member for member in tar.getmembers() if member.isfile()}
        write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(
            tar.extractfile(members["License.txt"]).read(),
        ))
        for output in entry["faces"]:
            write_if_changed(FONT_DIR / output["file"], tar.extractfile(members[output["file"]]).read())


def import_selawik(entry: dict) -> None:
    source = entry["source"]
    base = f"https://raw.githubusercontent.com/kiwix/kiwix-desktop/{source['revision']}/resources/fonts/Selawik/"
    write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(download(base + "LICENSE.txt")))
    write_if_changed(FONT_DIR / "Selawik-Regular.ttf", download(base + "selawk.ttf"))
    write_if_changed(FONT_DIR / "Selawik-Bold.ttf", download(base + "selawkb.ttf"))


def import_tex_gyre(entries: list[dict]) -> None:
    archive = download(entries[0]["source"]["url"])
    expected = entries[0]["source"].get("sha256")
    if expected and sha256(archive) != expected:
        raise RuntimeError("TeX Gyre archive hash changed")
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        license_data = bundle.read("tex-gyre/doc/GUST-FONT-LICENSE.txt")
        for entry in entries:
            write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(license_data))
            for output in entry["faces"]:
                write_if_changed(FONT_DIR / output["file"], bundle.read(f"tex-gyre/opentype/{output['file']}"))


def import_ctan_merriweather(entry: dict) -> None:
    source = entry["source"]
    archive = download(source["url"])
    if sha256(archive) != source["sha256"]:
        raise RuntimeError("Merriweather archive hash changed")
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        # CTAN calls the OFL text doc/OFL.txt in this package.
        license_name = next(name for name in bundle.namelist() if name.lower().endswith("/ofl.txt"))
        write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(bundle.read(license_name)))
        for output in entry["faces"]:
            write_if_changed(FONT_DIR / output["file"], bundle.read(f"merriweather/opentype/{output['file']}"))


def truetype_from_cff(data: bytes, family_name: str, weight: int, style: str) -> bytes:
    """The same outlines as quadratic TrueType curves (error at most half a unit), under another name.

    The editor embeds subsets and makes letters heavier in `glyf` outlines only.
    """
    font = TTFont(io.BytesIO(data), recalcTimestamp=False)
    order = font.getGlyphOrder()
    outlines = font.getGlyphSet()
    glyphs = {}
    for name in order:
        pen = TTGlyphPen(outlines)
        outlines[name].draw(Cu2QuPen(pen, 0.5, reverse_direction=True))
        glyphs[name] = pen.glyph()
    font["loca"] = newTable("loca")
    font["glyf"] = glyf = newTable("glyf")
    glyf.glyphOrder = order
    glyf.glyphs = glyphs
    for name in order:
        glyphs[name].recalcBounds(glyf)
    advances = font["hmtx"].metrics
    font["hmtx"].metrics = {name: (advances[name][0], getattr(glyphs[name], "xMin", 0) if glyphs[name].numberOfContours else 0) for name in order}
    maxp = font["maxp"]
    maxp.tableVersion = 0x00010000
    for field in ("maxTwilightPoints", "maxStorage", "maxFunctionDefs", "maxInstructionDefs", "maxStackElements",
                  "maxSizeOfInstructions", "maxPoints", "maxContours", "maxCompositePoints", "maxCompositeContours",
                  "maxComponentElements", "maxComponentDepth"):
        setattr(maxp, field, 0)
    maxp.maxZones = 1
    font["post"].formatType = 3.0
    for tag in ("CFF ", "VORG", "GPOS", "GSUB", "GDEF", "FFTM"):
        if tag in font:
            del font[tag]
    font.sfntVersion = "\x00\x01\x00\x00"
    canonicalize_instance_names(font, family_name, weight, style)
    out = io.BytesIO()
    font.save(out, reorderTables=True)
    return out.getvalue()


def import_tex_modern(entries: list[dict]) -> None:
    archive = download(entries[0]["source"]["url"])
    if sha256(archive) != entries[0]["source"]["sha256"]:
        raise RuntimeError("cm-unicode archive hash changed")
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        license_data = bundle.read("cm-unicode/doc/OFL.txt")
        for entry in entries:
            write_if_changed(FONT_DIR / entry["license"]["file"], licence_text(license_data))
            for output, upstream in zip(entry["faces"], entry["source"]["upstream"]):
                write_if_changed(FONT_DIR / output["file"], truetype_from_cff(
                    bundle.read(f"cm-unicode/fonts/otf/{upstream}.otf"), entry["family"], int(output["weight"]), output["style"]))


def font_metadata(path: Path) -> dict:
    data = path.read_bytes()
    font = TTFont(io.BytesIO(data), lazy=True)
    fs_type = int(font["OS/2"].fsType) if "OS/2" in font else 0
    cmap = font.getBestCmap() or {}
    missing = [char for char in GERMAN_SAMPLE if not char.isspace() and ord(char) not in cmap]
    return {"sha256": sha256(data), "bytes": len(data), "fsType": fs_type, "missingGerman": "".join(dict.fromkeys(missing))}


def is_there(entry: dict) -> bool:
    """Files that are there are kept; --refresh fetches them again."""
    return not REFRESH and (FONT_DIR / entry["license"]["file"]).exists() and all(
        (FONT_DIR / item["file"]).exists() for item in entry["faces"])


def main() -> None:
    FONT_DIR.mkdir(parents=True, exist_ok=True)
    for entry in FAMILIES:
        source_type = entry.get("source", {}).get("type")
        if source_type and is_there(entry):
            continue
        print(f"[font-library] {entry['label']}")
        if source_type == "google":
            import_google(entry)
        elif source_type == "liberation-narrow":
            import_liberation_narrow(entry)
        elif source_type == "selawik":
            import_selawik(entry)
        elif source_type == "ctan-merriweather":
            import_ctan_merriweather(entry)
    tex_entries = [entry for entry in FAMILIES if entry.get("source", {}).get("type") == "tex-gyre" and not is_there(entry)]
    if tex_entries:
        import_tex_gyre(tex_entries)
    modern_entries = [entry for entry in FAMILIES if entry.get("source", {}).get("type") == "tex-modern" and not is_there(entry)]
    if modern_entries:
        import_tex_modern(modern_entries)

    runtime = []
    for entry in sorted(FAMILIES, key=lambda item: item["label"].casefold()):
        clean = {key: value for key, value in entry.items() if key != "source"}
        clean["faces"] = [{**item, **font_metadata(FONT_DIR / item["file"])} for item in entry["faces"]]
        runtime.append(clean)
    if len(runtime) != 53:
        raise RuntimeError(f"expected 53 font families, found {len(runtime)}")
    CATALOGUE.write_text(json.dumps(runtime, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(item["bytes"] for entry in runtime for item in entry["faces"])
    print(f"[font-library] wrote {len(runtime)} families, {total / 1024 / 1024:.2f} MiB")


if __name__ == "__main__":
    main()
