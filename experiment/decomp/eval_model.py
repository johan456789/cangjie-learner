"""Score a saved model on the own-label test characters, with optional TTA.

uv run python eval_model.py [--tta 8] [--model out/model.pt]
"""

import argparse
import json
import random

import torch

import cjdata
import train
from dataset import STRUCTURES, load_examples
from model import DecompositionModel
from structure_rules import hybrid_structure

ap = argparse.ArgumentParser()
ap.add_argument("--tta", type=int, default=1)
ap.add_argument("--model", default=str(cjdata.HERE / "out" / "model.pt"))
ap.add_argument("--hybrid", action="store_true", help="A from geometry, B/C from the model")
args = ap.parse_args()
random.seed(0)
torch.manual_seed(0)
own = {}
for line in open(cjdata.HERE / "out" / "own_transfer.jsonl", encoding="utf-8"):
    r = json.loads(line)
    own.setdefault(r["char"], r)
examples = [e for e in load_examples(cjdata.HERE / "out" / "transfer.jsonl") if e.char in own and own[e.char]["code"] == e.code]
model = DecompositionModel().to(train.DEVICE)
model.load_state_dict(torch.load(args.model, map_location=train.DEVICE))
same = total = exact = s_ok = s_n = a_ok = 0
for e, probs, s_pred in train.predict(model, examples, tta=args.tta):
    strokes = train.decode_strokes(probs, len(e.code))
    ref = [s["slot"] for s in own[e.char]["strokes"]]
    a, b = train.score(strokes, ref)
    same, total, exact = same + a, total + b, exact + (a == b)
    if args.hybrid:
        s_pred = hybrid_structure(e.char, e.code, train.last_structure_probs[e.char])
    if e.structure is not None:
        s_n += 1
        s_ok += STRUCTURES[s_pred] == STRUCTURES[e.structure]
        a_ok += (STRUCTURES[s_pred][0][0] == "字首") == (STRUCTURES[e.structure][0][0] == "字首")
print(f"test chars {len(examples)} tta={args.tta}: D stroke {same / total:.2%}, D char exact {exact / len(examples):.2%}, ABC {s_ok / max(s_n, 1):.2%}, A {a_ok / max(s_n, 1):.2%}")
