"""Build model inputs/labels from AnimCJK glyphs + transferred slot labels.

Structure classes cover A/B/C:
  字母 | 整體(L) | 字首(h)+字身(b) | 字首(h)+次字首(s)+次字身(t)
Point labels cover D: every median is resampled to POINTS_PER_STROKE points,
each labelled with its key slot (-1 = omitted).
"""

from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np

import cjdata

POINTS_PER_STROKE = 8
MAX_STROKES = 40


def _structures() -> list[tuple[tuple[str, int], ...]]:
    out = [(("字母", 1),)]
    out += [(("整體", n),) for n in range(1, 5)]
    for h in (1, 2):
        for b in (1, 2, 3):
            out.append((("字首", h), ("字身", b)))
        for s, t in ((1, 1), (1, 2), (2, 1)):
            out.append((("字首", h), ("次字首", s), ("次字身", t)))
    return out


STRUCTURES = _structures()
STRUCTURE_INDEX = {s: i for i, s in enumerate(STRUCTURES)}


def structure_length(index: int) -> int:
    return sum(n for _, n in STRUCTURES[index])


def structure_of_entry(entry: cjdata.HkEntry) -> int | None:
    if not entry.parts:
        return STRUCTURE_INDEX[(("字母", 1),)] if len(entry.code) == 1 else None
    key = tuple((p.role, len(p.keys)) for p in entry.parts)
    return STRUCTURE_INDEX.get(key)


def roles_for_structure(index: int) -> list[str]:
    roles = []
    for role, n in STRUCTURES[index]:
        roles += [role] * n
    return roles


def resample(median, n: int = POINTS_PER_STROKE) -> np.ndarray:
    pts = np.asarray(median, dtype=float)
    if len(pts) == 1:
        return np.repeat(pts, n, axis=0)
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    cum = np.concatenate([[0], np.cumsum(seg)])
    total = cum[-1] if cum[-1] > 0 else 1.0
    targets = np.linspace(0, total, n)
    x = np.interp(targets, cum, pts[:, 0])
    y = np.interp(targets, cum, pts[:, 1])
    return np.stack([x, y], axis=1)


IDS_OPS = "⿰⿱⿲⿳⿴⿵⿶⿷⿸⿹⿺⿻"
TERNARY = "⿲⿳"


def parse_acjk(acjk: str | None, n_strokes: int):
    """AnimCJK 'acjk' string -> (top op index, per-stroke (top child, sub child)).

    Grammar: char node; node = op node node [node] | leaf; leaf = CHAR ['.'][':']
    (digits | node). Leaves appear in stroke order; a ':' component split around
    another (囗 in 國) appears twice. Returns None when counts don't add up.
    """
    if not acjk or len(acjk) < 2:
        return None
    text = acjk[1:]
    pos = 0

    def node():
        nonlocal pos
        ch = text[pos]
        pos += 1
        if ch in IDS_OPS:
            kids = [node() for _ in range(3 if ch in TERNARY else 2)]
            # a ':' component written around the next one comes back for its rest (國 囗:2 或8 囗:1)
            if kids[0][0] != "op" and kids[0][-1] and pos < len(text):
                kids.append(node())
            return ("op", ch, kids, False)
        split = False
        while pos < len(text) and text[pos] in ".:":
            split |= text[pos] == ":"
            pos += 1
        if pos < len(text) and text[pos].isdigit():
            start = pos
            while pos < len(text) and text[pos].isdigit():
                pos += 1
            return ("leaf", ch, int(text[start:pos]), split)
        if pos < len(text) and text[pos] in IDS_OPS:
            return ("comp", ch, node(), split)
        return ("leaf", ch, 1, split)

    def count(n):
        if n[0] == "leaf":
            return n[2]
        if n[0] == "comp":
            return count(n[2])
        return sum(count(k) for k in n[2])

    try:
        root = node()
    except IndexError:
        return None
    if count(root) != n_strokes:
        return None
    if root[0] == "comp":
        root = root[2]
    if root[0] != "op":
        return 0, [(0, 0)] * n_strokes
    per_stroke = []
    for top_i, kid in enumerate(root[2]):
        inner = kid[2] if kid[0] == "comp" else kid
        if inner[0] == "op":
            for sub_i, sub in enumerate(inner[2]):
                per_stroke += [(top_i + 1, sub_i + 1)] * count(sub)
        else:
            per_stroke += [(top_i + 1, 0)] * count(kid)
    return IDS_OPS.index(root[1]) + 1, per_stroke


