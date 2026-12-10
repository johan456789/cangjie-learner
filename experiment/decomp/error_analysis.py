"""Where does the tagger go wrong on the own-label test characters?

Buckets each test character by a property of its reference labelling and
reports char-exact accuracy per bucket.
"""

import json
from collections import defaultdict

import torch

import cjdata
import train
from dataset import load_examples
from model import DecompositionModel

own = {}
for line in open(cjdata.HERE / "out" / "own_transfer.jsonl", encoding="utf-8"):
    r = json.loads(line)
    own.setdefault(r["char"], r)
examples = [e for e in load_examples(cjdata.HERE / "out" / "transfer.jsonl") if e.char in own and own[e.char]["code"] == e.code]
model = DecompositionModel().to(train.DEVICE)
model.load_state_dict(torch.load(cjdata.HERE / "out" / "model.pt", map_location=train.DEVICE))

buckets = defaultdict(lambda: [0, 0])
for e, probs, _ in train.predict(model, examples):
    pred = [train.majority(s) for s in train.decode_strokes(probs, len(e.code))]
    ref_strokes = own[e.char]["strokes"]
    ref = [s["slot"] for s in ref_strokes]
    keyed = [s for s in ref if s >= 0]
    tags = []
    tags.append("out-of-order keys" if keyed != sorted(keyed) else "keys in stroke order")
    tags.append("has omitted strokes" if -1 in ref else "no omitted strokes")
    tags.append("has split strokes" if any(len(s["segments"]) > 1 for s in ref_strokes) else "no split strokes")
    n = len(ref)
    tags.append("≤6 strokes" if n <= 6 else "7–11 strokes" if n <= 11 else "≥12 strokes")
    for t in tags:
        buckets[t][0] += pred == ref
        buckets[t][1] += 1
for t, (ok, n) in sorted(buckets.items()):
    print(f"{t:22s} {ok:3d}/{n:3d} = {ok / n:.0%}")
