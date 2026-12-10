"""Train the decomposition tagger on hkcards-transferred silver labels.

Held out:
  * test  = characters that also have the project's own hand labels
            (scored against the own-label transfer: an independent source)
  * val   = 10% of the rest (scored against silver labels)

uv run python train.py [--epochs 200]
Writes out/model.pt, out/predictions.jsonl, out/train_report.json
"""

from __future__ import annotations

import argparse
import json
import random

import numpy as np
import torch
import torch.nn.functional as F

import cjdata
from dataset import STRUCTURES, Example, load_examples
from model import DecompositionModel
from transfer import decode_assignment, _stroke_options

OUT = cjdata.HERE / "out"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"


def batchify(examples: list[Example], augment: bool):
    n = max(len(e.features) for e in examples)
    k = max(len(e.code) for e in examples)
    b = len(examples)
    feats = torch.zeros(b, n, examples[0].features.shape[1])
    pmask = torch.zeros(b, n, dtype=torch.bool)
    labels = torch.full((b, n), -100, dtype=torch.long)
    letters = torch.zeros(b, k, dtype=torch.long)
    kmask = torch.zeros(b, k, dtype=torch.bool)
    structures = torch.full((b,), -100, dtype=torch.long)
    weights = torch.ones(b)
    for i, e in enumerate(examples):
        f = torch.from_numpy(e.features.copy())
        if augment:
            a = torch.eye(2) + 0.08 * torch.randn(2, 2)
            t = 0.04 * torch.randn(2)
            xy = (f[:, :2] - 0.5) @ a.T + 0.5 + t
            d = f[:, 2:4] @ a.T
            f[:, :2], f[:, 2:4] = xy, d / (d.norm(dim=1, keepdim=True) + 1e-6)
        feats[i, : len(f)] = f
        pmask[i, : len(f)] = True
        if e.labels is not None:
            labels[i, : len(e.labels)] = torch.from_numpy(e.labels) + 1  # -1 omit -> 0
        letters[i, : len(e.code)] = torch.tensor([ord(c) - 97 for c in e.code])
        kmask[i, : len(e.code)] = True
        if e.structure is not None:
            structures[i] = e.structure
        weights[i] = e.weight
    return [x.to(DEVICE) for x in (feats, pmask, labels, letters, kmask, structures, weights)]


last_structure_probs: dict = {}  # char -> structure probabilities from the latest predict()


def predict(model, examples: list[Example], batch: int = 64, tta: int = 1):
    """Slot probabilities and structure per example; tta>1 averages over jittered copies."""
    model.eval()
    results = []
    with torch.no_grad():
        for i in range(0, len(examples), batch):
            chunk = examples[i : i + batch]
            probs_sum = s_sum = None
            for t in range(tta):
                feats, pmask, _, letters, kmask, _, _ = batchify(chunk, augment=t > 0)
                slot_logits, s_logits = model(feats, pmask, letters, kmask)
                p, s = slot_logits.softmax(-1), s_logits.softmax(-1)
                probs_sum = p if probs_sum is None else probs_sum + p
                s_sum = s if s_sum is None else s_sum + s
            probs = (probs_sum / tta).cpu().numpy()
            s_probs = (s_sum / tta).cpu().numpy()
            s_pred = s_probs.argmax(-1)
            for j, e in enumerate(chunk):
                n = len(e.features)
                results.append((e, probs[j, :n, : 1 + len(e.code)], int(s_pred[j])))
                last_structure_probs[e.char] = s_probs[j]
    return results


def load_models(paths) -> list:
    """One model per path (a comma-separated string works too)."""
    if isinstance(paths, str):
        paths = [x for x in paths.split(",") if x]
    models = []
    for path in paths:
        saved = torch.load(path, map_location=DEVICE)
        if "config" in saved:  # {"config", "state"}; older files are a bare state dict
            m = DecompositionModel(**saved["config"]).to(DEVICE)
            m.load_state_dict(saved["state"])
        else:
            m = DecompositionModel().to(DEVICE)
            m.load_state_dict(saved)
        models.append(m)
    return models


