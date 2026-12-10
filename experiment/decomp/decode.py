"""Segment decoder: per-stroke model probabilities + priors learned from silver labels.

The tagger's per-point decisions get the *boundaries* wrong most often (只 rc: 口 gets
2 strokes instead of 3). Two priors fix much of that:

  * length prior P(L | letter): how many strokes a key's part has (口 → 3, 八 → 2, ...);
  * order prior P(order | K): keys usually follow stroke order, but some patterns are
    common (世 pt: the 廿 part is written after 竹's first stroke ...).

Decoding: for each key order seen in training, a DP over strokes in which every key
owns one contiguous run of strokes and strokes between runs may be omitted (-1):

    cost = -Σ log p(stroke slot) - w_len Σ log P(L | letter) + omit_pen · #omitted - log P(order)

Strokes split between two keys are labelled by their majority key here.
"""

from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from itertools import permutations

import numpy as np

MAX_LEN = 16


def key_order(slots: list[int]) -> tuple[int, ...] | None:
    """Order in which keys own their (single) runs; None if some key has two runs."""
    order, last = [], None
    for s in slots:
        if s < 0 or s == last:
            last = s if s >= 0 else last
            continue
        if s in order:
            return None
        order.append(s)
        last = s
    return tuple(order)


class Priors:
    def __init__(self, rows: list[dict], exclude: set[str] = frozenset()):
        lengths: dict[str, Counter] = defaultdict(Counter)
        all_lengths: Counter = Counter()
        orders: dict[int, Counter] = defaultdict(Counter)
        for r in rows:
            if r["char"] in exclude or not r.get("ok"):
                continue
            slots = [s["slot"] for s in r["strokes"]]
            K = len(r["code"])
            order = key_order(slots)
            if order is None or len(order) != K:
                continue
            orders[K][order] += 1
            for k, letter in enumerate(r["code"]):
                n = sum(s == k for s in slots)
                lengths[letter][n] += 1
                all_lengths[n] += 1
        self.lengths = lengths
        self.all_lengths = all_lengths
        self.orders = orders

    def len_logp(self, letter: str) -> np.ndarray:
        """log P(L | letter) for L = 0..MAX_LEN, smoothed towards the overall distribution."""
        base = np.array([self.all_lengths[L] for L in range(MAX_LEN + 1)], float) + 0.5
        base /= base.sum()
        own = np.array([self.lengths[letter][L] for L in range(MAX_LEN + 1)], float)
        p = (own + 3.0 * base) / (own.sum() + 3.0)
        return np.log(p)

    def order_logp(self, K: int) -> dict[tuple[int, ...], float]:
        seen = self.orders.get(K, Counter())
        total = sum(seen.values())
        identity = tuple(range(K))
        out = {identity: math.log((seen[identity] + 1) / (total + 1))}
        for order, c in seen.items():
            if c >= 2:
                out[order] = math.log(c / (total + 1))
        return out

    @classmethod
    def from_file(cls, path, exclude=frozenset()):
        return cls([json.loads(line) for line in open(path, encoding="utf-8")], exclude)


def stroke_logp(point_probs: np.ndarray, points_per_stroke: int = 8) -> np.ndarray:
    """(S, 1+K) mean log-probability per stroke; column 0 = omitted."""
    S = len(point_probs) // points_per_stroke
    lp = np.log(np.clip(point_probs[: S * points_per_stroke], 1e-6, 1.0))
    return lp.reshape(S, points_per_stroke, -1).mean(1)


SHAPE_MAX_RUN = 10


