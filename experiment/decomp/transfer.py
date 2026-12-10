"""Transfer hkcards per-key red highlights onto AnimCJK strokes.

For each character with both an hkcards sprite and an AnimCJK glyph:
  1. align the AnimCJK glyph to the hkcards glyph (bbox + small search),
  2. label every point along each stroke's median with the key tile whose red
     area is nearest (or -1 if no red is near: an omitted stroke),
  3. collapse point labels into per-stroke labels, keeping splits where one
     stroke is shared between two keys.

Output: out/transfer.jsonl (silver stroke->slot labels; derived from hkcards,
so personal research data: keep out of git).
"""

from __future__ import annotations

import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass

import warnings

for _var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_var, "1")  # one BLAS thread per worker; oversubscription made runs 10x slower

import numpy as np
from scipy.ndimage import distance_transform_edt
from skimage.morphology import skeletonize

warnings.filterwarnings("ignore", category=SyntaxWarning)
from pycpd import AffineRegistration, DeformableRegistration  # noqa: E402

import cjdata
from geometry import densify_median, glyph_bbox, read_sprite_tiles

TOLERANCE_PX = 9.0  # sprite pixels; strokes there are ~25px wide


@dataclass
class StrokeLabel:
    slot: int  # majority key index, -1 = omitted
    segments: list[tuple[int, float, float]]  # (slot, t_start, t_end) along the median
    share: float  # fraction of points carrying `slot`


@dataclass
class TransferResult:
    char: str
    code: str
    strokes: list[StrokeLabel]
    fit: float  # mean closeness of medians to the hkcards glyph (0..1)
    red_coverage: list[float]  # per key: fraction of red pixels near its strokes
    ok: bool
    problems: list[str]


def _bbox(mask: np.ndarray) -> tuple[float, float, float, float]:
    ys, xs = np.nonzero(mask)
    return float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())


def _fit_transform(glyph, hk_glyph: np.ndarray):
    """Return f(points)->sprite coords and the fit score."""
    ax0, ay0, ax1, ay1 = glyph_bbox(glyph.strokes)
    hx0, hy0, hx1, hy1 = _bbox(hk_glyph)
    dist_to_glyph = distance_transform_edt(~hk_glyph)
    medians = np.concatenate([densify_median(m) for m in glyph.medians])

    def make(sx, sy, dx, dy):
        w, h = (hx1 - hx0) * sx, (hy1 - hy0) * sy
        cx, cy = (hx0 + hx1) / 2 + dx, (hy0 + hy1) / 2 + dy

        def f(points):
            p = np.asarray(points, dtype=float)
            u = (p[:, 0] - ax0) / max(ax1 - ax0, 1)
            v = (p[:, 1] - ay0) / max(ay1 - ay0, 1)
            return np.stack([cx - w / 2 + u * w, cy - h / 2 + v * h], axis=1)

        return f

    def score(f):
        q = f(medians)
        xi = np.clip(q[:, 0].round().astype(int), 0, hk_glyph.shape[1] - 1)
        yi = np.clip(q[:, 1].round().astype(int), 0, hk_glyph.shape[0] - 1)
        return float(np.exp(-dist_to_glyph[yi, xi] / 6.0).mean())

    best = (-1.0, None)
    for sx in (0.9, 0.95, 1.0, 1.05):
        for sy in (0.9, 0.95, 1.0, 1.05):
            for dx in (-6, 0, 6):
                for dy in (-6, 0, 6):
                    f = make(sx, sy, dx, dy)
                    s = score(f)
                    if s > best[0]:
                        best = (s, f)
    return best[1], best[0]


