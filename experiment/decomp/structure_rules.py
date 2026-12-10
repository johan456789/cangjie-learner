"""Rule-based A/B/C from per-stroke slots (D) + the AnimCJK component tree.

  A  字母 if the code has 1 key and the glyph is one component;
     分體 if the first top-level component owns a key prefix of at most 2 keys
     and the rest owns the remaining keys; otherwise 連體 (整體).
  B  字首 = keys owned by the first top-level component.
  C  字身 divided when its strokes span two sub-components of the second
     top-level component that own disjoint key runs (sizes must be legal).

uv run python structure_rules.py  -> accuracy vs hkcards using silver slots
"""

from __future__ import annotations

import json
from collections import Counter

import cjdata
from dataset import STRUCTURE_INDEX, STRUCTURES, parse_acjk, structure_of_entry


def keys_of(strokes_idx: list[int], slots: list[int]) -> list[int]:
    return sorted({slots[i] for i in strokes_idx if slots[i] >= 0})


def predict_structure(char: str, code: str, slots: list[int]) -> int:
    K = len(code)
    glyph = cjdata.animcjk()[char]
    parsed = parse_acjk(glyph.acjk, len(glyph.medians))
    whole = STRUCTURE_INDEX.get((("整體", K),))
    if K == 1:
        return STRUCTURE_INDEX[(("字母", 1),)] if not parsed or parsed[0] == 0 else whole or 0
    if not parsed or parsed[0] == 0:
        return whole if whole is not None else _fallback(K)
    _, comps = parsed
    first = [i for i, (top, _) in enumerate(comps) if top == 1]
    rest = [i for i, (top, _) in enumerate(comps) if top != 1]
    head = keys_of(first, slots)
    body = keys_of(rest, slots)
    h = len(head)
    if not head or not body or head != list(range(h)) or body != list(range(h, K)) or h > 2:
        return whole if whole is not None else _fallback(K)
    b = K - h
    # divided body: second top component has sub-components owning disjoint key runs
    second = [i for i, (top, _) in enumerate(comps) if top == 2]
    subs = sorted({sub for top, sub in (comps[i] for i in second) if sub > 0})
    if len(subs) >= 2 and len(second) == len(rest):
        sub1 = keys_of([i for i in second if comps[i][1] == subs[0]], slots)
        sub2 = keys_of([i for i in second if comps[i][1] != subs[0]], slots)
        if sub1 and sub2 and max(sub1) < min(sub2):
            key = (("字首", h), ("次字首", len(sub1)), ("次字身", len(sub2)))
            if key in STRUCTURE_INDEX and len(sub1) + len(sub2) == b:
                return STRUCTURE_INDEX[key]
    key = (("字首", h), ("字身", b))
    return STRUCTURE_INDEX.get(key, whole if whole is not None else _fallback(K))


def separated_prefix(char: str, strokes_idx: list[int] | None = None, threshold: float = 0.5) -> int | None:
    """Smallest k such that strokes[:k] and strokes[k:] do not touch (256px raster), else None.

    Geometric reading of 五代's 分體 (parts apart) vs 連體 (parts touching or crossing):
    agrees with hkcards' 整體/分體 on ~90% of characters."""
    import numpy as np
    from scipy.ndimage import distance_transform_edt

    from geometry import rasterize

    glyph = cjdata.glyph(char)
    idx = list(range(len(glyph.strokes))) if strokes_idx is None else strokes_idx
    masks = [rasterize(glyph.strokes, 256, [i]) for i in idx]
    for k in range(1, len(idx)):
        a, b = np.any(masks[:k], axis=0), np.any(masks[k:], axis=0)
        if a.any() and b.any() and distance_transform_edt(~a)[b].min() > threshold:
            return k
    return None


def hybrid_structure(char: str, code: str, structure_probs) -> int:
    """A from geometry (separated stroke prefix), B/C from the model's best 分體 class."""
    import numpy as np

    K = len(code)
    probs = np.array(structure_probs, dtype=float)
    lengths = np.array([sum(n for _, n in s) for s in STRUCTURES])
    kinds = np.array([s[0][0] for s in STRUCTURES])
    probs[lengths != K] = -1
    split = separated_prefix(char) is not None
    if K == 1:
        return int(np.argmax(probs))
    if split:
        probs[kinds != "字首"] = -1
    else:
        probs[kinds == "字首"] = -1
    if probs.max() < 0:
        return int(np.argmax(np.array(structure_probs)))
    return int(np.argmax(probs))


def _fallback(K: int) -> int:
    for i, s in enumerate(STRUCTURES):
        if sum(n for _, n in s) == K:
            return i
    return 0


def main() -> None:
    entries = cjdata.hkcards_entries()
    confusion = Counter()
    correct = total = 0
    kind_ok = 0
    for line in open(cjdata.HERE / "out" / "transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        entry = entries.get(r["char"])
        ref = structure_of_entry(entry) if entry and entry.code == r["code"] else None
        if ref is None:
            continue
        pred = predict_structure(r["char"], r["code"], [s["slot"] for s in r["strokes"]])
        total += 1
        correct += pred == ref
        kind = lambda i: STRUCTURES[i][0][0]  # noqa: E731
        kind_ok += (kind(pred) == "整體") == (kind(ref) == "整體")
        if pred != ref:
            confusion[(STRUCTURES[ref], STRUCTURES[pred])] += 1
    print(f"rule structure (oracle silver D) on {total}: exact {correct / total:.2%}, 整體-vs-分體 {kind_ok / total:.2%}")
    for (ref, pred), c in confusion.most_common(8):
        print(f"  {c:3d}  ref {ref}  pred {pred}")


if __name__ == "__main__":
    main()
