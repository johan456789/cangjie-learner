"""Stage A with more data: the same characters drawn in several Taiwan fonts.

整體字 / 合體字 is a property of the character, not of the font, so every font rendering
of a character carries the character's hkcards label. Besides more views per character,
fonts also cover characters AnimCJK lacks.

Sources (224×224 ink): AnimCJK outline, AR PL UKai TW (楷), AR PL UMing TW (明),
Noto Sans CJK TC Regular / Bold (黑), Noto Serif CJK TC Regular / Bold (明).

Folds are by character (every rendering of a character sits in the same fold), so no
character is ever seen in training in one font and tested in another. Two runs on the
same folds:
  animcjk  train on AnimCJK images only (characters that have one)
  multi    train on every rendering of every training character
Both are scored on the AnimCJK image of each held-out character (what the pipeline uses),
and per font. The Cangjie code is never used.

uv run python hier_a_fonts.py animcjk|multi [--epochs N]
Writes out/hier_A_{mode}_cv.jsonl and out/hier_A_{mode}_report.json
"""

from __future__ import annotations

import argparse
import json
import time
from dataclasses import dataclass

import numpy as np
import torch
from fontTools.ttLib import TTCollection, TTFont
from PIL import Image, ImageDraw, ImageFont

import cjdata
from dataset import STRUCTURE_INDEX
from geometry import rasterize
from hier_a_cnn import DEVICE, FOLDS, OUT, Config, a_metrics, fold_of, own_chars, predict, train_fold
from hier_labels import kind

SIZE = 224
FONTS = {  # name: (file, index in the collection)
    "楷 UKai TW": ("/usr/share/fonts/truetype/arphic/ukai.ttc", 2),
    "明 UMing TW": ("/usr/share/fonts/truetype/arphic/uming.ttc", 2),
    "黑 Noto Sans TC": ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 3),
    "黑粗 Noto Sans TC Bold": ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 3),
    "明 Noto Serif TC": ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 3),
    "明粗 Noto Serif TC Bold": ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 3),
}
SOURCES = ["AnimCJK", *FONTS]


@dataclass
class Item:
    char: str
    code: str
    compound: int


def items_all() -> list[Item]:
    """Every hkcards structure whose code is the 五代 code (glyph or not)."""
    out = []
    for line in open(OUT / "structures_4808.jsonl", encoding="utf-8"):
        r = json.loads(line)
        if not r.get("structure") or r["hk_code"] not in r["cangjie5"]:
            continue
        s = STRUCTURE_INDEX.get(tuple((a, b) for a, b in r["structure"]))
        if s is not None:
            out.append(Item(r["char"], r["hk_code"], int(kind(s) != "整體字")))
    return out


def font_cmap(file: str, index: int) -> set[int]:
    font = TTCollection(file).fonts[index] if file.endswith(".ttc") else TTFont(file)
    return set(font.getBestCmap())


def render_font(char: str, font: ImageFont.FreeTypeFont) -> np.ndarray:
    """The character's em box scaled to SIZE (like AnimCJK's 1024 grid), ink 0…255."""
    image = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(image).text((SIZE / 2, SIZE / 2), char, fill=255, font=font, anchor="mm")
    return np.asarray(image)


