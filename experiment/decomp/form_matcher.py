"""Match a key slot's strokes to the most similar 輔助字形 of that letter.

Templates: experiment/輔助字形/cjrm-*.svg listed per letter in
experiment/auxiliary_forms.json. Both sides are rasterised, cropped to their
bounding box, scaled into a 64x64 square (aspect kept) and compared with a
symmetric chamfer distance between skeletons (stroke-width independent),
plus an aspect-ratio penalty (lower = more similar).
"""

from __future__ import annotations

import json
from functools import cache

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt
from skimage.morphology import skeletonize

import cjdata
from geometry import densify_median, rasterize
from own_labels import SVG_DIR, _contours

N = 64


@cache
def forms_by_letter() -> dict[str, list[str]]:
    data = json.loads((cjdata.REPO_EXPERIMENT / "auxiliary_forms.json").read_text(encoding="utf-8"))
    return {
        letter.lower(): [f["file"] for row in v["rows"] for f in row["fuzhu_zixing"]]
        for letter, v in data.items()
    }


def _normalize(mask: np.ndarray) -> np.ndarray:
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return np.zeros((N, N), bool)
    crop = mask[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    h, w = crop.shape
    s = (N - 4) / max(h, w)
    img = Image.fromarray(crop.astype(np.uint8) * 255).resize((max(1, round(w * s)), max(1, round(h * s))))
    out = np.zeros((N, N), np.uint8)
    a = np.asarray(img)
    oy, ox = (N - a.shape[0]) // 2, (N - a.shape[1]) // 2
    out[oy : oy + a.shape[0], ox : ox + a.shape[1]] = a
    return out > 127


@cache
def template_raw(file: str) -> np.ndarray | None:
    try:
        contours, (vx, vy, vw, vh) = _contours((SVG_DIR / file).read_text(encoding="utf-8"))
    except (ValueError, FileNotFoundError):
        return None
    size = 256
    acc = np.zeros((size, size), int)
    for c in contours:
        img = Image.new("L", (size, size), 0)
        ImageDraw.Draw(img).polygon([((x - vx) / vw * size, (y - vy) / vh * size) for x, y in c], fill=1)
        acc += np.asarray(img)
    return acc % 2 == 1  # even-odd fill keeps counters open


@cache
def template(file: str) -> np.ndarray | None:
    raw = template_raw(file)
    return None if raw is None else _normalize(raw)


def aspect(mask: np.ndarray) -> float:
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return 1.0
    return float((xs.max() - xs.min() + 1) / (ys.max() - ys.min() + 1))


def chamfer(a: np.ndarray, b: np.ndarray, use_skeleton: bool = True) -> float:
    if not a.any() or not b.any():
        return 1e9
    if use_skeleton:
        a, b = skeletonize(a), skeletonize(b)
    da, db = distance_transform_edt(~a), distance_transform_edt(~b)
    return float((db[a].mean() + da[b].mean()) / 2)


ASPECT_WEIGHT = 4.0


def shape_distance(raw_a: np.ndarray, raw_b: np.ndarray, norm_a: np.ndarray, norm_b: np.ndarray) -> float:
    return chamfer(norm_a, norm_b) + ASPECT_WEIGHT * abs(np.log(aspect(raw_a) / aspect(raw_b)))


class Shape:
    """Skeleton, its distance transform and aspect of one mask, computed once.

    feature_distance(a, b) == shape_distance(...) exactly; it only avoids redoing
    skeletonize + distance transform for every pair (the pipeline's main cost)."""

    __slots__ = ("skeleton", "dt", "aspect")

    def __init__(self, raw: np.ndarray, norm: np.ndarray):
        self.skeleton = skeletonize(norm) if norm.any() else None
        self.dt = distance_transform_edt(~self.skeleton) if self.skeleton is not None else None
        self.aspect = aspect(raw)


def feature_distance(a: Shape, b: Shape) -> float:
    if a.skeleton is None or b.skeleton is None:
        c = 1e9
    else:
        c = float((b.dt[a.skeleton].mean() + a.dt[b.skeleton].mean()) / 2)
    return c + ASPECT_WEIGHT * abs(np.log(a.aspect / b.aspect))


@cache
def template_shape(file: str) -> Shape | None:
    t = template(file)
    return None if t is None else Shape(template_raw(file), t)


@cache
def instance_shapes() -> dict[str, list[tuple[str, Shape]]]:
    return {file: [(c, Shape(raw, norm)) for c, raw, norm in items] for file, items in instance_library().items()}


def slot_mask(char: str, strokes: list[list], slot: int, size: int = 256) -> np.ndarray:
    """Raster of the parts of strokes labelled `slot` (split strokes: nearest median point)."""
    glyph = cjdata.glyph(char)
    mask = np.zeros((size, size), bool)
    scale = size / 1024
    for i, segs in enumerate(strokes):
        if not any(s[0] == slot for s in segs):
            continue
        m = rasterize(glyph.strokes, size, indices=[i])
        if len(segs) == 1:
            mask |= m
            continue
        ys, xs = np.nonzero(m)
        med = densify_median(glyph.medians[i], step=4.0) * scale
        n = len(med)
        labels = np.full(n, segs[0][0])
        for sl, t0, t1 in segs:
            labels[int(t0 * n) : int(np.ceil(t1 * n))] = sl
        d = (xs[:, None] - med[None, :, 0]) ** 2 + (ys[:, None] - med[None, :, 1]) ** 2
        own = labels[d.argmin(1)] == slot
        mask[ys[own], xs[own]] = True
    return mask


def match_slot(char: str, strokes: list[list], slot: int, letter: str) -> list[tuple[str, float]]:
    """Forms of `letter` ranked by chamfer distance to the slot's strokes."""
    raw = slot_mask(char, strokes, slot)
    shape = _normalize(raw)
    ranked = []
    for file in forms_by_letter().get(letter, []):
        t = template(file)
        if t is not None:
            ranked.append((file, shape_distance(raw, template_raw(file), shape, t)))
    return sorted(ranked, key=lambda x: x[1])


# --------------------------------------------------------------------------
# Instance library: every hand-paired slot in the project's 字例 is an example
# of its 輔助字形 drawn inside a real character (often a better reference than
# the isolated template, since parts get squeezed in context).
# --------------------------------------------------------------------------


@cache
def instance_library() -> dict[str, list[tuple[str, np.ndarray, np.ndarray]]]:
    """form file -> [(char, raw mask, normalized mask)] from own labels."""
    import own_labels

    library: dict[str, list] = {}
    labels = cjdata.own_component_labels()
    pairs = cjdata.own_slot_forms()
    for file, label in labels.items():
        pairing = pairs.get(file)
        if not pairing or not label.get("isDone"):
            continue
        try:
            _, reds = own_labels.label_masks(file, label)
        except ValueError:
            continue
        for k, slot in enumerate(pairing["slots"]):
            if slot.get("form") and k < len(reds) and reds[k].any():
                library.setdefault(slot["form"], []).append((label["char"], reds[k], _normalize(reds[k])))
    return library


def match_slot_instances(char: str, strokes: list[list], slot: int, letter: str, exclude_char: str | None = None):
    """Rank forms by the nearest of (template, hand-paired instances)."""
    raw = slot_mask(char, strokes, slot)
    shape = _normalize(raw)
    library = instance_library()
    ranked = []
    for file in forms_by_letter().get(letter, []):
        candidates = []
        t = template(file)
        if t is not None:
            candidates.append(shape_distance(raw, template_raw(file), shape, t))
        for inst_char, inst_raw, inst_norm in library.get(file, []):
            if inst_char != exclude_char:
                candidates.append(shape_distance(raw, inst_raw, shape, inst_norm))
        if candidates:
            ranked.append((file, min(candidates)))
    return sorted(ranked, key=lambda x: x[1])
