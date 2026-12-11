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
    component_reopens: int = 0  # second runs where the key owns exactly a ':' component (國's 囗)
    cuts: int = 0  # neighbouring strokes of one AnimCJK component given different keys
    spans: int = 0  # neighbouring strokes of different top-level components given one key
    splits: int = 0
    omits: int = 0
    len_cost: float = 0.0  # -Σ log P(L | letter)
    shape: float = 0.0  # Σ nearest-form distance per key
    extra: dict = field(default_factory=dict)

    def features(self) -> np.ndarray:
        return np.array(
            [
                self.model, self.len_cost, self.shape, self.omits, self.inversions, self.reopens, self.splits,
                self.component_reopens, self.cuts, self.spans,
            ]
        )


def weights_vector(
    w_len, w_shape, omit_pen, order_pen, reopen_pen, split_pen, component_reopen_pen=None, cut_pen=0.0, span_pen=0.0
) -> np.ndarray:
    """component_reopen_pen defaults to reopen_pen (no special treatment of ':' components)."""
    crp = reopen_pen if component_reopen_pen is None else component_reopen_pen
    return np.array([1.0, w_len, w_shape, omit_pen, order_pen, reopen_pen, split_pen, crp, cut_pen, span_pen])


def mark_component_boundaries(cands: list[Candidate], char: str) -> None:
    """cuts / spans against the AnimCJK component tree (top level + one sub level)."""
    from dataset import parse_acjk

    g = cjdata.glyph(char)
    parsed = parse_acjk(g.acjk, len(g.medians)) if g else None
    if not parsed or parsed[0] == 0:
        return
    comps = parsed[1]
    for c in cands:
        major = [max(st, key=lambda seg: seg[2] - seg[1])[0] for st in c.segs]
        cuts = spans = 0
        for i in range(len(major) - 1):
            a, b = major[i], major[i + 1]
            if a < 0 or b < 0:
                continue
            same_top = comps[i][0] == comps[i + 1][0]
            if a != b and same_top and comps[i][1] == comps[i + 1][1]:
                cuts += 1
            if a == b and not same_top:
                spans += 1
        c.cuts, c.spans = cuts, spans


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
    """Length prior on stroke counts, a split stroke counting for its majority key only
    (that is how Priors counted the silver labels)."""
    tables = [priors.len_logp(letter) for letter in code]
    for c in cands:
        counts = [0] * len(code)
        for stroke in c.segs:
            k = max(stroke, key=lambda seg: seg[2] - seg[1])[0]
            if k >= 0:
                counts[k] += 1
        c.len_cost = -sum(tables[k][min(MAX_LEN, n)] for k, n in enumerate(counts))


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


def components_of(char: str) -> list[tuple[int, ...]]:
    from dataset import split_components

    g = cjdata.glyph(char)
    return [idx for _, idx in split_components(g.acjk, len(g.medians))] if g else []


def mark_component_reopens(cands: list[Candidate], comps: list[tuple[int, ...]], K: int) -> None:
    """Move second runs that are exactly a ':' component from reopens to component_reopens."""
    comp_sets = {frozenset(c) for c in comps}
    for c in cands:
        if not c.reopens or not comp_sets:
            continue
        n = 0
        for k in range(K):
            owned = [i for i, stroke in enumerate(c.segs) if any(kk == k for kk, _, _ in stroke)]
            whole = all(len(c.segs[i]) == 1 for i in owned)
            runs = sum(1 for a, b in zip([-2] + owned, owned) if b != a + 1)
            if whole and runs == 2 and frozenset(owned) in comp_sets:
                n += 1
        c.component_reopens = min(n, c.reopens)
        c.reopens -= c.component_reopens


def forced_component_seeds(lp, code, priors, shape, comps, keyed=()) -> list[tuple]:
    """A key owns exactly a given two-run stroke set: every key for each ':' component in
    `comps`, and the given key for each (key, strokes) in `keyed`."""
    from decode import OMIT_PEN, W_LEN, W_SHAPE

    K = len(code)
    seeds = []
    seqs = key_sequences(K)
    jobs = [(comp, k) for comp in comps for k in range(K)] + [(idx, k) for k, idx in keyed]
    for comp, k in jobs:
        inside = np.zeros(lp.shape[0], bool)
        inside[list(comp)] = True
        forced = lp.copy()
        forced[inside, :] = -1e4
        forced[inside, k + 1] = 0.0
        forced[~inside, k + 1] = -1e4
        for seq in seqs:
            if seq.count(k) != 2:
                continue
            _, slots = sequence_decode(forced, code, priors, seq, shape, W_LEN, OMIT_PEN, W_SHAPE)
            if slots is not None and all(slots[i] == k for i in comp):
                seeds.append(tuple(((x, 0.0, 1.0),) for x in slots))
    return seeds


