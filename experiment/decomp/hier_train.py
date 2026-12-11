"""Train the A→B→C stage models (hier_model.HierModel).

A: Transformer control for hier_a_cnn.py (整體字 vs 合體字 from stroke medians only; the
   Cangjie code is not given), with the same characters, folds and report.

uv run python hier_train.py A [--epochs 80]
Writes out/hier_A_tf_fold{i}.pt, out/hier_A_tf_cv.jsonl, out/hier_A_tf_report.json
"""

from __future__ import annotations

import argparse
import json
import random
import time
from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

import cjdata
from dataset import STRUCTURE_INDEX, point_features
from hier_labels import kind
from hier_model import HierModel

OUT = cjdata.HERE / "out"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"


@dataclass
class HExample:
    char: str
    code: str
    features: np.ndarray
    roles: list[int]
    structure: int | None = None
    compound: int | None = None  # A label: 1 合體字, 0 整體字 (incl. 字母)
    groups: np.ndarray | None = None  # per point 1 = first group (字首 / 次字首), 0 = second


def own_chars() -> set[str]:
    return {json.loads(l)["char"] for l in open(OUT / "own_transfer.jsonl", encoding="utf-8")}


def structure_examples() -> list[HExample]:
    out = []
    for line in open(OUT / "structures_4808.jsonl", encoding="utf-8"):
        r = json.loads(line)
        if not r.get("structure") or r["hk_code"] not in r["cangjie5"]:
            continue
        s = STRUCTURE_INDEX.get(tuple((a, b) for a, b in r["structure"]))
        glyph = cjdata.glyph(r["char"])
        if s is None or glyph is None:
            continue
        compound = int(kind(s) != "整體字")
        out.append(HExample(r["char"], "", point_features(glyph), [], structure=s, compound=compound))  # A: no code
    return out


def batchify(examples: list[HExample], augment: bool):
    n = max(len(e.features) for e in examples)
    k = max(len(e.code) for e in examples)  # 0 for A: no key tokens
    b = len(examples)
    feats = torch.zeros(b, n, examples[0].features.shape[1])
    pmask = torch.zeros(b, n, dtype=torch.bool)
    letters = torch.zeros(b, k, dtype=torch.long)
    roles = torch.zeros(b, k, dtype=torch.long)
    kmask = torch.zeros(b, k, dtype=torch.bool)
    compounds = torch.full((b,), -1.0)
    groups = torch.full((b, n), -100.0)
    for i, e in enumerate(examples):
        f = torch.from_numpy(e.features.copy())
        if augment:  # small random affine of the glyph
            a = torch.eye(2) + 0.08 * torch.randn(2, 2)
            t = 0.04 * torch.randn(2)
            d = f[:, 2:4] @ a.T
            f[:, :2] = (f[:, :2] - 0.5) @ a.T + 0.5 + t
            f[:, 2:4] = d / (d.norm(dim=1, keepdim=True) + 1e-6)
        feats[i, : len(f)] = f
        pmask[i, : len(f)] = True
        letters[i, : len(e.code)] = torch.tensor([ord(c) - 97 for c in e.code])
        roles[i, : len(e.code)] = torch.tensor(e.roles)
        kmask[i, : len(e.code)] = True
        if e.compound is not None:
            compounds[i] = e.compound
        if e.groups is not None:
            groups[i, : len(e.groups)] = torch.from_numpy(e.groups.astype(np.float32))
    return [x.to(DEVICE) for x in (feats, pmask, letters, roles, kmask, compounds, groups)]


def train_model(task: str, train: list[HExample], epochs: int, seed: int) -> HierModel:
    random.seed(seed)
    torch.manual_seed(seed)
    model = HierModel(task).to(DEVICE)
    opt = torch.optim.AdamW(model.parameters(), lr=3e-4, weight_decay=0.01)
    steps = epochs * (len(train) // 32 + 1)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=5e-4, total_steps=steps)
    t0 = time.time()
    for epoch in range(epochs):
        model.train()
        random.shuffle(train)
        total = 0.0
        for i in range(0, len(train), 32):
            feats, pmask, letters, roles, kmask, compounds, groups = batchify(train[i : i + 32], augment=True)
            g_logits, c_logits = model(feats, pmask, letters, roles, kmask)
            if task == "A":
                loss = F.binary_cross_entropy_with_logits(c_logits, compounds)
            else:
                valid = groups >= 0
                loss = F.binary_cross_entropy_with_logits(g_logits[valid], groups[valid])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            total += loss.item()
        if epoch % 10 == 0 or epoch == epochs - 1:
            el = time.time() - t0
            print(f"  epoch {epoch + 1}/{epochs}  loss {total / (len(train) / 32):.3f}  elapsed {el / 60:.1f} min  ETA {el / (epoch + 1) * (epochs - epoch - 1) / 60:.1f} min", flush=True)
    return model


def predict_compound(models: list[HierModel], examples: list[HExample]) -> np.ndarray:
    """Mean P(合體字) over an ensemble."""
    out = []
    with torch.no_grad():
        for i in range(0, len(examples), 64):
            batch = batchify(examples[i : i + 64], augment=False)
            probs = []
            for m in models:
                m.eval()
                probs.append(torch.sigmoid(m(*batch[:5])[1]))
            out.append(torch.stack(probs).mean(0).cpu().numpy())
    return np.concatenate(out)


def main():
    """Transformer control for stage A: same characters, folds, one-key rule and report as
    hier_a_cnn.py, so the two are directly comparable."""
    import hier_a_cnn

    ap = argparse.ArgumentParser()
    ap.add_argument("task", choices=["A"])
    ap.add_argument("--epochs", type=int, default=80)
    args = ap.parse_args()

    items = hier_a_cnn.a_items()
    by_char = {e.char: e for e in structure_examples()}
    model_ex = [by_char[it.char] for it in items]
    folds = hier_a_cnn.fold_of([it.char for it in items])
    print(f"A (Transformer): {len(model_ex)} chars given to the model, {hier_a_cnn.FOLDS}-fold CV, device {DEVICE}", flush=True)
    p_compound = {}
    for f in range(hier_a_cnn.FOLDS):
        train = [e for e in model_ex if folds[e.char] != f]
        test = [e for e in model_ex if folds[e.char] == f]
        print(f"fold {f + 1}/{hier_a_cnn.FOLDS}: train {len(train)} held out {len(test)}", flush=True)
        model = train_model("A", train, args.epochs, seed=f)
        torch.save({"config": model.config, "state": model.state_dict()}, OUT / f"hier_A_tf_fold{f}.pt")
        for e, p in zip(test, predict_compound([model], test)):
            p_compound[e.char] = float(p)
        acc = np.mean([(p_compound[e.char] > 0.5) == e.compound for e in test])
        print(f"  fold {f + 1} held-out accuracy {acc:.1%}", flush=True)
    with open(OUT / "hier_A_tf_cv.jsonl", "w", encoding="utf-8") as fh:
        for it in items:
            fh.write(json.dumps({"char": it.char, "compound": it.compound, "p_compound": p_compound.get(it.char)}, ensure_ascii=False) + "\n")
    print(json.dumps(hier_a_cnn.report(items, p_compound, "hier_A_tf"), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