def predict_many(models: list, examples: list[Example], batch: int = 64):
    """predict() averaged over an ensemble: slot and structure probabilities are means."""
    if len(models) == 1:
        return predict(models[0], examples, batch)
    runs, structs = [], []
    for m in models:
        runs.append(predict(m, examples, batch))
        structs.append({e.char: last_structure_probs[e.char].copy() for e in examples})
    out = []
    for i, e in enumerate(examples):
        probs = np.mean([r[i][1] for r in runs], axis=0)
        s_probs = np.mean([st[e.char] for st in structs], axis=0)
        last_structure_probs[e.char] = s_probs
        out.append((e, probs, int(s_probs.argmax())))
    return out


def decode_strokes(point_probs: np.ndarray, n_keys: int, points_per_stroke: int = 8):
    """Per-stroke segments with the same DP used for transfer (every key gets a stroke)."""
    labels = point_probs.argmax(-1) - 1
    options = []
    for s in range(len(labels) // points_per_stroke):
        options.append(_stroke_options(labels[s * points_per_stroke : (s + 1) * points_per_stroke], n_keys))
    return decode_assignment(options, n_keys)


def majority(segments) -> int:
    return max(segments, key=lambda x: x[2] - x[1])[0]


def score(pred_strokes: list[list], ref_slots: list[int]):
    pred = [majority(s) for s in pred_strokes]
    same = sum(p == r for p, r in zip(pred, ref_slots))
    return same, len(ref_slots)


def baseline_strokes(n_strokes: int, n_keys: int) -> list[int]:
    return [min(n_keys - 1, i * n_keys // n_strokes) for i in range(n_strokes)]


def is_hard(e: Example) -> bool:
    """Keys not in stroke order, a key with two runs, or a stroke split between keys."""
    from decode import key_order

    strokes = e.labels.reshape(-1, 8)
    if any(len({int(x) for x in s if x >= 0}) > 1 for s in strokes):
        return True
    slots = [int(np.bincount(s + 1).argmax()) - 1 for s in strokes]
    order = key_order(slots)
    return order is None or order != tuple(range(len(order)))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=200)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--init-seed", type=int, default=None, help="weights/shuffle seed (default: --seed); the split always uses --seed")
    ap.add_argument("--d", type=int, default=128)
    ap.add_argument("--layers", type=int, default=4)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--tag", default="", help="suffix for model/report files")
    ap.add_argument("--no-stroke-index", action="store_true", help="hide the absolute stroke number from the model")
    ap.add_argument("--split-component", action="store_true", help="give the model each stroke's ':' component")
    ap.add_argument("--clean-only", action="store_true", help="train only on transfers flagged ok")
    ap.add_argument("--hard-weight", type=float, default=1.0, help="weight multiplier for out-of-order / two-run / split-stroke characters")
    args = ap.parse_args()
    random.seed(args.seed)
    torch.manual_seed(args.seed)

    examples = load_examples(OUT / "transfer.jsonl")
    own_rows = [json.loads(l) for l in open(OUT / "own_transfer.jsonl", encoding="utf-8")]
    own_by_char: dict[str, dict] = {}
    for r in own_rows:
        own_by_char.setdefault(r["char"], r)
    test_chars = set(own_by_char)
    pool = [e for e in examples if e.char not in test_chars]
    random.shuffle(pool)
    n_val = max(1, len(pool) // 10)
    val, train = pool[:n_val], pool[n_val:]
    if args.init_seed is not None:  # same split, different initialisation (ensembles)
        random.seed(args.init_seed)
        torch.manual_seed(args.init_seed)
    if args.clean_only:
        train = [e for e in train if e.weight == 1.0]
    test = [e for e in examples if e.char in test_chars and own_by_char[e.char]["code"] == e.code]
    if args.hard_weight != 1.0:
        hard = [e for e in train if is_hard(e)]
        for e in hard:
            e.weight *= args.hard_weight
        print(f"hard examples x{args.hard_weight}: {len(hard)}/{len(train)}")
    print(f"train {len(train)} val {len(val)} test {len(test)} device {DEVICE}")

    model = DecompositionModel(
        d=args.d, layers=args.layers, dropout=args.dropout, stroke_index=not args.no_stroke_index, split_component=args.split_component
    ).to(DEVICE)
    opt = torch.optim.AdamW(model.parameters(), lr=3e-4, weight_decay=0.01)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=5e-4, total_steps=args.epochs * (len(train) // 32 + 1))
    for epoch in range(args.epochs):
        model.train()
        random.shuffle(train)
        total = 0.0
        for i in range(0, len(train), 32):
            feats, pmask, labels, letters, kmask, structures, weights = batchify(train[i : i + 32], augment=True)
            slot_logits, s_logits = model(feats, pmask, letters, kmask)
            per_point = F.cross_entropy(slot_logits.transpose(1, 2), labels, ignore_index=-100, reduction="none")
            valid = (labels != -100).float()
            slot_loss = ((per_point * valid).sum(1) / valid.sum(1).clamp(min=1) * weights).mean()
            s_loss = F.cross_entropy(s_logits, structures, ignore_index=-100) if (structures != -100).any() else 0.0
            loss = slot_loss + 0.5 * s_loss
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            total += float(loss)
        if epoch % 25 == 0 or epoch == args.epochs - 1:
            print(f"epoch {epoch} loss {total / (len(train) / 32):.3f}", flush=True)

    report = {}
    val_ok = [e for e in val if e.weight == 1.0]
    for name, split in (("val", val), ("val_clean", val_ok), ("test", test)):
        stroke_same = stroke_total = char_exact = s_correct = s_total = 0
        a_ok = b_ok = c_ok = n_split = 0
        base_same = base_total = 0
        for e, probs, s_pred in predict(model, split):
            strokes = decode_strokes(probs, len(e.code))
            if name == "test":
                ref = [s["slot"] for s in own_by_char[e.char]["strokes"]]
            else:
                ref = []
                for s in range(len(e.labels) // 8):
                    vals, counts = np.unique(e.labels[s * 8 : (s + 1) * 8], return_counts=True)
                    ref.append(int(vals[counts.argmax()]))
            same, tot = score(strokes, ref)
            stroke_same += same
            stroke_total += tot
            char_exact += same == tot
            b = baseline_strokes(len(ref), len(e.code))
            base_same += sum(x == y for x, y in zip(b, ref))
            base_total += len(ref)
            if e.structure is not None:
                s_total += 1
                s_correct += s_pred == e.structure
                ref_s, pred_s = STRUCTURES[e.structure], STRUCTURES[s_pred]
                is_split = ref_s[0][0] == "字首"
                a_ok += is_split == (pred_s[0][0] == "字首")
                if is_split:
                    n_split += 1
                    b_ok += pred_s[0] == ref_s[0]
                    c_ok += pred_s[1:] == ref_s[1:]
        n = len(split)
        report[name] = {
            "chars": n,
            "D_stroke_acc": stroke_same / max(stroke_total, 1),
            "D_char_exact": char_exact / max(n, 1),
            "D_baseline_stroke_order_acc": base_same / max(base_total, 1),
            "ABC_structure_acc": s_correct / max(s_total, 1),
            "ABC_structure_n": s_total,
            "A_split_vs_whole_acc": a_ok / max(s_total, 1),
            "B_head_keys_acc_on_split": b_ok / max(n_split, 1),
            "C_body_split_acc_on_split": c_ok / max(n_split, 1),
        }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    report["args"] = vars(args)
    (OUT / f"train_report{args.tag}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    torch.save({"config": model.config, "state": model.state_dict()}, OUT / f"model{args.tag}.pt")


if __name__ == "__main__":
    main()
