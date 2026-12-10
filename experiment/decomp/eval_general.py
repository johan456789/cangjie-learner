"""Tune the general decoder (general_decode.py) on silver val, report on own-label test.

uv run python eval_general.py [--model out/model.pt] [--seed 0] [--rebuild]

Metrics (per character set):
  majority exact  every stroke's majority key right (the old metric: blind to split strokes)
  segment exact   every stroke's key sequence right (丈's 撇 must be 十|大)
  point acc       8 points per stroke, labels compared at the same points
Candidates are cached in out/general_candidates.pkl (keyed by model path).
"""

import os

for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_v, "1")

import argparse
import itertools
import json
import pickle
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import cjdata
import train
from decode import Priors
from eval_decode import load_shapes, split
from general_decode import OFF, candidates_for, structure_of, weights_vector

OUT = cjdata.HERE / "out"
TS = (np.arange(8) + 0.5) / 8

_PRIORS = None


def _init(priors):
    global _PRIORS
    _PRIORS = priors


def _job(args):
    char, code, probs, shape = args
    return char, candidates_for(char, code, probs, _PRIORS, shape)


def point_labels(stroke_segs) -> list[int]:
    out = []
    for t in TS:
        out.append(next((s[0] for s in stroke_segs if s[1] <= t < s[2]), stroke_segs[-1][0]))
    return out


def majority(stroke_segs) -> int:
    return max(stroke_segs, key=lambda s: s[2] - s[1])[0]


def metrics(pred, ref) -> tuple[int, int, int, int]:
    """(majority exact, segment exact, points same, points total) for one character."""
    maj = all(majority(p) == majority(r) for p, r in zip(pred, ref))
    seg = all([s[0] for s in p] == [s[0] for s in r] for p, r in zip(pred, ref))
    same = sum(a == b for p, r in zip(pred, ref) for a, b in zip(point_labels(p), point_labels(r)))
    return int(maj), int(seg), same, 8 * len(ref)


_TABLES = {}


def _table(ch, cands, refs):
    """Feature matrix and per-candidate metrics for one character, computed once."""
    if ch not in _TABLES:
        cs = cands[ch]
        feats = np.array([c.features() for c in cs]) if cs else np.zeros((0, 10))
        mets = np.array([metrics(c.segs, refs[ch]) for c in cs]) if cs else np.zeros((0, 4))
        _TABLES[ch] = (feats, mets)
    return _TABLES[ch]


def score(chars, cands, refs, w):
    tot = np.zeros(4)
    for ch in chars:
        feats, mets = _table(ch, cands, refs)
        if len(feats):
            tot += mets[int((feats @ w).argmin())]
        else:
            tot[3] += 8 * len(refs[ch])
    n = len(chars)
    return tot[0] / n, tot[1] / n, tot[2] / tot[3]


def categories(ref, char=None) -> list[str]:
    from general_decode import Candidate, components_of, mark_component_reopens

    K = 1 + max(k for st in ref for k, _, _ in st)
    inv, reo, spl, _, _ = structure_of(tuple(ref), K)
    tags = [t for t, on in (("inverted keys", inv), ("key with two runs", reo), ("split stroke", spl)) if on]
    if reo and char:
        c = Candidate(tuple(ref), reopens=reo)
        mark_component_reopens([c], components_of(char), K)
        if c.component_reopens:
            tags.append("two runs = component")
    return tags or ["plain"]


def by_category(chars, cands, refs, w):
    rows = {}
    for ch in chars:
        feats, mets = _table(ch, cands, refs)
        hit = bool(len(feats)) and mets[int((feats @ w).argmin())][1] == 1
        oracle = bool(len(mets)) and mets[:, 1].max() == 1
        for t in categories(refs[ch], ch):
            r = rows.setdefault(t, [0, 0, 0])
            r[0] += hit
            r[1] += oracle
            r[2] += 1
    for t, (hit, oracle, n) in sorted(rows.items()):
        print(f"    {t:18s} n={n:3d}  segment exact {hit / n:6.1%}  in candidates {oracle / n:6.1%}")


def fmt(m):
    return f"majority {m[0]:.1%}  segment {m[1]:.1%}  point {m[2]:.1%}"


def tune(chars, cands, refs, grid):
    return max(grid, key=lambda p: (lambda m: (m[1], m[2]))(score(chars, cands, refs, weights_vector(*p))))


