"""Render a character's AnimCJK strokes coloured by Cangjie key slot (SVG).

Split strokes are drawn by masking the outline with fat polylines along the
stroke's own median segments (a coarse but readable approximation).
"""

from __future__ import annotations

import cjdata
from geometry import densify_median

PALETTE = ["#e4572e", "#2e86ab", "#3bb273", "#c28d00", "#8e44ad"]
OMITTED = "#c8c8c8"


def colored_svg(
    char: str, stroke_slots: list[list[tuple[int, float, float]]], size: int = 160, title: str = "", id_prefix: str = ""
) -> str:
    glyph = cjdata.glyph(char)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="{size}" height="{size}">']
    if title:
        parts.append(f"<title>{title}</title>")
    for i, (d, segments) in enumerate(zip(glyph.strokes, stroke_slots)):
        if len(segments) == 1:
            color = PALETTE[segments[0][0] % len(PALETTE)] if segments[0][0] >= 0 else OMITTED
            parts.append(f'<path d="{d}" fill="{color}"/>')
            continue
        # split stroke: mask the outline with a fat polyline along each median segment
        median = densify_median(glyph.medians[i], step=4.0)
        n = len(median)
        for j, (slot, t0, t1) in enumerate(segments):
            a, b = int(t0 * n), max(int(t1 * n), int(t0 * n) + 2)
            pts = " ".join(f"{x:.0f},{y:.0f}" for x, y in median[a : b + 1])
            mask_id = f"{id_prefix}u{ord(char):x}s{i}p{j}"  # unique when many SVGs share a page
            color = PALETTE[slot % len(PALETTE)] if slot >= 0 else OMITTED
            parts.append(
                f'<mask id="{mask_id}" maskUnits="userSpaceOnUse"><polyline points="{pts}" fill="none" '
                f'stroke="#fff" stroke-width="220" stroke-linecap="butt" stroke-linejoin="round"/></mask>'
            )
            parts.append(f'<path d="{d}" fill="{color}" mask="url(#{mask_id})"/>')
    parts.append("</svg>")
    return "".join(parts)
