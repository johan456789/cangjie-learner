"""Tune the segment decoder (decode.py) on silver val, report on own-label test.

uv run python eval_decode.py [--model out/model.pt] [--seed 0]
The val split is rebuilt exactly as train.py does for the given seed.
"""

import argparse
import itertools
import json
import random

import torch

import cjdata
import train
from decode import Priors, segment_decode, stroke_logp
from model import DecompositionModel

OUT = cjdata.HERE / "out"


def split(seed):
    from dataset import load_examples

    random.seed(seed)
    examples = load_examples(OUT / "transfer.jsonl")
    own = {}
    for line in open(OUT / "own_transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        own.setdefault(r["char"], r)
    pool = [e for e in examples if e.char not in own]
    random.shuffle(pool)
    n_val = max(1, len(pool) // 10)
    test = [e for e in examples if e.char in own and own[e.char]["code"] == e.code]
    return pool[:n_val], test, own


def silver_slots():
    return {json.loads(l)["char"]: [s["slot"] for s in json.loads(l)["strokes"]] for l in open(OUT / "transfer.jsonl", encoding="utf-8")}


def _shape(args):
    import os

    os.environ.setdefault("OMP_NUM_THREADS", "1")
    from decode import shape_costs

    char, code, n = args
    return char, shape_costs(char, code, n)


def load_shapes(examples):
    """Shape cost arrays per char, cached in out/shape_costs.pkl (built from repo data + AnimCJK)."""
    import pickle
    from concurrent.futures import ProcessPoolExecutor

    path = OUT / "shape_costs.pkl"
    cache = pickle.load(open(path, "rb")) if path.exists() else {}
    todo = [(e.char, e.code, len(cjdata.glyph(e.char).strokes)) for e in examples if (e.char, e.code) not in cache]
    if todo:
        with ProcessPoolExecutor(6) as pool:
            for (char, code, _), arr in zip(todo, pool.map(_shape, todo)):
                cache[(char, code)] = arr[1]
        pickle.dump(cache, open(path, "wb"))
    return cache


SHAPES = {}


def evaluate(preds, refs, params, priors):
    exact = same = total = 0
    for (e, probs), ref in zip(preds, refs):
        if params is None:
            pred = [train.majority(s) for s in train.decode_strokes(probs, len(e.code))]
        else:
            *base, w_shape = params
            pred, _ = segment_decode(stroke_logp(probs), e.code, priors, *base, shape=SHAPES.get((e.char, e.code)), w_shape=w_shape)
            if pred is None:  # fewer strokes than keys (one stroke split between keys)
                pred = [train.majority(s) for s in train.decode_strokes(probs, len(e.code))]
        exact += pred == ref
        same += sum(a == b for a, b in zip(pred, ref))
        total += len(ref)
    return exact / len(refs), same / total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default=str(OUT / "model.pt"))
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()
    val, test, own = split(args.seed)
    silver = silver_slots()
    val_clean = val  # all of val: the clean subset (61 chars) overfits the weight search
    priors = Priors.from_file(OUT / "transfer.jsonl", exclude={e.char for e in val} | set(own))
    model = DecompositionModel().to(train.DEVICE)
    model.load_state_dict(torch.load(args.model, map_location=train.DEVICE))
    pv = [(e, p) for e, p, _ in train.predict(model, val_clean)]
    pt = [(e, p) for e, p, _ in train.predict(model, test)]
    rv = [silver[e.char] for e, _ in pv]
    rt = [[s["slot"] for s in own[e.char]["strokes"]] for e, _ in pt]
    SHAPES.update(load_shapes([e for e, _ in pv] + [e for e, _ in pt]))
    print(f"current decoder  val_clean exact/stroke {evaluate(pv, rv, None, priors)}  test {evaluate(pt, rt, None, priors)}")
    best = None
    for params in itertools.product([0.0, 0.8, 1.6, 3.2, 6.4], [1.0, 2.0, 4.0], [0.0], [0.0, 0.8, 1.6, 3.2, 6.4, 12.8]):
        v = evaluate(pv, rv, params, priors)
        if best is None or v > best[0]:
            best = (v, params)
    v, params = best
    print(f"segment decoder (w_len, omit_pen, w_order, w_shape)={params}  val_clean {v}  test {evaluate(pt, rt, params, priors)}")
    for p in [(params[0], params[1], 0.0, 0.0), (0.0, params[1], 0.0, params[3])]:
        print(f"  ablation {p}: test {evaluate(pt, rt, p, priors)}")


if __name__ == "__main__":
    main()