def cross_validate(vchars, tchars, cands, refs, grid, seed=0):
    """Own labels are gold but few: tune on val + one half of test, score the other half."""
    import random

    order = sorted(tchars)
    random.Random(seed).shuffle(order)
    folds = [order[::2], order[1::2]]
    tot = np.zeros(3)
    cat = {}
    for i in range(2):
        p = tune(vchars + folds[1 - i], cands, refs, grid)
        w = weights_vector(*p)
        m = np.array(score(folds[i], cands, refs, w))
        print(f"  CV fold {i}: weights {p}  held-out {fmt(m)}", flush=True)
        tot += m * len(folds[i])
        for ch in folds[i]:
            feats, mets = _table(ch, cands, refs)
            hit = bool(len(feats)) and mets[int((feats @ w).argmin())][1] == 1
            for t in categories(refs[ch], ch):
                r = cat.setdefault(t, [0, 0])
                r[0] += hit
                r[1] += 1
    print(f"  CV test (held-out halves) {fmt(tot / len(tchars))}")
    for t, (hit, n) in sorted(cat.items()):
        print(f"    CV {t:22s} n={n:3d}  segment exact {hit / n:6.1%}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=str(OUT / "model.pt"), help="comma-separated paths average an ensemble")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--cv", action="store_true", help="also report 2-fold CV: tune on val + half of test, score the other half")
    args = ap.parse_args()

    val, test, own = split(args.seed)
    silver = {}
    for line in open(OUT / "transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        silver[r["char"]] = [tuple(tuple(s) for s in st["segments"]) for st in r["strokes"]]
    refs = {e.char: silver[e.char] for e in val}
    refs.update({e.char: [tuple(tuple(s) for s in st["segments"]) for st in own[e.char]["strokes"]] for e in test})

    cache_path = OUT / "general_candidates.pkl"
    cache = pickle.load(open(cache_path, "rb")) if cache_path.exists() and not args.rebuild else {}
    cands = cache.get(args.model, {})
    todo_ex = [e for e in val + test if e.char not in cands]
    if todo_ex:
        priors = Priors.from_file(OUT / "transfer.jsonl", exclude={e.char for e in val} | set(own))
        models = train.load_models(args.model)
        shapes = load_shapes(todo_ex)
        jobs = [(e.char, e.code, p, shapes[(e.char, e.code)]) for e, p, _ in train.predict_many(models, todo_ex)]
        print(f"generating candidates for {len(jobs)} chars (6 workers)", flush=True)
        t0 = time.time()
        with ProcessPoolExecutor(6, initializer=_init, initargs=(priors,)) as pool:
            for n, (ch, cs) in enumerate(pool.map(_job, jobs, chunksize=4), 1):
                cands[ch] = cs
                if n % 50 == 0 or n == len(jobs):
                    el = time.time() - t0
                    print(f"  candidates {n}/{len(jobs)}  elapsed {el / 60:.1f} min  ETA {el / n * (len(jobs) - n) / 60:.1f} min", flush=True)
        cache[args.model] = cands
        pickle.dump(cache, open(cache_path, "wb"))

    vchars, tchars = [e.char for e in val], [e.char for e in test]
    for name, chars in (("val", vchars), ("test", tchars)):
        oracle = np.mean([any(metrics(c.segs, refs[ch])[1] for c in cands[ch]) for ch in chars])
        print(f"{name}: {len(chars)} chars, {np.mean([len(cands[ch]) for ch in chars]):.0f} candidates each, oracle segment exact {oracle:.1%}")

    base = weights_vector(6.4, 6.4, 1.0, OFF, OFF, OFF)
    print(f"segment decoder (baseline)  val {fmt(score(vchars, cands, refs, base))}")
    print(f"                            test {fmt(score(tchars, cands, refs, base))}")

    # w_len, w_shape and component_reopen settled at 3.2 / 3.2 / -2 in every earlier search
    grid = list(
        itertools.product(
            [3.2], [3.2], [0.5, 1.0, 2.0, 4.0], [0.5, 1.0, 2.0, 4.0, OFF], [0.5, 1.0, 2.0, 4.0, 8.0, OFF],
            [0.5, 1.0, 2.0, 4.0, OFF], [-2.0], [0.0, 0.5, 1.0, 2.0], [0.0, 0.5, 1.0, 2.0],
        )
    )
    )
    print(f"grid: {len(grid)} weight settings", flush=True)
    results = []
    t0 = time.time()
    for n, p in enumerate(grid, 1):
        results.append((score(vchars, cands, refs, weights_vector(*p)), p))
        if n % 500 == 0:
            print(f"  grid {n}/{len(grid)}  elapsed {(time.time() - t0) / 60:.1f} min", flush=True)
    results.sort(key=lambda x: (x[0][1], x[0][2]), reverse=True)
    (v, p) = results[0]
    print(f"best (w_len, w_shape, omit, order, reopen, split, component_reopen, cut, span) = {p}")
    print(f"  val  {fmt(v)}")
    print(f"  test {fmt(score(tchars, cands, refs, weights_vector(*p)))}")
    for name, chars in (("val", vchars), ("test", tchars)):
        print(f"  {name} by reference category (base, then best):")
        by_category(chars, cands, refs, base)
        by_category(chars, cands, refs, weights_vector(*p))
    if args.cv:
        cross_validate(vchars, tchars, cands, refs, grid)
    for label, q in (
        ("no order", (*p[:3], OFF, *p[4:])),
        ("no reopen", (*p[:4], OFF, *p[5:])),
        ("no split", (*p[:5], OFF, *p[6:])),
        ("no component", (*p[:6], p[4], *p[7:])),
        ("no cut/span", (*p[:7], 0.0, 0.0)),
    ):
        print(f"  ablation {label:10s} test {fmt(score(tchars, cands, refs, weights_vector(*q)))}")


if __name__ == "__main__":
    main()
