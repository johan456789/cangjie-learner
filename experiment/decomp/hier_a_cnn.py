"""Stage A: 整體字 vs 合體字 from the glyph image alone.

Input: the AnimCJK outline (ZhHant, else ZhHans) filled black on white at 224×224.
Model: ImageNet-pretrained ResNet-18, last layer → one logit = P(合體字).
The Cangjie code is not used in any way (not as input, not as a rule): A sees only the glyph.
Baseline: always 合體字.

Labels: hkcards structures whose code is the 五代 code and whose glyph exists (3818).
Scored by 5-fold cross-validation (fold_of: same folds for every A model), reported on
all characters, by class, by glyph source, and on the 268 own-label characters.

uv run python hier_a_cnn.py [--config r18,224,25,1e-3] [--name hier_A_cnn]   plain 5-fold CV
uv run python hier_a_cnn.py --nested --name hier_A_nested                     nested CV over CANDIDATES
Writes out/{name}_fold{i}.pt, out/{name}_cv.jsonl, out/{name}_report.json
"""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

import cjdata
from dataset import STRUCTURE_INDEX
from geometry import rasterize
from hier_labels import kind

OUT = cjdata.HERE / "out"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
FOLDS = 5
MEAN, STD = torch.tensor([0.485, 0.456, 0.406]), torch.tensor([0.229, 0.224, 0.225])


@dataclass
class AItem:
    char: str
    code: str
    compound: int  # 1 合體字, 0 整體字 (incl. 字母字)
    source: str  # ZhHant / ZhHans


def a_items() -> list[AItem]:
    out = []
    for line in open(OUT / "structures_4808.jsonl", encoding="utf-8"):
        r = json.loads(line)
        if not r.get("structure") or r["hk_code"] not in r["cangjie5"]:
            continue
        s = STRUCTURE_INDEX.get(tuple((a, b) for a, b in r["structure"]))
        glyph = cjdata.glyph(r["char"])
        if s is None or glyph is None:
            continue
        out.append(AItem(r["char"], r["hk_code"], int(kind(s) != "整體字"), glyph.source))
    return out


def fold_of(chars: list[str]) -> dict[str, int]:
    """Fixed fold per character (seed 0), shared by every A model."""
    order = sorted(chars)
    random.Random(0).shuffle(order)
    return {c: i % FOLDS for i, c in enumerate(order)}


def own_chars() -> set[str]:
    return {json.loads(l)["char"] for l in open(OUT / "own_transfer.jsonl", encoding="utf-8")}


RENDER = 384  # cached ink masks; each config downsamples to its own size on the GPU


@dataclass(frozen=True)
class Config:
    arch: str = "r18"  # r18 | r50 | cnx_t
    size: int = 224
    epochs: int = 25
    max_lr: float = 1e-3

    @property
    def name(self) -> str:
        return f"{self.arch}_{self.size}px_{self.epochs}ep"


DEFAULT = Config()
CANDIDATES = [
    Config("r18", 224, 25),
    Config("r18", 224, 50),
    Config("r18", 320, 25),
    Config("r50", 224, 25, 5e-4),
    Config("cnx_t", 224, 25, 2e-4),
]


def render_all(items: list[AItem]) -> np.ndarray:
    """(n, RENDER, RENDER) uint8 ink (0 paper … 255 ink), cached in out/hier_A_ink{RENDER}.npz."""
    path = OUT / f"hier_A_ink{RENDER}.npz"
    if path.exists():
        saved = np.load(path, allow_pickle=False)
        if list(saved["chars"]) == [it.char for it in items]:
            return saved["images"]
    images = np.zeros((len(items), RENDER, RENDER), np.uint8)
    t0 = time.time()
    for i, it in enumerate(items):
        images[i] = rasterize(cjdata.glyph(it.char).strokes, RENDER).astype(np.uint8) * 255
        if (i + 1) % 1000 == 0 or i + 1 == len(items):
            print(f"  rendered {i + 1}/{len(items)}  elapsed {(time.time() - t0) / 60:.1f} min", flush=True)
    np.savez_compressed(path, chars=np.array([it.char for it in items]), images=images)
    return images


