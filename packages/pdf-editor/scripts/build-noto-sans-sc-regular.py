"""Build Fernwork's static Noto Sans SC Regular fallback deterministically.

Requires the task-local environment created with:
  python -m venv .audit-tools/font-build-venv
  .audit-tools/font-build-venv/Scripts/python -m pip install fonttools==4.59.2
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import fontTools
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets/fallback-fonts/NotoSansSC-Variable.ttf"
OUTPUT = ROOT / "assets/fallback-fonts/NotoSansSC-Regular.ttf"
FONTTOOLS_VERSION = "4.59.2"
SOURCE_SHA256 = "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da"
OUTPUT_SHA256 = "95bb5d849be021fc655a3feed76e2ba1a7b5bc56ba8664f997724943cbeaee05"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def set_name(font: TTFont, name_id: int, value: str) -> None:
    names = font["name"]
    for record in names.names:
        if record.nameID == name_id:
            names.setName(value, name_id, record.platformID, record.platEncID, record.langID)


def main() -> None:
    if fontTools.__version__ != FONTTOOLS_VERSION:
        raise RuntimeError(f"fontTools {FONTTOOLS_VERSION} required, found {fontTools.__version__}")
    actual_source = sha256(SOURCE)
    if actual_source != SOURCE_SHA256:
        raise RuntimeError(f"source hash mismatch: {actual_source}")

    font = TTFont(SOURCE, recalcTimestamp=False)
    instantiateVariableFont(font, {"wght": 400}, inplace=True, optimize=True)

    # Use genuine static-face metadata. This does not synthesize outlines or relabel
    # a Thin face: the variable outlines are instantiated at the wght=400 location.
    for name_id, value in {
        1: "Noto Sans SC",
        2: "Regular",
        4: "Noto Sans SC Regular",
        6: "NotoSansSC-Regular",
        16: "Noto Sans SC",
        17: "Regular",
    }.items():
        set_name(font, name_id, value)
    font["OS/2"].usWeightClass = 400
    font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~0x21) | 0x40
    font["head"].macStyle &= ~0x3

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    font.save(OUTPUT, reorderTables=False)
    actual_output = sha256(OUTPUT)
    if OUTPUT_SHA256 and actual_output != OUTPUT_SHA256:
        raise RuntimeError(f"output hash mismatch: {actual_output}")
    print(f"source_sha256={actual_source}")
    print(f"output_sha256={actual_output}")
    print(f"output={OUTPUT}")


if __name__ == "__main__":
    main()