TWO_RUN_MAX_STROKES = 4  # silver: 93% of two-run keys own 2-4 strokes, (2,1) (1,1) (1,2) (3,1) (1,3)
TWO_RUN_TOP = int(__import__("os").environ.get("CJ_TWO_RUN_TOP", 3))  # 0 turns the two-run seeds off


def two_run_sets(S: int) -> list[tuple[int, ...]]:
    """Stroke sets made of two runs with a gap, at most TWO_RUN_MAX_STROKES strokes."""
    out = []
    for a1 in range(S):
        for l1 in range(1, TWO_RUN_MAX_STROKES):
            for a2 in range(a1 + l1 + 1, S):
                for l2 in range(1, TWO_RUN_MAX_STROKES - l1 + 1):
                    if a2 + l2 <= S:
                        out.append(tuple(range(a1, a1 + l1)) + tuple(range(a2, a2 + l2)))
    return out


def two_run_components(lp, code, cost) -> list[tuple[int, tuple[int, ...]]]:
    """Per key, the two-run stroke sets that look most like one of its 輔助字形 (shape) and that
    the model does not rule out: [(key, strokes)]."""
    from decode import W_SHAPE

    S = lp.shape[0]
    sets = two_run_sets(S) if TWO_RUN_TOP else []
    out = []
    for k, letter in enumerate(code):
        scored = []
        for idx in sets:
            model = -float(lp[list(idx), k + 1].sum())
            whole = tuple((i, 0.0, 1.0) for i in idx)
            scored.append((W_SHAPE * cost(whole, letter) + model, idx))
        scored.sort(key=lambda x: x[0])
        out.extend((k, idx) for _, idx in scored[:TWO_RUN_TOP])
    return out


def split_variants(slots: list[int], point_lp: np.ndarray) -> list[tuple]:
    """Whole-stroke labelling -> copies with one stroke at a key boundary split a|b, at every
    allowed boundary: the tagger puts it at 1/4 or 3/4 where the truth is mostly 0.4-0.5,
    so the shape cost picks the boundary."""
    S = len(slots)
    whole = tuple(((s, 0.0, 1.0),) for s in slots)
    keyed = [i for i in range(S) if slots[i] >= 0]
    out = []
    for x, y in zip(keyed, keyed[1:]):
        a, b = slots[x], slots[y]
        if a == b:
            continue
        for s in (x, y):
            for bnd in SPLIT_BOUNDARIES:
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
    comps = components_of(char)
    cost = shape_cost_fn(char)
    keyed = two_run_components(lp, code, cost)
    seeds.extend(forced_component_seeds(lp, code, priors, shape, comps, keyed))
    cands = generate(point_probs, K, seeds)
    mark_component_reopens(cands, comps, K)
    mark_component_boundaries(cands, char)
    add_priors(cands, code, priors)
    add_shapes(cands, char, code, cost)
    return cands


def best(cands: list[Candidate], w: np.ndarray) -> Candidate | None:
    if not cands:
        return None
    costs = np.array([c.features() for c in cands]) @ w
    return cands[int(costs.argmin())]


# Tuned by eval_general.py on silver val + the 268 own-label chars with pipeline.ENSEMBLE
# (3 models with ':' component features + 3 that also hide the stroke index).
# Reported numbers are 2-fold CV (tune on val + half of test, score the other half),
# segment exact on the 268 own-label chars:
#   segment decoder (one in-order run per key)                 43-46%
#   this decoder, 6-model ensemble                             57.1%
#     碼序相反 44%, 一碼兩段 26% (兩段 = ':' 部件 70%), 切筆 6%, 其他 68%
# Splits stay off: on these labels the shape and model costs never favour them yet.
OFF = 1e6  # a penalty that switches a feature off (inf would give 0·inf = nan)
WEIGHTS = weights_vector(3.2, 3.2, 4.0, 2.0, 4.0, OFF, -2.0, 1.0, 1.0)