def split_components(acjk: str | None, n_strokes: int) -> list[tuple[str, tuple[int, ...]]]:
    """Components written in two pieces around others, as (char, stroke indices).

    AnimCJK marks the pieces with ':' (國 = ⿴ 囗.:2 或8 囗.:1 -> ('囗', (0, 1, 10));
    成 = ⿵ 戊⿰戈.:1丿1 𠃌1 戈.:3 -> ('戈', (0, 4, 5, 6))). A piece holds a stroke count, a
    subtree or a single sub-component (也 = 乜:𠃌1 丨1 乜:乚.1). The closing piece follows an
    operator's children. [] when the stroke counts don't add up."""
    if not acjk or len(acjk) < 2:
        return []
    text = acjk[1:]
    pos = 0
    stroke = 0
    pieces: dict[str, list[list[int]]] = {}
    open_chars: set[str] = set()

    def markers_at(i):
        j = i
        while j < len(text) and text[j] in ".:":
            j += 1
        return text[i:j]

    def node():
        nonlocal pos, stroke
        ch = text[pos]
        pos += 1
        if ch in IDS_OPS:
            for _ in range(3 if ch in TERNARY else 2):
                node()
            while pos < len(text) and text[pos] in open_chars and ":" in markers_at(pos + 1):
                node()  # the rest of a component split around this operator's children
            return
        marks = markers_at(pos)
        pos += len(marks)
        first = stroke
        if pos < len(text) and text[pos].isdigit():
            j = pos
            while pos < len(text) and text[pos].isdigit():
                pos += 1
            stroke += int(text[j:pos])
        elif pos < len(text) and (text[pos] in IDS_OPS or ":" in marks):
            node()
        else:
            stroke += 1
        if ":" in marks:
            pieces.setdefault(ch, []).append(list(range(first, stroke)))
            if ch in open_chars:
                open_chars.discard(ch)
            else:
                open_chars.add(ch)

    try:
        node()
    except IndexError:
        return []
    if stroke != n_strokes:
        return []
    out = []
    for ch, ps in pieces.items():
        for a, b in zip(ps[::2], ps[1::2]):
            if a and b and b[0] > a[-1] + 1:
                out.append((ch, tuple(a + b)))
    return out


def separation_features(glyph: cjdata.Glyph, size: int = 128) -> tuple[np.ndarray, np.ndarray]:
    """Per stroke i: gap between strokes[:i+1] and strokes[i+1:], and gap to stroke i-1.

    Pixels at 128px, clipped to 10 and scaled to 0..1 (0 = touching)."""
    from scipy.ndimage import distance_transform_edt

    from geometry import rasterize

    n = len(glyph.strokes)
    masks = [rasterize(glyph.strokes, size, indices=[i]) for i in range(n)]
    dists = [distance_transform_edt(~m) if m.any() else None for m in masks]
    after = np.zeros(n)
    prev = np.zeros(n)
    prefix = np.zeros((size, size), bool)
    suffix_any = [None] * (n + 1)
    acc = np.zeros((size, size), bool)
    for i in range(n - 1, -1, -1):
        suffix_any[i + 1] = acc.copy()
        acc |= masks[i]
    for i in range(n):
        prefix |= masks[i]
        rest = suffix_any[i + 1]
        if i < n - 1 and rest.any() and prefix.any():
            after[i] = distance_transform_edt(~prefix)[rest].min()
        if i > 0 and dists[i - 1] is not None and masks[i].any():
            prev[i] = dists[i - 1][masks[i]].min()
    return np.minimum(after, 10) / 10, np.minimum(prev, 10) / 10


def point_features(glyph: cjdata.Glyph) -> np.ndarray:
    """(strokes*P, 15) per median point:
    x, y, dx, dy, stroke length, stroke idx, point idx,
    top component (0 unknown), sub component, first/last stroke of top component, top IDS op,
    gap after this stroke (prefix vs suffix), gap to previous stroke,
    ':' component id (0 none; see split_components).
    """
    parsed = parse_acjk(glyph.acjk, len(glyph.medians))
    op, comps = parsed if parsed else (0, [(0, 0)] * len(glyph.medians))
    gap_after, gap_prev = separation_features(glyph)
    comp_of = {}
    for ci, (_, idx) in enumerate(split_components(glyph.acjk, len(glyph.medians))[:3], 1):
        for i in idx:
            comp_of.setdefault(i, ci)
    rows = []
    for si, median in enumerate(glyph.medians[:MAX_STROKES]):
        pts = resample(median) / 1024.0
        tangent = np.gradient(pts, axis=0)
        norm = np.linalg.norm(tangent, axis=1, keepdims=True) + 1e-6
        tangent = tangent / norm
        length = float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())
        top, sub = comps[si]
        first = float(si == 0 or comps[si - 1][0] != top)
        last = float(si == len(comps) - 1 or comps[si + 1][0] != top)
        for pi, ((x, y), (dx, dy)) in enumerate(zip(pts, tangent)):
            rows.append([x, y, dx, dy, length, si, pi, top, sub, first, last, op, gap_after[si], gap_prev[si], comp_of.get(si, 0)])
    return np.array(rows, dtype=np.float32)


def point_labels(strokes: list[dict]) -> np.ndarray:
    labels = []
    for s in strokes[:MAX_STROKES]:
        ts = (np.arange(POINTS_PER_STROKE) + 0.5) / POINTS_PER_STROKE
        for t in ts:
            slot = next((seg[0] for seg in s["segments"] if seg[1] <= t < seg[2]), s["segments"][-1][0])
            labels.append(slot)
    return np.array(labels, dtype=np.int64)


@dataclass
class Example:
    char: str
    code: str
    features: np.ndarray
    labels: np.ndarray | None
    structure: int | None
    weight: float = 1.0  # 1.0 for clean transfers (96% agree with hand labels), 0.3 otherwise


def load_examples(transfer_path, only_ok: bool = False) -> list[Example]:
    entries = cjdata.hkcards_entries()
    glyphs = cjdata.animcjk()
    out = []
    for line in open(transfer_path, encoding="utf-8"):
        r = json.loads(line)
        char = r["char"]
        if char not in glyphs or (only_ok and not r["ok"]):
            continue
        entry = entries.get(char)
        structure = structure_of_entry(entry) if entry and entry.code == r["code"] else None
        if structure is not None and structure_length(structure) != len(r["code"]):
            structure = None
        out.append(
            Example(
                char=char,
                code=r["code"],
                features=point_features(glyphs[char]),
                labels=point_labels(r["strokes"]),
                structure=structure,
                weight=1.0 if r["ok"] else 0.3,
            )
        )
    return out