def to_input(ink: torch.Tensor, size: int, augment: bool) -> torch.Tensor:
    """(B,H,W) uint8 ink (0 paper … 255 ink) → normalised 3-channel black-on-white at size×size (area-downsampled,
    so thin gaps stay visible as grey), optionally with a small random affine (scale
    0.9–1.1, shift ±5%, rotation ±5°); nothing that could make strokes touch or come apart."""
    x = 1.0 - ink.float()[:, None] / 255.0
    if x.shape[-1] != size:
        x = F.interpolate(x, size=(size, size), mode="area")
    if augment:
        b = x.shape[0]
        ang = (torch.rand(b, device=x.device) * 2 - 1) * math.radians(5)
        scale = 0.9 + 0.2 * torch.rand(b, device=x.device)
        shift = (torch.rand(b, 2, device=x.device) * 2 - 1) * 0.1
        cos, sin = torch.cos(ang) / scale, torch.sin(ang) / scale
        theta = torch.stack([torch.stack([cos, -sin, shift[:, 0]], 1), torch.stack([sin, cos, shift[:, 1]], 1)], 1)
        grid = F.affine_grid(theta, x.shape, align_corners=False)
        x = F.grid_sample(x - 1, grid, align_corners=False, padding_mode="zeros") + 1  # pad with white
    x = x.repeat(1, 3, 1, 1)
    return (x - MEAN.to(x.device)[None, :, None, None]) / STD.to(x.device)[None, :, None, None]


def make_model(arch: str) -> nn.Module:
    import torchvision.models as tvm

    if arch == "r18":
        m = tvm.resnet18(weights=tvm.ResNet18_Weights.DEFAULT)
        m.fc = nn.Linear(m.fc.in_features, 1)
    elif arch == "r50":
        m = tvm.resnet50(weights=tvm.ResNet50_Weights.DEFAULT)
        m.fc = nn.Linear(m.fc.in_features, 1)
    elif arch == "cnx_t":
        m = tvm.convnext_tiny(weights=tvm.ConvNeXt_Tiny_Weights.DEFAULT)
        m.classifier[2] = nn.Linear(m.classifier[2].in_features, 1)
    else:
        raise ValueError(arch)
    return m


def train_fold(images: torch.Tensor, labels: torch.Tensor, cfg: Config, seed: int, log: str = "") -> nn.Module:
    torch.manual_seed(seed)
    model = make_model(cfg.arch).to(DEVICE)
    opt = torch.optim.AdamW(model.parameters(), lr=cfg.max_lr / 3, weight_decay=1e-4)
    batch = 32
    steps = cfg.epochs * math.ceil(len(images) / batch)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=cfg.max_lr, total_steps=steps, pct_start=0.15)
    pos = float(labels.float().mean())
    weight = torch.tensor([0.5 / (1 - pos), 0.5 / pos], device=DEVICE)  # balance 整體字 / 合體字
    t0 = time.time()
    for epoch in range(cfg.epochs):
        model.train()
        perm = torch.randperm(len(images))
        total = 0.0
        for i in range(0, len(images), batch):
            idx = perm[i : i + batch]
            x = to_input(images[idx].to(DEVICE), cfg.size, augment=True)
            y = labels[idx].to(DEVICE).float()
            with torch.autocast("cuda", dtype=torch.bfloat16, enabled=DEVICE == "cuda"):
                logit = model(x).squeeze(1).float()
            loss = (F.binary_cross_entropy_with_logits(logit, y, reduction="none") * weight[y.long()]).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += loss.item() * len(idx)
        if (epoch + 1) % 5 == 0 or epoch + 1 == cfg.epochs:
            el = time.time() - t0
            print(f"    {log}{cfg.name} epoch {epoch + 1}/{cfg.epochs}  loss {total / len(images):.4f}  elapsed {el / 60:.1f} min  ETA {el / (epoch + 1) * (cfg.epochs - epoch - 1) / 60:.1f} min", flush=True)
    return model


def predict(model: nn.Module, images: torch.Tensor, size: int) -> np.ndarray:
    model.eval()
    out = []
    with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16, enabled=DEVICE == "cuda"):
        for i in range(0, len(images), 64):
            out.append(torch.sigmoid(model(to_input(images[i : i + 64].to(DEVICE), size, augment=False)).squeeze(1).float()).cpu())
    return torch.cat(out).numpy()


def a_metrics(labels, preds) -> dict:
    labels, preds = np.asarray(labels), np.asarray(preds)
    out = {"字數": int(len(labels)), "正確率": float((labels == preds).mean()) if len(labels) else None}
    for value, name in ((0, "整體字"), (1, "合體字")):
        sel = labels == value
        out[f"{name}（{int(sel.sum())} 字）答對"] = float((preds[sel] == value).mean()) if sel.any() else None
    return out


