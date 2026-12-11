"""Learning curves for the stage-A CNN, measured only inside the training data.

For each outer fold f, the outer training part is split 80/20 (the same inner split as
nested CV); a ResNet-18 at 224px trains on the 80% with a constant learning rate (after a
2-epoch warm-up) and is scored on the 20% after every epoch. The outer held-out folds are
not touched, so an epoch count read off these curves can still be scored honestly.

uv run python hier_a_curve.py [--epochs 60] [--lr 3e-4]
Writes out/hier_A_curve.json and out/hier_A_curve.png
"""

from __future__ import annotations

import argparse
import json
import random
import time

import numpy as np
import torch
import torch.nn.functional as F

from hier_a_cnn import DEVICE, FOLDS, OUT, a_items, fold_of, make_model, render_all, to_input


def inner_split(tr, f):
    inner = sorted(tr, key=lambda it: it.char)
    random.Random(100 + f).shuffle(inner)
    n_val = len(inner) // 5
    return inner[n_val:], inner[:n_val]


def evaluate(model, x_val, y_val, size):
    model.eval()
    logits = []
    with torch.no_grad():
        for i in range(0, len(x_val), 64):
            logits.append(model(to_input(x_val[i : i + 64].to(DEVICE), size, augment=False)).squeeze(1).float().cpu())
    logit = torch.cat(logits)
    loss = float(F.binary_cross_entropy_with_logits(logit, y_val.float()))
    pred = (logit > 0).long()
    whole, comp = y_val == 0, y_val == 1
    return {
        "val_loss": loss,
        "val_acc": float((pred == y_val).float().mean()),
        "val_whole_recall": float((pred[whole] == 0).float().mean()),
        "val_compound_recall": float((pred[comp] == 1).float().mean()),
        "val_errors": int((pred != y_val).sum()),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--size", type=int, default=224)
    args = ap.parse_args()

    items = a_items()
    images = render_all(items)
    index = {it.char: i for i, it in enumerate(items)}
    imgs = lambda its: torch.from_numpy(images[[index[it.char] for it in its]])
    labs = lambda its: torch.tensor([it.compound for it in its])
    folds = fold_of([it.char for it in items])
    curves = []
    t_all = time.time()
    for f in range(FOLDS):
        tr, val = inner_split([it for it in items if folds[it.char] != f], f)
        x_tr, y_tr, x_val, y_val = imgs(tr), labs(tr), imgs(val), labs(val)
        print(f"fold {f + 1}/{FOLDS}: inner train {len(tr)}, inner val {len(val)} ({int((y_val == 0).sum())} 整體字)", flush=True)
        torch.manual_seed(f)
        model = make_model("r18").to(DEVICE)
        opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
        steps_per_epoch = (len(tr) + 63) // 64
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / (2 * steps_per_epoch)))
        pos = float(y_tr.float().mean())
        weight = torch.tensor([0.5 / (1 - pos), 0.5 / pos], device=DEVICE)
        curve = []
        for epoch in range(args.epochs):
            model.train()
            perm = torch.randperm(len(tr))
            total = 0.0
            for i in range(0, len(tr), 64):
                idx = perm[i : i + 64]
                y = y_tr[idx].to(DEVICE).float()
                with torch.autocast("cuda", dtype=torch.bfloat16, enabled=DEVICE == "cuda"):
                    logit = model(to_input(x_tr[idx].to(DEVICE), args.size, augment=True)).squeeze(1).float()
                loss = (F.binary_cross_entropy_with_logits(logit, y, reduction="none") * weight[y.long()]).mean()
                opt.zero_grad()
                loss.backward()
                opt.step()
                sched.step()
                total += loss.item() * len(idx)
            row = {"epoch": epoch + 1, "train_loss": total / len(tr), **evaluate(model, x_val, y_val, args.size)}
            curve.append(row)
            el = time.time() - t_all
            done = f * args.epochs + epoch + 1
            print(f"  fold {f + 1} epoch {epoch + 1}/{args.epochs}  train loss {row['train_loss']:.4f}  val loss {row['val_loss']:.4f}  "
                  f"val acc {row['val_acc']:.1%}  整體 {row['val_whole_recall']:.1%}  合體 {row['val_compound_recall']:.1%}  "
                  f"errors {row['val_errors']}  elapsed {el / 60:.1f} min  ETA {el / done * (FOLDS * args.epochs - done) / 60:.1f} min", flush=True)
        curves.append(curve)
        del model
        torch.cuda.empty_cache()
    (OUT / "hier_A_curve.json").write_text(json.dumps({"args": vars(args), "curves": curves}, indent=1))
    plot(curves)


def plot(curves):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    plt.rcParams["font.sans-serif"] = ["Noto Sans CJK TC", "Noto Sans CJK JP", "DejaVu Sans"]
    ep = [r["epoch"] for r in curves[0]]
    fig, axes = plt.subplots(1, 3, figsize=(15, 4.2))
    panels = [
        (axes[0], [("train_loss", "訓練損失（加權）"), ("val_loss", "驗證損失")], "損失", None),
        (axes[1], [("val_errors", "驗證集錯誤字數")], "錯誤字數（每折約 610 字）", None),
        (axes[2], [("val_whole_recall", "整體字答對率"), ("val_compound_recall", "合體字答對率")], "答對率", (0.6, 1.0)),
    ]
    for ax, series, title, ylim in panels:
        for key, label in series:
            vals = np.array([[r[key] for r in c] for c in curves])
            line = ax.plot(ep, vals.mean(0), label=label)[0]
            ax.fill_between(ep, vals.min(0), vals.max(0), color=line.get_color(), alpha=0.15)
        ax.set_title(title)
        ax.set_xlabel("epoch")
        if ylim:
            ax.set_ylim(*ylim)
        ax.grid(alpha=0.3)
        ax.legend()
    fig.suptitle("A：ResNet-18 224px 學習曲線（5 折各自的內部驗證集；線 = 平均，色帶 = 最小～最大）")
    fig.tight_layout()
    fig.savefig(OUT / "hier_A_curve.png", dpi=110)


if __name__ == "__main__":
    main()
