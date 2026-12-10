"""Contact sheet: hkcards sprite next to AnimCJK strokes coloured by slot.

uv run python debug_sheet.py out/sheet.png 丐 艙 ...   (reads out/transfer.jsonl)
Each row: [hkcards tiles] [our colouring]. Grey = omitted.
"""

from __future__ import annotations

import json
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import cjdata
from geometry import densify_median, rasterize

PALETTE = [(228, 87, 46), (46, 134, 171), (59, 178, 115), (194, 141, 0), (142, 68, 173)]
GREY = (200, 200, 200)


def color_glyph(char: str, strokes: list[list], size: int = 160, flat=None) -> np.ndarray:
    """strokes: per stroke list of (slot, t0, t1). Pixels take the slot of the nearest median point."""
    glyph = cjdata.glyph(char)
    img = np.full((size, size, 3), 255, np.uint8)
    scale = size / 1024
    for i, segs in enumerate(strokes):
        mask = rasterize(glyph.strokes, size, indices=[i])
        ys, xs = np.nonzero(mask)
        med = densify_median(glyph.medians[i], step=4.0) * scale
        n = len(med)
        labels = np.full(n, segs[0][0])
        for slot, t0, t1 in segs:
            labels[int(t0 * n) : int(np.ceil(t1 * n))] = slot
        d = (xs[:, None] - med[None, :, 0]) ** 2 + (ys[:, None] - med[None, :, 1]) ** 2
        owner = labels[d.argmin(1)]
        for slot in np.unique(owner):
            sel = owner == slot
            img[ys[sel], xs[sel]] = PALETTE[slot % 5] if slot >= 0 else GREY
    return img


def main(path: str, chars: list[str]) -> None:
    rows = {}
    for line in open(cjdata.HERE / "out" / "transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        rows[r["char"]] = r
    tiles = []
    font = ImageFont.load_default()
    for ch in chars:
        r = rows.get(ch)
        if not r:
            continue
        sprite = Image.open(cjdata.hkcards_image(ch)).convert("RGB")
        sprite = sprite.crop((0, 0, 300 * len(r["code"]), 260)).resize((int(160 * len(r["code"]) * 300 / 260 / 1.15), 160))
        ours = Image.fromarray(color_glyph(ch, [s["segments"] for s in r["strokes"]]))
        row = Image.new("RGB", (900, 175), "white")
        row.paste(sprite, (0, 8))
        row.paste(ours, (720, 8))
        ImageDraw.Draw(row).text((640, 80), f"{r['code']}\n{'ok' if r['ok'] else 'chk'}", fill="black", font=font)
        tiles.append(row)
    sheet = Image.new("RGB", (900, 175 * len(tiles)), "white")
    for i, t in enumerate(tiles):
        sheet.paste(t, (0, 175 * i))
    sheet.save(path)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