def report(items: list[AItem], p_compound: dict[str, float], name: str) -> dict:
    """Metrics on all / by glyph source / own-label subset, with the always-合體字 baseline."""
    pred = {it.char: int(p_compound[it.char] > 0.5) for it in items}
    own = own_chars()
    subsets = {
        "全部": items,
        "繁體字形 (ZhHant)": [it for it in items if it.source == "ZhHant"],
        "簡體字形 (ZhHans)": [it for it in items if it.source == "ZhHans"],
        "268 個自己標註的字例": [it for it in items if it.char in own],
    }
    out = {}
    for sub, its in subsets.items():
        labels = [it.compound for it in its]
        out[sub] = a_metrics(labels, [pred[it.char] for it in its])
        out[sub + " 基準：一律猜合體字"] = a_metrics(labels, [1] * len(its))
    (OUT / f"{name}_report.json").write_text(json.dumps(out, ensure_ascii=False, indent=2))
    return out


def main():
    """Plain CV of one config (--config), or nested CV (--nested): inside each outer fold,
    every CANDIDATES config is trained on 80% of the outer training part and scored on the
    other 20%; the winner is retrained on the whole outer training part and predicts the
    held-out fold. The outer folds are never used to choose anything."""
    ap = argparse.ArgumentParser()
    ap.add_argument("--nested", action="store_true")
    ap.add_argument("--config", default="r18,224,25,1e-3", help="arch,size,epochs,max_lr (plain CV)")
    ap.add_argument("--name", default="hier_A_cnn")
    args = ap.parse_args()

    items = a_items()
    n_c = sum(it.compound for it in items)
    print(f"A (CNN): {len(items)} chars ({n_c} 合體字, {len(items) - n_c} 整體字), device {DEVICE}", flush=True)
    images_np = render_all(items)
    index = {it.char: i for i, it in enumerate(items)}
    imgs = lambda its: torch.from_numpy(images_np[[index[it.char] for it in its]])
    labs = lambda its: torch.tensor([it.compound for it in its])
    folds = fold_of([it.char for it in items])
    a, sz, ep, lr = args.config.split(",")
    fixed = Config(a, int(sz), int(ep), float(lr))
    p_compound, chosen = {}, {}
    for f in range(FOLDS):
        tr = [it for it in items if folds[it.char] != f]
        te = [it for it in items if folds[it.char] == f]
        print(f"fold {f + 1}/{FOLDS}: train {len(tr)} held out {len(te)}", flush=True)
        cfg = fixed
        if args.nested:
            inner = sorted(tr, key=lambda it: it.char)
            random.Random(100 + f).shuffle(inner)
            n_val = len(inner) // 5
            i_val, i_tr = inner[:n_val], inner[n_val:]
            scores = []
            for cand in CANDIDATES:
                m = train_fold(imgs(i_tr), labs(i_tr), cand, seed=f, log=f"fold {f + 1} inner ")
                p = predict(m, imgs(i_val), cand.size)
                errors = int(sum((pp > 0.5) != it.compound for pp, it in zip(p, i_val)))
                scores.append((errors, cand))
                print(f"  fold {f + 1} inner: {cand.name} errors {errors}/{len(i_val)}", flush=True)
                del m
                torch.cuda.empty_cache()
            cfg = min(scores, key=lambda x: x[0])[1]
            chosen[f] = {"config": cfg.name, "inner": {c.name: e for e, c in scores}}
            print(f"  fold {f + 1} chose {cfg.name}", flush=True)
        model = train_fold(imgs(tr), labs(tr), cfg, seed=f, log=f"fold {f + 1} ")
        torch.save(model.state_dict(), OUT / f"{args.name}_fold{f}.pt")
        for it, p in zip(te, predict(model, imgs(te), cfg.size)):
            p_compound[it.char] = float(p)
        acc = np.mean([(p_compound[it.char] > 0.5) == it.compound for it in te])
        print(f"  fold {f + 1} held-out accuracy {acc:.1%}", flush=True)
        del model
        torch.cuda.empty_cache()
    with open(OUT / f"{args.name}_cv.jsonl", "w", encoding="utf-8") as fh:
        for it in items:
            fh.write(json.dumps({"char": it.char, "code": it.code, "compound": it.compound, "source": it.source,
                                 "p_compound": p_compound.get(it.char)}, ensure_ascii=False) + "\n")
    rep = report(items, p_compound, args.name)
    if chosen:
        rep["巢狀交叉驗證每折選的設定"] = chosen
        (OUT / f"{args.name}_report.json").write_text(json.dumps(rep, ensure_ascii=False, indent=2))
    print(json.dumps(rep, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
