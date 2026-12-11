"""Stroke-level part labels for the A→B→C→D pipeline, derived from per-key labels.

A  structure: 字母 / 整體 / 字首+字身 / 字首+次字首+次字身 (code level, from hkcards)
B  合體字: each stroke → 字首 or 字身
C  divided 字身: each 字身 stroke → 次字首 or 次字身
D  inside each part: each stroke → one of that part's keys (or omitted)

An omitted stroke (no key) still belongs to a part: it takes the part of the nearest
keyed stroke in the same AnimCJK top-level component, else the nearest keyed stroke.

uv run python hier_labels.py   -> label statistics on silver + own labels
"""

from __future__ import annotations

import json
from collections import Counter

import numpy as np

import cjdata
from dataset import STRUCTURES, parse_acjk, structure_of_entry

OUT = cjdata.HERE / "out"
HEAD, BODY, SUBHEAD, SUBBODY, WHOLE = "字首", "字身", "次字首", "次字身", "整體"


def key_roles(structure: int) -> list[str]:
    """Role of each key; 字母/整體 keys are all WHOLE."""
    roles = []
    for role, n in STRUCTURES[structure]:
        roles += [WHOLE if role in ("字母", "整體") else role] * n
    return roles


def kind(structure: int) -> str:
    """A's answer: 整體字 (incl. 字母) / 合體字 with undivided 字身 / 合體字 with divided 字身."""
    roles = {r for r, _ in STRUCTURES[structure]}
    if HEAD not in roles:
        return "整體字"
    return "合體字（字身可分）" if SUBHEAD in roles else "合體字（字身不可分）"


def majority_key(stroke: list) -> int:
    """Key owning most of a stroke (segments are (key, t0, t1); key -1 = omitted)."""
    share = Counter()
    for k, t0, t1 in stroke:
        share[k] += t1 - t0
    return share.most_common(1)[0][0]


def stroke_parts(char: str, segments: list[list], structure: int) -> list[str] | None:
    """Part (WHOLE / 字首 / 次字首 / 次字身 …) of every stroke, by its majority key.
    None when the structure doesn't fit the labels."""
    roles = key_roles(structure)
    keys = [majority_key(st) for st in segments]
    if any(k >= len(roles) for k in keys):
        return None
    parts = [roles[k] if k >= 0 else None for k in keys]
    if all(p is None for p in parts):
        return None
    glyph = cjdata.glyph(char)
    parsed = parse_acjk(glyph.acjk, len(glyph.medians)) if glyph else None
    top = [c[0] for c in parsed[1]] if parsed else [0] * len(parts)
    centers = np.array([np.mean(m, axis=0) for m in glyph.medians])
    for i, p in enumerate(parts):
        if p is not None:
            continue
        keyed = [j for j, q in enumerate(keys) if q >= 0]
        same = [j for j in keyed if top[j] == top[i] and top[i] != 0] or keyed
        j = min(same, key=lambda j: np.linalg.norm(centers[j] - centers[i]))
        parts[i] = roles[keys[j]]
    return parts


def body_of(parts: list[str]) -> list[int]:
    return [i for i, p in enumerate(parts) if p != HEAD]


def load_labelled() -> dict[str, dict]:
    """char -> {code, structure, segments, source} for silver (transfer.jsonl) and own labels;
    own labels win. Only characters whose hkcards structure matches the code."""
    entries = cjdata.hkcards_entries()
    out = {}
    for path, source in ((OUT / "transfer.jsonl", "silver"), (OUT / "own_transfer.jsonl", "own")):
        for line in open(path, encoding="utf-8"):
            r = json.loads(line)
            entry = entries.get(r["char"])
            if not entry or entry.code != r["code"] or cjdata.glyph(r["char"]) is None:
                continue
            structure = structure_of_entry(entry)
            if structure is None:
                continue
            segments = [st["segments"] for st in r["strokes"]]
            if len(segments) != len(cjdata.glyph(r["char"]).medians):
                continue
            out[r["char"]] = {"code": r["code"], "structure": structure, "segments": segments, "source": source, "ok": r.get("ok", True)}
    return out


def main():
    data = load_labelled()
    print(f"labelled chars: {len(data)}  (own {sum(d['source'] == 'own' for d in data.values())})")
    kinds = Counter()
    stats = Counter()
    for char, d in data.items():
        parts = stroke_parts(char, d["segments"], d["structure"])
        k = kind(d["structure"])
        kinds[k] += 1
        if parts is None:
            stats["no fit"] += 1
            continue
        if k == "整體字":
            continue
        roles = key_roles(d["structure"])
        crossing = sum(len({roles[s[0]] for s in st if s[0] >= 0}) > 1 for st in d["segments"])
        stats["B/C stroke split across parts"] += crossing > 0
        head = [i for i, p in enumerate(parts) if p == HEAD]
        stats["B 字首 is a stroke-order prefix"] += head == list(range(len(head)))
        stats["B 字首 contiguous"] += head == list(range(head[0], head[-1] + 1)) if head else 0
        glyph = cjdata.glyph(char)
        parsed = parse_acjk(glyph.acjk, len(glyph.medians))
        if parsed and parsed[0]:
            first = [i for i, c in enumerate(parsed[1]) if c[0] == 1]
            stats["B 字首 = AnimCJK first component"] += head == first
        if k == "合體字（字身可分）":
            stats["C divided"] += 1
            body = body_of(parts)
            sub = [i for i in body if parts[i] == SUBHEAD]
            stats["C 次字首 is a prefix of 字身"] += sub == body[: len(sub)]
    hetero = sum(v for k, v in kinds.items() if k != "整體字")
    print("A kinds:", dict(kinds))
    for k, v in stats.items():
        base = stats["C divided"] if k.startswith("C ") and k != "C divided" else hetero
        print(f"  {k}: {v}/{base} ({v / max(1, base):.1%})")


if __name__ == "__main__":
    main()
