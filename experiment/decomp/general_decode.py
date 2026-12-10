"""General decoder: out-of-order keys, keys with two stroke runs, strokes split between keys.

decode.segment_decode assumes every key owns one contiguous run of whole strokes, in code
order. That cannot express
  * 內 OB, 世 PT       key order differs from stroke order (先外後內 / 乚 written last)
  * 國 WIRM, 並 TTC    one key's strokes come in two runs (囗 closed by the last stroke)
  * 丈 JK, 丏 MYVS     one stroke shared by two keys (撇 split between 十 and 大)

Decoding is two-stage:
  1. generate: beam search over per-stroke options (whole stroke -> key or omitted, or
     split a|b at the model's best point boundary), with loose structural penalties;
     plus the segment decoder's answer, so nothing it found is lost;
  2. rerank: every candidate gets a feature vector and the final cost is linear in it

     cost = model + w_len·(-log P(lengths)) + w_shape·shape + omit_pen·#omitted
            + order_pen·#inversions + reopen_pen·#second runs + split_pen·#split strokes

With order/reopen/split penalties at +inf this is the segment decoder again, so the
weights tuned on val can only move away from it when that helps.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from functools import cache

import numpy as np

import cjdata
from decode import MAX_LEN, Priors, segment_decode, stroke_logp

POINTS = 8
SPLIT_BOUNDARIES = range(2, 7)  # a split leaves at least 2 of the 8 points to each key
GEN_ORDER, GEN_REOPEN, GEN_SPLIT, GEN_OMIT = 1.0, 2.0, 1.5, 1.0  # beam-only penalties
BEAM, KEEP = 256, 128  # a 4x wider, looser beam found no more references


@dataclass
class Candidate:
    segs: tuple  # per stroke: ((slot, t0, t1), ...); slot -1 = omitted
    model: float = 0.0
    inversions: int = 0
    reopens: int = 0
    splits: int = 0
    omits: int = 0
    len_cost: float = 0.0  # -Σ log P(L | letter)
    shape: float = 0.0  # Σ nearest-form distance per key
    extra: dict = field(default_factory=dict)

    def features(self) -> np.ndarray:
        return np.array([self.model, self.len_cost, self.shape, self.omits, self.inversions, self.reopens, self.splits])


def weights_vector(w_len, w_shape, omit_pen, order_pen, reopen_pen, split_pen) -> np.ndarray:
    return np.array([1.0, w_len, w_shape, omit_pen, order_pen, reopen_pen, split_pen])


def stroke_options(point_lp: np.ndarray, K: int, top_splits: int = 6):
    """Per stroke: [(model cost, segs)] for whole-stroke labels and the best splits."""
    S = point_lp.shape[0]
    out = []
    for s in range(S):
        lp = point_lp[s]  # (8, 1+K)
        opts = [(-float(lp[:, k + 1].mean()), ((k, 0.0, 1.0),)) for k in range(-1, K)]
        cum = np.vstack([np.zeros((1, K + 1)), np.cumsum(lp, 0)])
        splits = []
        for a in range(K):
            for b in range(K):
                if a == b:
                    continue
                best = None
                for bnd in SPLIT_BOUNDARIES:
                    c = -(cum[bnd, a + 1] + cum[POINTS, b + 1] - cum[bnd, b + 1]) / POINTS
                    if best is None or c < best[0]:
                        best = (c, bnd)
                c, bnd = best
                t = bnd / POINTS
                splits.append((float(c), ((a, 0.0, t), (b, t, 1.0))))
        splits.sort(key=lambda x: x[0])
        out.append(opts + splits[:top_splits])
    return out


def structure_of(segs: tuple, K: int):
    """(#inversions, #reopens, #splits, #omits, runs ok) of a labelling."""
    last, opened, runs = None, [], [0] * K
    inversions = reopens = splits = omits = 0
    ok = True
    for stroke in segs:
        if len(stroke) > 1:
            splits += 1
        for k, _, _ in stroke:
            if k < 0:
                omits += 1
                last = None  # an omitted stroke ends the run: 尹 [s, k, -, k] gives k two runs
                continue
            if k == last:
                continue
            if runs[k] == 0:
                inversions += sum(o > k for o in opened)
                opened.append(k)
            runs[k] += 1
            if runs[k] == 2:
                reopens += 1
            elif runs[k] > 2:
                ok = False
            last = k
    return inversions, reopens, splits, omits, ok and all(r > 0 for r in runs)


def generate(point_probs: np.ndarray, K: int, seed_segs: list[tuple] = ()) -> list[Candidate]:
    S = len(point_probs) // POINTS
    point_lp = np.log(np.clip(point_probs[: S * POINTS], 1e-6, 1.0)).reshape(S, POINTS, -1)
    options = stroke_options(point_lp, K)
    # hyp: (beam cost, model cost, segs, last, runs, opened)
    beam = [(0.0, 0.0, (), None, (0,) * K, ())]
    for opts in options:
        nxt = []
        for cost, model, segs, last, runs, opened in beam:
            for c, stroke in opts:
                extra = c
                l, r, o = last, list(runs), list(opened)
                bad = False
                for k, _, _ in stroke:
                    if k < 0:
                        extra += GEN_OMIT
                        l = None
                        continue
                    if k == l:
                        continue
                    if r[k] == 0:
                        extra += GEN_ORDER * sum(x > k for x in o)
                        o.append(k)
                    r[k] += 1
                    if r[k] == 2:
                        extra += GEN_REOPEN
                    elif r[k] > 2:
                        bad = True
                    l = k
                if bad:
                    continue
                if len(stroke) > 1:
                    extra += GEN_SPLIT
                nxt.append((cost + extra, model + c, segs + (stroke,), l, tuple(r), tuple(o)))
        nxt.sort(key=lambda h: h[0])
        beam = nxt[:BEAM]
    finals = [h for h in beam if all(x > 0 for x in h[4])][:KEEP]
    seen, out = set(), []
    for h in finals:
        if h[2] not in seen:
            seen.add(h[2])
            out.append(Candidate(h[2], model=h[1]))
    for segs in seed_segs:
        if segs not in seen and len(segs) == S:
            seen.add(segs)
            model = sum(_model_cost(point_lp[s], stroke) for s, stroke in enumerate(segs))
            out.append(Candidate(segs, model=model))
    for c in out:
        c.inversions, c.reopens, c.splits, c.omits, _ = structure_of(c.segs, K)
    return out


def _model_cost(lp: np.ndarray, stroke: tuple) -> float:
    total = 0.0
    for k, t0, t1 in stroke:
        a, b = round(t0 * POINTS), round(t1 * POINTS)
        total += lp[a:b, k + 1].sum()
    return -total / POINTS


def parts_of(segs: tuple, k: int) -> tuple:
    return tuple((i, t0, t1) for i, stroke in enumerate(segs) for kk, t0, t1 in stroke if kk == k)


def add_priors(cands: list[Candidate], code: str, priors: Priors) -> None:
    tables = [priors.len_logp(letter) for letter in code]
    for c in cands:
        total = 0.0
        for k in range(len(code)):
            n = min(MAX_LEN, len({i for i, _, _ in parts_of(c.segs, k)}))
            total -= tables[k][n]
        c.len_cost = total


# ----------------------------------------------------------------------------- shape


def parts_mask(char: str, parts: tuple, size: int = 128) -> np.ndarray:
    """Raster of strokes (whole or the [t0, t1) part along the median) at the template-search size."""
    from geometry import densify_median, rasterize

    glyph = cjdata.glyph(char)
    whole = [i for i, t0, t1 in parts if t0 == 0.0 and t1 == 1.0]
    mask = rasterize(glyph.strokes, size, indices=whole) if whole else np.zeros((size, size), bool)
    scale = size / 1024
    for i, t0, t1 in parts:
        if t0 == 0.0 and t1 == 1.0:
            continue
        m = rasterize(glyph.strokes, size, indices=[i])
        ys, xs = np.nonzero(m)
        med = densify_median(glyph.medians[i], step=4.0) * scale
        n = len(med)
        lo, hi = int(t0 * n), int(math.ceil(t1 * n))
        d = (xs[:, None] - med[None, :, 0]) ** 2 + (ys[:, None] - med[None, :, 1]) ** 2
        nearest = d.argmin(1)
        own = (nearest >= lo) & (nearest < hi)
        mask[ys[own], xs[own]] = True
    return mask


def shape_cost_fn(char: str):
    from form_matcher import Shape, _normalize, feature_distance, forms_by_letter, instance_shapes, template_shape

    instances = instance_shapes()

    @cache
    def cost(parts: tuple, letter: str) -> float:
        raw = parts_mask(char, parts)
        run = Shape(raw, _normalize(raw))
        best = 1e9
        for file in forms_by_letter().get(letter, []):
            t = template_shape(file)
            if t is not None:
                best = min(best, feature_distance(run, t))
            for inst_char, inst in instances.get(file, []):
                if inst_char != char:
                    best = min(best, feature_distance(run, inst))
        return min(best, 60.0)  # empty / degenerate masks

    return cost


def add_shapes(cands: list[Candidate], char: str, code: str, cost=None) -> None:
    cost = cost or shape_cost_fn(char)
    for c in cands:
        c.shape = sum(cost(parts_of(c.segs, k), letter) for k, letter in enumerate(code))


# ----------------------------------------------------------------------------- decode


def sequence_decode(lp, code, priors, seq, shape, w_len, omit_pen, w_shape, w_model=1.0):
    """Best labelling where key runs come in the order `seq` (a key may appear twice: its two
    runs then get no length/shape term here, the rerank scores their union). Returns (cost, slots)."""
    S, K = lp.shape[0], len(code)
    neg = -w_model * lp
    cum = np.vstack([np.zeros((1, K + 1)), np.cumsum(neg, 0)])
    twice = {k for k in seq if seq.count(k) > 1}
    run_extra = []  # per key: (S, MAX_LEN+1) length + shape term
    for k, letter in enumerate(code):
        if k in twice:
            run_extra.append(np.zeros((S, MAX_LEN + 1)))
            continue
        e = np.tile(-w_len * priors.len_logp(letter), (S, 1))
        if shape is not None and w_shape:
            e = e + w_shape * shape[k, :, : MAX_LEN + 1]
        run_extra.append(e)
    omit_step = neg[:, 0] + omit_pen
    J = len(seq)
    dp = np.full((J + 1, S + 1), math.inf)
    back = {}
    dp[0, 0] = 0.0
    for j in range(J + 1):
        for i in range(S + 1):
            c = dp[j, i]
            if c == math.inf:
                continue
            if i < S and c + omit_step[i] < dp[j, i + 1]:
                dp[j, i + 1] = c + omit_step[i]
                back[(j, i + 1)] = (j, i, -1)
            if j < J:
                k = seq[j]
                Lmax = min(MAX_LEN, S - i)
                if Lmax < 1:
                    continue
                Ls = np.arange(1, Lmax + 1)
                costs = c + cum[i + Ls, k + 1] - cum[i, k + 1] + run_extra[k][i, Ls]
                for L, cost in zip(Ls, costs):
                    if cost < dp[j + 1, i + L]:
                        dp[j + 1, i + L] = cost
                        back[(j + 1, i + int(L))] = (j, i, k)
    if dp[J, S] == math.inf:
        return math.inf, None
    slots = [0] * S
    j, i = J, S
    while (j, i) != (0, 0):
        pj, pi, k = back[(j, i)]
        for s in range(pi, i):
            slots[s] = k
        j, i = pj, pi
    return float(dp[J, S]), slots


def key_sequences(K: int) -> list[tuple[int, ...]]:
    """Every key order, plus identity / adjacent-swap orders with one key given a second run."""
    from itertools import permutations

    seqs = list(permutations(range(K)))
    bases = [tuple(range(K))] + [tuple(range(a)) + (a + 1, a) + tuple(range(a + 2, K)) for a in range(K - 1)]
    for base in bases:
        for p, k in enumerate(base):
            for q in range(p + 2, K + 1):
                seqs.append(base[:q] + (k,) + base[q:])
    return seqs


def split_variants(slots: list[int], point_lp: np.ndarray) -> list[tuple]:
    """Whole-stroke labelling -> copies with one stroke at a key boundary split a|b."""
    S = len(slots)
    whole = tuple(((s, 0.0, 1.0),) for s in slots)
    keyed = [i for i in range(S) if slots[i] >= 0]
    out = []
    for x, y in zip(keyed, keyed[1:]):
        a, b = slots[x], slots[y]
        if a == b:
            continue
        for s in (x, y):
            lp = point_lp[s]
            bnd = max(SPLIT_BOUNDARIES, key=lambda t: lp[:t, a + 1].sum() + lp[t:, b + 1].sum())
            t = bnd / POINTS
            out.append(whole[:s] + (((a, 0.0, t), (b, t, 1.0)),) + whole[s + 1 :])
    return out


def candidates_for(char: str, code: str, point_probs: np.ndarray, priors: Priors, shape: np.ndarray | None = None) -> list[Candidate]:
    """Candidates with features: beam search ∪ DP over every key sequence ∪ split variants."""
    from decode import OMIT_PEN, W_LEN, W_SHAPE, shape_costs

    S, K = len(point_probs) // POINTS, len(code)
    if shape is None:
        shape = shape_costs(char, code, S)
    lp = stroke_logp(point_probs)
    point_lp = np.log(np.clip(point_probs[: S * POINTS], 1e-6, 1.0)).reshape(S, POINTS, -1)
    dp_results, shape_only = [], []
    for seq in key_sequences(K):
        cost, slots = sequence_decode(lp, code, priors, seq, shape, W_LEN, OMIT_PEN, W_SHAPE)
        if slots is not None:
            dp_results.append((cost, slots))
        # the tagger leans hard on stroke order (內 gets b b b b): let shape alone propose too
        if len(set(seq)) == len(seq):
            cost, slots = sequence_decode(lp, code, priors, seq, shape, W_LEN, 1.0, W_SHAPE, w_model=0.0)
            if slots is not None:
                shape_only.append((cost, slots))
    dp_results.sort(key=lambda x: x[0])
    shape_only.sort(key=lambda x: x[0])
    seeds = [tuple(((s, 0.0, 1.0),) for s in slots) for _, slots in dp_results + shape_only[:20]]
    for _, slots in dp_results[:10]:
        seeds.extend(split_variants(slots, point_lp))
    cands = generate(point_probs, K, seeds)
    add_priors(cands, code, priors)
    add_shapes(cands, char, code)
    return cands


def best(cands: list[Candidate], w: np.ndarray) -> Candidate | None:
    if not cands:
        return None
    costs = np.array([c.features() for c in cands]) @ w
    return cands[int(costs.argmin())]


# Tuned by eval_general.py on silver val (162 chars) with the 5-model ensemble
# (pipeline.ENSEMBLE); on the 268 own-label test chars, segment exact:
#   segment decoder (one in-order run per key)     45%
#   these weights                                  57.8%  (inverted keys 50%, two runs 23%, split 6%)
# Val never rewards split strokes (12 val chars have one), so splits stay off.
OFF = 1e6  # a penalty that switches a feature off (inf would give 0·inf = nan)
WEIGHTS = weights_vector(3.2, 6.4, 2.0, 4.0, 4.0, OFF)