def render_all(items: list[Item]) -> tuple[np.ndarray, list[tuple[int, int]]]:
    """All renderings, cached: images (m, SIZE, SIZE) uint8 and per image (item index, source index)."""
    path = OUT / "hier_A_fonts.npz"
    chars = np.array([it.char for it in items])
    if path.exists():
        saved = np.load(path, allow_pickle=False)
        if np.array_equal(saved["chars"], chars) and list(saved["sources"]) == SOURCES:
            return saved["images"], [tuple(x) for x in saved["owner"]]
    fonts = {name: ImageFont.truetype(f, int(SIZE * 0.9), index=i) for name, (f, i) in FONTS.items()}
    cmaps = {name: font_cmap(f, i) for name, (f, i) in FONTS.items()}
    images, owner = [], []
    t0 = time.time()
    for n, it in enumerate(items):
        glyph = cjdata.glyph(it.char)
        if glyph is not None:
            images.append(rasterize(glyph.strokes, SIZE).astype(np.uint8) * 255)
            owner.append((n, 0))
        for s, name in enumerate(FONTS, 1):
            if ord(it.char) in cmaps[name]:
                images.append(render_font(it.char, fonts[name]))
                owner.append((n, s))
        if (n + 1) % 500 == 0 or n + 1 == len(items):
            el = time.time() - t0
            print(f"  rendered {n + 1}/{len(items)} chars ({len(images)} images)  elapsed {el / 60:.1f} min  ETA {el / (n + 1) * (len(items) - n - 1) / 60:.1f} min", flush=True)
    images = np.stack(images)
    np.savez(path, chars=chars, sources=np.array(SOURCES), images=images, owner=np.array(owner))
    return images, owner


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["animcjk", "multi"])
    ap.add_argument("--epochs", type=int, default=None, help="default 25 (animcjk) / 8 (multi, ~6x the images)")
    args = ap.parse_args()
    epochs = args.epochs or (25 if args.mode == "animcjk" else 8)
    cfg = Config("r18", SIZE, epochs, 1e-3)

    items = items_all()
    images, owner = render_all(items)
    by_source = {s: sum(1 for _, x in owner if x == i) for i, s in enumerate(SOURCES)}
    print(f"A ({args.mode}): {len(items)} chars, {len(images)} images {by_source}, {cfg.name}, device {DEVICE}", flush=True)
    folds = fold_of([it.char for it in items])
    labels = np.array([it.compound for it in items])
    fold_img = np.array([folds[items[n].char] for n, _ in owner])
    src_img = np.array([s for _, s in owner])
    item_img = np.array([n for n, _ in owner])
    probs = np.full(len(images), np.nan)
    for f in range(FOLDS):
        train_idx = np.where((fold_img != f) & ((src_img == 0) if args.mode == "animcjk" else True))[0]
        test_idx = np.where(fold_img == f)[0]
        print(f"fold {f + 1}/{FOLDS}: train {len(train_idx)} images, held out {len(test_idx)} images", flush=True)
        model = train_fold(torch.from_numpy(images[train_idx]), torch.from_numpy(labels[item_img[train_idx]]), cfg, seed=f, log=f"fold {f + 1} ")
        probs[test_idx] = predict(model, torch.from_numpy(images[test_idx]), SIZE)
        held = test_idx[src_img[test_idx] == 0]
        acc = np.mean((probs[held] > 0.5) == labels[item_img[held]])
        print(f"  fold {f + 1} held-out accuracy on AnimCJK images {acc:.1%}", flush=True)
        del model
        torch.cuda.empty_cache()

    per_char = {}
    for k in range(len(images)):
        per_char.setdefault(items[item_img[k]].char, {})[SOURCES[src_img[k]]] = float(probs[k])
    with open(OUT / f"hier_A_{args.mode}_cv.jsonl", "w", encoding="utf-8") as fh:
        for it in items:
            p = per_char.get(it.char, {})
            fh.write(json.dumps({"char": it.char, "code": it.code, "compound": it.compound, "p_compound": p.get("AnimCJK"),
                                 "source": "AnimCJK" if "AnimCJK" in p else None, "by_source": p}, ensure_ascii=False) + "\n")

    own = own_chars()
    report = {}
    animcjk = [it for it in items if "AnimCJK" in per_char.get(it.char, {})]
    subsets = {
        "AnimCJK 字形（pipeline 實際用的）": (animcjk, lambda it: per_char[it.char]["AnimCJK"]),
        "268 個自己標註的字例（AnimCJK 字形）": ([it for it in animcjk if it.char in own], lambda it: per_char[it.char]["AnimCJK"]),
    }
    for name in FONTS:
        subsets[f"字型：{name}"] = ([it for it in items if name in per_char.get(it.char, {})], lambda it, n=name: per_char[it.char][n])
    subsets["所有字、所有字型平均"] = (items, lambda it: float(np.mean(list(per_char[it.char].values()))))
    for name, (its, p) in subsets.items():
        lab = [it.compound for it in its]
        report[name] = a_metrics(lab, [int(p(it) > 0.5) for it in its])
        report[name + " 基準：一律猜合體字"] = a_metrics(lab, [1] * len(its))
    report["設定"] = {"mode": args.mode, "config": cfg.name}
    (OUT / f"hier_A_{args.mode}_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
