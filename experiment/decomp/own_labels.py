"""Render the project's own 字例 labels (component_labels.json) as per-key masks.

Replicates src/js/view/glyphGeometry.js: contours -> groups (outer + holes by
containment), groups coloured by label.groups, then label.regions repaint the
glyph clipped to their polygon (later regions win). Unassigned = omitted.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

import numpy as np
from matplotlib.path import Path as MplPath
from PIL import Image, ImageDraw
from svgpathtools import parse_path

import cjdata

SVG_DIR = cjdata.REPO_EXPERIMENT / "輔助字形"
SIZE = 256


def _contours(svg_text: str):
    root = ET.fromstring(svg_text)
    contours = []
    for el in root.iter():
        tag = el.tag.split("}")[-1]
        if el.get("transform"):
            raise ValueError("transform not supported")
        if tag == "path":
            d = el.get("d", "")
        elif tag in ("polygon", "polyline"):
            nums = re.split(r"[\s,]+", el.get("points", "").strip())
            pairs = [f"{nums[i]},{nums[i + 1]}" for i in range(0, len(nums) - 1, 2)]
            d = "M" + "L".join(pairs) + "Z"
        elif tag == "rect":
            x, y = float(el.get("x", 0)), float(el.get("y", 0))
            w, h = float(el.get("width", 0)), float(el.get("height", 0))
            d = f"M{x},{y}h{w}v{h}h{-w}Z"
        else:
            continue
        for sub in re.split(r"(?=M)", d):
            if sub.strip():
                path = parse_path(sub)
                pts = []
                for seg in path:
                    pts.extend(seg.point(t) for t in np.linspace(0, 1, 10, endpoint=False))
                if len(pts) >= 3:
                    contours.append(np.array([[p.real, p.imag] for p in pts]))
    return contours, [float(v) for v in root.get("viewBox").split()]


def label_masks(file: str, label: dict):
    """Return (glyph_mask, [mask per slot]) in a SIZE x SIZE raster of the viewBox."""
    contours, (vx, vy, vw, vh) = _contours((SVG_DIR / file).read_text(encoding="utf-8"))
    paths = [MplPath(c) for c in contours]
    depth = []
    containers = []
    for i, c in enumerate(contours):
        samples = c[[0, len(c) // 4, len(c) // 2, 3 * len(c) // 4]]
        outs = [j for j, p in enumerate(paths) if j != i and p.contains_points(samples).sum() >= 3]
        containers.append(outs)
        depth.append(len(outs))
    group_of = {}
    groups = []  # list of (outer, [holes])
    for i in range(len(contours)):
        if depth[i] % 2 == 0:
            group_of[i] = len(groups)
            groups.append([i, []])
    for i in range(len(contours)):
        if depth[i] % 2 == 1:
            parent = next((o for o in containers[i] if depth[o] == depth[i] - 1), None)
            if parent is not None and parent in group_of:
                groups[group_of[parent]][1].append(i)

    def to_px(c):
        return [((x - vx) / vw * SIZE, (y - vy) / vh * SIZE) for x, y in c]

    n_keys = len(label["code"])
    slot_img = np.full((SIZE, SIZE), -2, int)  # -2 background, -1 omitted
    for gi, (outer, holes) in enumerate(groups):
        img = Image.new("L", (SIZE, SIZE), 0)
        dr = ImageDraw.Draw(img)
        dr.polygon(to_px(contours[outer]), fill=255)
        for h in holes:
            dr.polygon(to_px(contours[h]), fill=0)
        m = np.asarray(img) > 127
        slot = label["groups"].get(str(gi))
        slot_img[m] = slot if isinstance(slot, int) else -1
    glyph = slot_img > -2
    for region in label.get("regions", []):
        img = Image.new("L", (SIZE, SIZE), 0)
        ImageDraw.Draw(img).polygon(to_px(region["points"]), fill=255)
        m = (np.asarray(img) > 127) & glyph
        slot = region.get("slot")
        slot_img[m] = slot if isinstance(slot, int) else -1
    reds = [slot_img == k for k in range(n_keys)]
    return glyph, reds