def _nonrigid(
    points_per_stroke: list[np.ndarray], hk_glyph: np.ndarray, alpha: float = 300.0, beta: float = 0.3
) -> list[np.ndarray]:
    """Coherent Point Drift: pull the (bbox-aligned) medians onto the hkcards skeleton."""
    skeleton = np.argwhere(skeletonize(hk_glyph))[:, ::-1].astype(float)  # (x, y)
    if len(skeleton) < 10:
        return points_per_stroke
    skeleton = skeleton[:: max(1, len(skeleton) // 700)]
    source = np.concatenate(points_per_stroke)
    scale = float(max(hk_glyph.shape))
    # affine first, then a stiff deformable pass (tuned on 118 chars: clean 0.41 -> 0.81)
    affine, _ = AffineRegistration(X=skeleton / scale, Y=source / scale, w=0.15, max_iterations=50).register()
    reg = DeformableRegistration(X=skeleton / scale, Y=affine, alpha=alpha, beta=beta, w=0.15, max_iterations=60)
    moved, _ = reg.register()
    moved *= scale
    out, start = [], 0
    for pts in points_per_stroke:
        out.append(moved[start : start + len(pts)])
        start += len(pts)
    return out


# Local alignment after the global CPD. On 268 chars with own labels (transfer_eval.py):
#   none       char exact 72.8%, stroke 92.1%, clean 61.9%  (≥12 strokes: 32.6% exact)
#   component  char exact 78.7%, stroke 94.1%, clean 79.9%  (≥12 strokes: 46.5% exact)
# Pulling each key's points onto its own red area ("key", EM-style) added nothing, nor did a 2nd pass.
REFINE = "component"


def _skeleton_points(mask: np.ndarray, limit: int = 500) -> np.ndarray:
    pts = np.argwhere(skeletonize(mask))[:, ::-1].astype(float)
    return pts[:: max(1, len(pts) // limit)]


def _local_affine(points: np.ndarray, target: np.ndarray, scale: float, max_shift: float) -> np.ndarray:
    """Affine CPD of points onto target; rejected (points kept) if it moves points too far or degenerates."""
    if len(points) < 6 or len(target) < 6:
        return points
    reg = AffineRegistration(X=target / scale, Y=points / scale, w=0.2, max_iterations=40)
    moved, (B, _) = reg.register()
    moved = moved * scale
    sv = np.linalg.svd(B, compute_uv=False)
    if sv.min() < 0.6 or sv.max() > 1.6 or np.abs(moved - points).max() > max_shift:
        return points
    return moved


def _refine_components(moved: list[np.ndarray], glyph, hk_glyph: np.ndarray) -> list[np.ndarray]:
    """Re-align each AnimCJK component on its own: complex glyphs differ between fonts in
    the proportions of their parts, which one global deformation cannot fix.

    Skeleton pixels are shared out to the component whose points are nearest (Voronoi),
    then each component gets an affine fit to its share. Top level first, then sub level."""
    from dataset import parse_acjk
    from scipy.spatial import cKDTree

    parsed = parse_acjk(glyph.acjk, len(moved))
    if not parsed:
        return moved
    _, comps = parsed
    skeleton = _skeleton_points(hk_glyph, 1500)
    scale = float(max(hk_glyph.shape))
    moved = [m.copy() for m in moved]
    for level in (0, 1):
        groups = {}
        for i, c in enumerate(comps):
            key = c[0] if level == 0 else c
            groups.setdefault(key, []).append(i)
        if len(groups) < 2:
            continue
        pts = np.concatenate(moved)
        labels = np.empty(len(pts), int)
        start = 0
        stroke_group = {i: gi for gi, idx in enumerate(groups.values()) for i in idx}
        for i, m in enumerate(moved):
            labels[start : start + len(m)] = stroke_group[i]
            start += len(m)
        _, nearest = cKDTree(pts).query(skeleton)
        sk_owner = labels[nearest]
        for gi, idx in enumerate(groups.values()):
            src = np.concatenate([moved[i] for i in idx])
            new = _local_affine(src, skeleton[sk_owner == gi], scale, max_shift=0.12 * scale)
            start = 0
            for i in idx:
                moved[i] = new[start : start + len(moved[i])]
                start += len(moved[i])
    return moved


def _viterbi(d: np.ndarray, switch_cost: float = 4.0) -> np.ndarray:
    """Smooth per-point key labels along a median.

    States 0..K-1 are keys, state K is "omitted". Emission cost of a key is its
    red distance in tolerance units (capped); omitted costs a flat 1.0.
    """
    k, n = d.shape
    emit = np.vstack([np.minimum(d / TOLERANCE_PX, 4.0), np.ones((1, n))])
    total = emit[:, 0].copy()
    back = np.zeros((k + 1, n), dtype=int)
    for i in range(1, n):
        stay = total
        best_prev = total.argmin()
        move = total[best_prev] + switch_cost
        choose_move = move < stay
        back[:, i] = np.where(choose_move, best_prev, np.arange(k + 1))
        total = np.where(choose_move, move, stay) + emit[:, i]
    state = int(total.argmin())
    path = [state]
    for i in range(n - 1, 0, -1):
        state = back[state, i]
        path.append(state)
    path = np.array(path[::-1])
    return np.where(path == k, -1, path)


SPLIT_COST = 0.35
REVERSE_COST = 0.6
MISSING_KEY_COST = 3.0


def _stroke_options(point_labels: np.ndarray, n_keys: int) -> list[tuple[float, list, int, int]]:
    """Candidate labellings of one stroke: (cost, segments, first_key, last_key).

    Cost = fraction of points that disagree (+ a split penalty)."""
    n = len(point_labels)
    opts = []
    for k in list(range(n_keys)) + [-1]:
        opts.append((float((point_labels != k).mean()), [(k, 0.0, 1.0)], k, k))
    segs = [s for s in _segments(point_labels)]
    keyed = [s for s in segs if s[0] >= 0]
    if len(segs) >= 2 and len(keyed) >= 2 and all(s[2] - s[1] >= 0.2 for s in segs):
        relabeled = np.empty(n, dtype=int)
        for slot, t0, t1 in segs:
            relabeled[int(t0 * n) : int(np.ceil(t1 * n))] = slot
        cost = float((point_labels != relabeled).mean()) + SPLIT_COST * (len(segs) - 1)
        opts.append((cost, [tuple(x) for x in segs], keyed[0][0], keyed[-1][0]))
    return opts


def decode_assignment(options: list[list], n_keys: int) -> list[list]:
    """DP over strokes in writing order.

    State = (highest key reached, set of keys used). Going back to a lower key
    costs REVERSE_COST (Cangjie mostly codes in writing order, with exceptions
    like 世). Every key must end up with at least one stroke."""
    INF = float("inf")
    states = {(-1, 0): (0.0, [])}
    for opts in options:
        nxt: dict = {}
        for (high, used), (cost, path) in states.items():
            for c, segs, first, last in opts:
                extra = c
                new_high, new_used = high, used
                for slot, _, _ in segs:
                    if slot < 0:
                        continue
                    if slot < new_high:
                        extra += REVERSE_COST
                    new_high = max(new_high, slot)
                    new_used |= 1 << slot
                key = (new_high, new_used)
                total = cost + extra
                if total < nxt.get(key, (INF,))[0]:
                    nxt[key] = (total, path + [segs])
        # keep the search small
        states = dict(sorted(nxt.items(), key=lambda kv: kv[1][0])[:64])
    full = (1 << n_keys) - 1
    best = min(
        states.values(),
        key=lambda v: v[0],
    )
    finished = [(v[0] + MISSING_KEY_COST * bin(full & ~u).count("1"), v[1]) for (h, u), v in states.items()]
    best = min(finished, key=lambda v: v[0]) if finished else best
    return best[1]


def _segments(labels: np.ndarray) -> list[tuple[int, float, float]]:
    n = len(labels)
    segs = []
    start = 0
    for i in range(1, n + 1):
        if i == n or labels[i] != labels[start]:
            segs.append((int(labels[start]), start / n, i / n))
            start = i
    # merge tiny runs (<15% of the stroke) into their neighbours
    merged: list[list] = []
    for s in segs:
        if merged and (s[2] - s[1] < 0.15 or merged[-1][0] == s[0]):
            merged[-1][2] = s[2]
        else:
            merged.append(list(s))
    if len(merged) > 1 and merged[0][2] - merged[0][1] < 0.15:
        merged[1][1] = merged[0][1]
        merged.pop(0)
    return [tuple(m) for m in merged]


def transfer(char: str) -> TransferResult | None:
    glyph = cjdata.animcjk().get(char)
    entry = cjdata.hkcards_entries().get(char)
    sprite = cjdata.hkcards_image(char)
    if not (glyph and entry and sprite) or not entry.code:
        return None
    code = entry.code
    hk_glyph, reds = read_sprite_tiles(sprite, len(code))
    result = transfer_from_masks(char, code, hk_glyph, reds)
    if code not in cjdata.cangjie5_codes().get(char, []):
        result.problems.append("hkcards code differs from 五代 table")
        result.ok = False
    return result


# Softer retries ((100, .2), (30, .15)) fixed only 1 of 80 unclean chars, so one setting is kept
RETRY_SETTINGS = ((300.0, 0.3),)


def transfer_from_masks(char: str, code: str, hk_glyph: np.ndarray, reds: list[np.ndarray]) -> TransferResult:
    """Transfer any per-key highlight rendering (hkcards tiles, own labels) onto AnimCJK strokes.

    Starts with a stiff deformation; when the result is not clean (complex glyphs
    whose parts drift), retries with softer ones and keeps the best red coverage."""
    best = None
    for alpha, beta in RETRY_SETTINGS:
        result = _transfer_once(char, code, hk_glyph, reds, alpha, beta)
        if best is None or (min(result.red_coverage), result.ok) > (min(best.red_coverage), best.ok):
            best = result
        if best.ok:
            break
    return best


def _transfer_once(char, code, hk_glyph, reds, alpha, beta) -> TransferResult:
    glyph = cjdata.animcjk()[char]
    f, fit = _fit_transform(glyph, hk_glyph)
    # every point looks at its nearest glyph pixel; a key claims the point when
    # that pixel is red in the key's tile
    glyph_dist, (near_y, near_x) = distance_transform_edt(~hk_glyph, return_indices=True)
    red_stack = np.stack(reds)  # keys x H x W
    problems = []
    stroke_labels = []
    point_owner_maps = []
    initial = [f(densify_median(m, step=6.0)) for m in glyph.medians]
    moved = _nonrigid(initial, hk_glyph, alpha, beta)
    if REFINE == "component":
        moved = _refine_components(moved, glyph, hk_glyph)
    for q in moved:
        xi = np.clip(q[:, 0].round().astype(int), 0, hk_glyph.shape[1] - 1)
        yi = np.clip(q[:, 1].round().astype(int), 0, hk_glyph.shape[0] - 1)
        ny, nx = near_y[yi, xi], near_x[yi, xi]
        owned = red_stack[:, ny, nx]  # keys x points
        far = glyph_dist[yi, xi] > 2 * TOLERANCE_PX
        d = np.where(owned & ~far, 0.0, 2.0 * TOLERANCE_PX)
        point_labels = _viterbi(d)
        point_owner_maps.append([xi, yi, point_labels])
    options = [_stroke_options(pm[2], len(code)) for pm in point_owner_maps]
    chosen = decode_assignment(options, len(code))
    for pm, segs in zip(point_owner_maps, chosen):
        n = len(pm[2])
        relabeled = np.empty(n, dtype=int)
        for slot, t0, t1 in segs:
            relabeled[int(t0 * n) : int(np.ceil(t1 * n))] = slot
        pm[2] = relabeled
        share = max(t1 - t0 for _, t0, t1 in segs)
        stroke_labels.append(StrokeLabel(slot=max(segs, key=lambda x: x[2] - x[1])[0], segments=segs, share=share))

    # how much of each key's red area is explained by points labelled with that key
    coverage = []
    for k, red in enumerate(reds):
        if not red.any():
            coverage.append(0.0)
            problems.append(f"key {k} has no red pixels")
            continue
        near = np.zeros(red.shape, bool)
        for xi, yi, labels in point_owner_maps:
            sel = labels == k
            near[yi[sel], xi[sel]] = True
        reach = distance_transform_edt(~near) <= 16 if near.any() else near
        coverage.append(float((reach & red).sum() / red.sum()))
    used = {seg[0] for s in stroke_labels for seg in s.segments}
    for k in range(len(code)):
        if k not in used:
            problems.append(f"key {k} got no stroke")
    if fit < 0.6:
        problems.append(f"poor alignment {fit:.2f}")
    ok = not problems and min(coverage) > 0.6
    return TransferResult(char, code, stroke_labels, fit, coverage, ok, problems)


WORKERS = 6


def _transfer_row(char: str) -> dict | None:
    result = transfer(char)
    return asdict(result) if result else None


def main(chars: list[str], force: bool = False) -> None:
    path = cjdata.HERE / "out" / "transfer.jsonl"
    previous = {}
    if path.exists() and not force:
        for line in open(path, encoding="utf-8"):
            row = json.loads(line)
            previous[row["char"]] = row
    tmp = path.with_suffix(".jsonl.tmp")  # renamed at the end, so an interrupted run keeps the old file
    out = open(tmp, "w", encoding="utf-8")
    n = good = 0
    todo = [c for c in chars if c not in previous]
    fresh = {}
    with ProcessPoolExecutor(WORKERS) as pool:
        for char, row in zip(todo, pool.map(_transfer_row, todo, chunksize=4)):
            fresh[char] = row
    for char in chars:
        row = previous.get(char) or fresh.get(char)
        if row is None:
            continue
        n += 1
        good += row["ok"]
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
    out.close()
    tmp.replace(path)
    print(f"transferred {n}, clean {good}")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--force"]
    main(args or cjdata.common_chars(), force="--force" in sys.argv)
