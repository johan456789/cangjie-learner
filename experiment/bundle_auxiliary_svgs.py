#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# ///
"""
Bundle every SVG in experiment/輔助字形/ into one JSON file so the page can
fetch them in a single request instead of one request per image.

Output schema: {"cjem-a0-1.svg": "<?xml ...><svg ...>...</svg>", ...}

The deploy workflow runs this; the output is not committed. Without the
bundle the page falls back to loading the individual SVG files.
"""

import json
from pathlib import Path

EXPERIMENT_DIR = Path(__file__).resolve().parent
SVG_DIR = EXPERIMENT_DIR / "輔助字形"
OUTPUT_PATH = EXPERIMENT_DIR / "auxiliary_svgs.json"


def main() -> None:
    svg_by_file = {
        path.name: path.read_text(encoding="utf-8")
        for path in sorted(SVG_DIR.glob("*.svg"))
    }
    OUTPUT_PATH.write_text(
        json.dumps(svg_by_file, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Bundled {len(svg_by_file)} SVGs into {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
