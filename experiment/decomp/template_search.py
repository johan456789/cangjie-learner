"""Training-free baseline for D: split the stroke sequence into one contiguous
run per key (plus optional omitted strokes) so every run looks like a
輔助字形 of its key letter.

DP over (strokes consumed, keys emitted):
  run strokes[i:j] -> key k   cost = best shape distance to letter code[k]
  skip strokes[i]  (omitted)  cost = OMIT_COST
Shape distance = min over the letter's templates and hand-paired instances
(form_matcher). Splits inside a stroke and out-of-order keys (世) are not
representable here, by design.

uv run python template_search.py   -> scores on the own-label test characters
"""

from __future__ import annotations

import json
import sys
from functools import lru_cache

import numpy as np

import cjdata
from form_matcher import Shape, _normalize, feature_distance, forms_by_letter, instance_shapes, template_shape
from geometry import rasterize

OMIT_COST = 7.0
MAX_RUN = 10


def run_cost_fn(char: str):
    """run_cost(i, j, letter): shape distance of strokes[i:j] to the letter's nearest form
    (templates + instances from other characters)."""
    glyph = cjdata.glyph(char)
    instances = instance_shapes()

    def run_cost(i: int, j: int, letter: str) -> float:
        raw = rasterize(glyph.strokes, 128, indices=list(range(i, j)))
        run = Shape(raw, _normalize(raw))
        best = 1e9
        for file in forms_by_letter().get(letter, []):
            t = template_shape(file)
            if t is not None:
                best = min(best, feature_distance(run, t))
            for inst_char, inst in instances.get(file, []):
                if inst_char != char:
                    best = min(best, feature_distance(run, inst))
        return best

    return run_cost


def run_search(char: str, code: str) -> list[int]:
    glyph = cjdata.animcjk()[char]
    n, K = len(glyph.strokes), len(code)
    run_cost = lru_cache(maxsize=None)(run_cost_fn(char))

    INF = float("inf")
    cost = np.full((n + 1, K + 1), INF)
    back: dict[tuple[int, int], tuple[int, int, int]] = {}
    cost[0, 0] = 0.0
    for i in range(n + 1):
        for k in range(K + 1):
            if cost[i, k] == INF or i == n:
                continue
            # omit stroke i
            if cost[i, k] + OMIT_COST < cost[i + 1, k]:
                cost[i + 1, k] = cost[i, k] + OMIT_COST
                back[(i + 1, k)] = (i, k, -1)
            if k == K:
                continue
            for j in range(i + 1, min(n, i + MAX_RUN) + 1):
                c = cost[i, k] + run_cost(i, j, code[k])
                if c < cost[j, k + 1]:
                    cost[j, k + 1] = c
                    back[(j, k + 1)] = (i, k, k)
    labels = [-1] * n
    state = (n, K)
    if cost[n, K] == INF:
        return [min(K - 1, s * K // n) for s in range(n)]
    while state != (0, 0):
        i, k, key = back[state]
        if key >= 0:
            for s in range(i, state[0]):
                labels[s] = key
        state = (i, k)
    return labels


def main() -> None:
    own = {}
    for line in open(cjdata.HERE / "out" / "own_transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        own.setdefault(r["char"], r)
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 90
    same = total = exact = n = 0
    for char, r in list(own.items())[:limit]:
        if char not in cjdata.animcjk():
            continue
        pred = run_search(char, r["code"])
        ref = [s["slot"] for s in r["strokes"]]
        s = sum(a == b for a, b in zip(pred, ref))
        same += s
        total += len(ref)
        exact += s == len(ref)
        n += 1
    print(f"template search on {n} own-label chars: stroke acc {same / total:.2%}, char exact {exact / n:.2%}")


if __name__ == "__main__":
    main()
