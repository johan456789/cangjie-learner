"""Stroke geometry: flatten SVG paths, rasterize strokes, read hkcards sprites."""

from __future__ import annotations

from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import binary_closing, binary_dilation
from svgpathtools import parse_path

GRID = 1024  # AnimCJK coordinate system (y down)


@lru_cache(maxsize=200_000)
def flatten_path(d: str, samples_per_segment: int = 12) -> np.ndarray:
    """Polygon (N,2) approximating a closed SVG outline."""
    path = parse_path(d)
    points = []
    for segment in path:
        ts = np.linspace(0, 1, samples_per_segment, endpoint=False)
        points.extend(segment.point(t) for t in ts)
    pts = np.array([[p.real, p.imag] for p in points], dtype=float)
    return pts


def rasterize(strokes: list[str], size: int, indices=None, box=None) -> np.ndarray:
    """Boolean mask of the given strokes, mapping `box` (x0,y0,x1,y1) to size x size."""
    x0, y0, x1, y1 = box if box else (0, 0, GRID, GRID)
    sx, sy = size / (x1 - x0), size / (y1 - y0)
    image = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(image)
    for i in indices if indices is not None else range(len(strokes)):
        poly = flatten_path(strokes[i])
        pts = [((x - x0) * sx, (y - y0) * sy) for x, y in poly]
        if len(pts) >= 3:
            draw.polygon(pts, fill=255)
    return np.asarray(image) > 127


def glyph_bbox(strokes: list[str]) -> tuple[float, float, float, float]:
    allpts = np.concatenate([flatten_path(s) for s in strokes])
    (x0, y0), (x1, y1) = allpts.min(0), allpts.max(0)
    return float(x0), float(y0), float(x1), float(y1)


def densify_median(median: list[list[float]], step: float = 8.0) -> np.ndarray:
    pts = np.asarray(median, dtype=float)
    if len(pts) == 1:
        return pts
    out = [pts[0]]
    for a, b in zip(pts[:-1], pts[1:]):
        n = max(1, int(np.linalg.norm(b - a) / step))
        out.extend(a + (b - a) * (i / n) for i in range(1, n + 1))
    return np.array(out)


# --------------------------------------------------------------------------
# hkcards sprites: one tile per code key, grey glyph with the key's part in red
# --------------------------------------------------------------------------


WATERMARK_ROWS = slice(222, 258)


def _close_watermark_holes(mask: np.ndarray) -> np.ndarray:
    band = mask[WATERMARK_ROWS]
    if not band.any():
        return mask
    out = mask.copy()
    padded = np.pad(band, 3)
    out[WATERMARK_ROWS] = band | binary_closing(padded, structure=np.ones((5, 5)), iterations=1)[3:-3, 3:-3]
    return out


def read_sprite_tiles(path, n_keys: int) -> tuple[np.ndarray, list[np.ndarray]]:
    """Return (glyph_mask, [red_mask per key]) cropped to the glyph rows."""
    rgba = np.asarray(Image.open(path).convert("RGBA")).astype(int)
    r, g, b, a = rgba[..., 0], rgba[..., 1], rgba[..., 2], rgba[..., 3]
    opaque = a > 100
    red = opaque & (r > 150) & (g < 110) & (b < 110)
    grey = opaque & (abs(r - g) < 20) & (abs(g - b) < 20) & (r > 150) & (r < 225)
    # the small "www.hkcards.com" watermark: dark text whose anti-aliased edge looks grey
    dark = opaque & (r < 150) & ~red
    grey &= ~binary_dilation(dark, iterations=3)
    height, width = r.shape
    tile_w = width / 5  # the sprite always has 5 tiles of 300px; unused ones are blank
    glyph_rows = int(height * 0.83)  # below this is the big watermark line
    tiles_red, glyph_union = [], None
    for k in range(n_keys):
        xa, xb = int(round(k * tile_w)), int(round((k + 1) * tile_w))
        tile_red = red[:glyph_rows, xa:xb]
        tile_glyph = (red | grey)[:glyph_rows, xa:xb]
        # the watermark is drawn white where it crosses a stroke: close those holes
        tile_red = _close_watermark_holes(tile_red)
        tile_glyph = _close_watermark_holes(tile_glyph)
        w = min(tile_red.shape[1], int(tile_w))
        tiles_red.append(tile_red[:, :w])
        glyph_union = tile_glyph[:, :w] if glyph_union is None else glyph_union[:, :w] | tile_glyph[:, :w]
    return glyph_union, tiles_red