def shape_costs(char: str, code: str, n_strokes: int) -> np.ndarray:
    """(K, S, MAX_LEN+1) shape distance of strokes[i:i+L] to the nearest 輔助字形 of code[k]
    (templates + hand-paired instances of other characters); runs longer than SHAPE_MAX_RUN get
    the largest distance seen."""
    from functools import lru_cache

    from template_search import run_cost_fn

    run_cost = lru_cache(maxsize=None)(run_cost_fn(char))
    out = np.full((len(code), n_strokes, MAX_LEN + 1), np.nan)
    for k, letter in enumerate(code):
        for i in range(n_strokes):
            for L in range(1, min(SHAPE_MAX_RUN, n_strokes - i) + 1):
                out[k, i, L] = run_cost(i, i + L, letter)
    worst = np.nanmax(out) if np.isfinite(out).any() else 0.0
    return np.where(np.isnan(out), worst, out)


def segment_decode(
    lp: np.ndarray,
    code: str,
    priors: Priors,
    w_len: float = 1.0,
    omit_pen: float = 1.0,
    w_order: float = 1.0,
    shape: np.ndarray | None = None,
    w_shape: float = 0.0,
):
    """Best per-stroke slots (-1 = omitted) and its cost; None if there are fewer strokes than keys."""
    S, K = lp.shape[0], len(code)
    neg = -lp
    cum = np.vstack([np.zeros((1, K + 1)), np.cumsum(neg, 0)])  # cum[i, c] = Σ_{s<i} -lp[s, c]
    len_cost = [-w_len * priors.len_logp(letter) for letter in code]
    omit_step = neg[:, 0] + omit_pen
    best_cost, best_slots = math.inf, None
    orders = priors.order_logp(K) if K > 1 else {(0,): 0.0}
    for order, olp in orders.items():
        # dp[j][i]: keys order[:j] placed, strokes[:i] consumed
        dp = np.full((K + 1, S + 1), math.inf)
        back = {}
        dp[0][0] = -w_order * olp
        for j in range(K + 1):
            for i in range(S + 1):
                c = dp[j][i]
                if c == math.inf:
                    continue
                if i < S and c + omit_step[i] < dp[j][i + 1]:
                    dp[j][i + 1] = c + omit_step[i]
                    back[(j, i + 1)] = (j, i, -1)
                if j < K:
                    k = order[j]
                    for L in range(1, min(MAX_LEN, S - i) + 1):
                        cost = c + cum[i + L, k + 1] - cum[i, k + 1] + len_cost[k][L]
                        if shape is not None and w_shape:
                            cost += w_shape * shape[k, i, L]
                        if cost < dp[j + 1][i + L]:
                            dp[j + 1][i + L] = cost
                            back[(j + 1, i + L)] = (j, i, k)
        if dp[K][S] < best_cost:
            best_cost = dp[K][S]
            slots = [0] * S
            j, i = K, S
            while (j, i) != (0, 0):
                pj, pi, k = back[(j, i)]
                for s in range(pi, i):
                    slots[s] = k
                j, i = pj, pi
            best_slots = slots
    return best_slots, best_cost


# Tuned by eval_decode.py on the silver val split (162 chars). On the 268 own-label test chars:
#   argmax decoder (train.decode_strokes)  char exact 40.7%, stroke 79.6%
#   + length prior only                    46.3% / 81.0%
#   + shape cost only                      50.7% / 84.1%
#   + both (these weights)                 52.2% / 84.3%
# The key-order prior never helped, so it is off.
W_LEN, OMIT_PEN, W_ORDER, W_SHAPE = 6.4, 1.0, 0.0, 6.4


def decode_char(code: str, point_probs: np.ndarray, priors: Priors, shape: np.ndarray | None) -> list[list]:
    """Per-stroke segments [(slot, 0, 1)] from the segment decoder; argmax DP as fallback."""
    slots, _ = segment_decode(
        stroke_logp(point_probs), code, priors, W_LEN, OMIT_PEN, W_ORDER, shape=shape, w_shape=W_SHAPE if shape is not None else 0.0
    )
    if slots is None:
        from train import decode_strokes

        return decode_strokes(point_probs, len(code))
    return [[(s, 0.0, 1.0)] for s in slots]
