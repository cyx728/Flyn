"""Rebuild home and sign-in fonts, or use --site for the catalogue pages."""
import argparse
import hashlib
import json
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
FONTS = ROOT / "assets/fonts"
SOURCES = ("index.html", "pages/verification.html", "scripts/account.js",
           "scripts/site-search.js", "scripts/daylight.js", "scripts/auth-client.js",
           "scripts/main.js", "scripts/home.js", "scripts/tilt.js",
           "scripts/countdowns.js", "css/home.css", "css/countdowns.css")
WEIGHTS = [(400, "55-Regular"), (500, "65-Medium"), (700, "85-Bold")]


def export(label, face, repertoire, site=False):
    font = TTFont(FONTS / f"AlibabaPuHuiTi-3-{face}.woff2", recalcTimestamp=False)
    available = repertoire.intersection(font.getBestCmap())
    options = subset.Options()
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.name_legacy = True
    sub = subset.Subsetter(options)
    sub.populate(unicodes=available)
    sub.subset(font)
    prefix = "site" if site else "home"
    stylesheet = "style.css" if site else "home.css" if label == "pins" else "entry-fonts.css"
    sheet = ROOT / "css" / stylesheet
    for flavor in (("woff2",) if site else ("woff2", "woff")):
        font.flavor = flavor
        output = FONTS / f"{prefix}-{label}.{flavor}"
        font.save(output)
        with TTFont(output) as saved:
            assert available <= saved.getBestCmap().keys()
        digest = hashlib.sha256(output.read_bytes()).hexdigest()[:12]
        css = sheet.read_text(encoding="utf-8")
        pattern = re.escape(output.name) + r'(?:\?v=[0-9a-f]{12})?(?=")'
        updated, count = re.subn(pattern, output.name + "?v=" + digest, css)
        assert count == 1, output.name
        if updated != css:
            sheet.write_text(updated, encoding="utf-8", newline="\n")
        print(output.name, len(available), output.stat().st_size)


def pin_text(item):
    """Mirror the fields composing a title in summer.js timelinePoint()."""
    if isinstance(item, list):
        for child in item:
            yield from pin_text(child)
    elif isinstance(item, dict):
        for key, value in item.items():
            if key in {"name", "title", "dateLabel"}:
                yield json.dumps(value, ensure_ascii=False)
            else:
                yield from pin_text(value)


def build(site):
    # The original faces remain the final fallback for new data and older pins.
    characters = set(range(32, 127)) | {0xA0, 0x2026, 0x2212}
    if site:
        for pattern in ("pages/*.html", "scripts/*.js", "css/*.css", "data/**/*.json"):
            for path in ROOT.glob(pattern):
                text = path.read_text(encoding="utf-8")
                if path.suffix == ".json" and "\\u" in text:
                    text = json.dumps(json.loads(text), ensure_ascii=False)
                characters.update(map(ord, text))
    else:
        for source in SOURCES:
            characters.update(map(ord, (ROOT / source).read_text(encoding="utf-8")))
    for weight, face in WEIGHTS:
        export(weight, face, characters, site)
    if site:
        return

    pins = set(map(ord, "开始结束起始月份年月日（）"))
    for catalog in (ROOT / "data").glob("*.json"):
        if catalog.stem.endswith("-undergraduate") or catalog.stem.startswith("us-summer"):
            for text in pin_text(json.loads(catalog.read_text(encoding="utf-8"))["programs"]):
                pins.update(map(ord, text))
    export("pins", "85-Bold", pins - characters)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", action="store_true", help="Build the catalogue subsets only")
    build(parser.parse_args().site)
