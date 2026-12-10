"""Cross-check: own 字例 labels vs hkcards, both transferred onto AnimCJK strokes.

Two independent sources (different fonts, different labellers) agreeing on a
stroke's slot is strong evidence the silver label is right; disagreement
points at a transfer error or a real labelling difference.

Writes out/own_transfer.jsonl and prints agreement stats (--reuse keeps
already-transferred own labels).
"""

from __future__ import annotations

import json
import sys
from dataclasses import asdict

import cjdata
import own_labels
import transfer


def stroke_slots(result_strokes) -> list[int]:
    return [s["slot"] if isinstance(s, dict) else s.slot for s in result_strokes]


def main() -> None:
    hk = {}
    for line in open(cjdata.HERE / "out" / "transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        hk[r["char"]] = r
    labels = cjdata.own_component_labels()
    own_path = cjdata.HERE / "out" / "own_transfer.jsonl"
    cached = {}
    if "--reuse" in sys.argv and own_path.exists():
        for line in open(own_path, encoding="utf-8"):
            row = json.loads(line)
            cached[row["file"]] = row
    out = open(own_path, "w", encoding="utf-8")
    compared = agree_chars = strokes = agree_strokes = 0
    disagreements = []
    for file, label in labels.items():
        char = label["char"]
        if char not in cjdata.animcjk() or not label.get("isDone"):
            continue
        if file in cached:
            row = cached[file]
        else:
            try:
                glyph, reds = own_labels.label_masks(file, label)
            except ValueError:
                continue
            if not all(r.any() for r in reds):
                continue
            row = asdict(transfer.transfer_from_masks(char, label["code"], glyph, reds))
            row["file"] = file
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
        other = hk.get(char)
        if not other or other["code"] != label["code"]:
            continue
        a, b = stroke_slots(row["strokes"]), stroke_slots(other["strokes"])
        compared += 1
        same = sum(x == y for x, y in zip(a, b))
        strokes += len(a)
        agree_strokes += same
        agree_chars += same == len(a)
        if same != len(a):
            disagreements.append(f"{char} {label['code']} own={a} hk={b}")
    print(f"own labels transferred; compared with hkcards on {compared} chars")
    if compared:
        print(f"char-level exact agreement {agree_chars / compared:.2%}, stroke-level {agree_strokes / strokes:.2%}")
    for d in disagreements[:40]:
        print("  ", d)


if __name__ == "__main__":
    main()
