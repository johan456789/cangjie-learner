"""Evaluate the 輔助字形 matcher against the project's own slot->form pairings.

Uses own stroke labels (own_transfer.jsonl) so this measures matching only.
Reference = every slot of the user-confirmed (isDone) aux_form_slots.json entries;
the `isDraft` flag on them is stale (they were all reviewed and pushed).
"""

import json
from collections import Counter

import cjdata
from form_matcher import match_slot, match_slot_instances

rows = [json.loads(l) for l in open(cjdata.HERE / "out" / "own_transfer.jsonl", encoding="utf-8")]
slots_ref = cjdata.own_slot_forms()
top1 = top3 = total = 0
by_source = Counter()
misses = []
for r in rows:
    ref = slots_ref.get(r["file"])
    if not ref:
        continue
    strokes = [s["segments"] for s in r["strokes"]]
    for k, (letter, slot) in enumerate(zip(r["code"], ref["slots"])):
        if not slot.get("form"):
            continue
        ranked = match_slot_instances(r["char"], strokes, k, letter, exclude_char=r["char"])
        if len(ranked) < 2:
            continue
        names = [f for f, _ in ranked]
        total += 1
        by_source[slot["source"]] += 1
        top1 += names[0] == slot["form"]
        top3 += slot["form"] in names[:3]
        if names[0] != slot["form"] and len(misses) < 15:
            misses.append(f"{r['char']} key{k} {letter}: got {names[0]} want {slot['form']}")
print(f"slots evaluated {total} {dict(by_source)} (letters with >1 form)")
print(f"top1 {top1 / total:.2%}  top3 {top3 / total:.2%}")
print("\n".join(misses))
