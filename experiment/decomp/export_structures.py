"""Code-level A/B/C for the 4808 characters, from the hkcards pages.

Writes out/structures_4808.jsonl (derived from hkcards: personal use only)
and prints coverage, structure distribution and agreement with the 五代 table.
"""

from __future__ import annotations

import json
from collections import Counter

import cjdata
import rules
from dataset import STRUCTURES, structure_of_entry


def main() -> None:
    entries = cjdata.hkcards_entries()
    glyphs = cjdata.animcjk()
    out = open(cjdata.HERE / "out" / "structures_4808.jsonl", "w", encoding="utf-8")
    have = agree = violations = 0
    kinds = Counter()
    structures = Counter()
    disagree = []
    for char in cjdata.common_chars():
        entry = entries.get(char)
        codes = cjdata.cangjie5_codes().get(char, [])
        row = {"char": char, "cangjie5": codes, "animcjk": char in glyphs}
        if entry:
            have += 1
            parts = [(p.role, "".join(p.keys)) for p in entry.parts] or [("字母", entry.code)]
            problems = rules.check_parts(parts)
            violations += bool(problems)
            s = structure_of_entry(entry)
            row.update(
                hk_code=entry.code,
                kind=entry.kind if len(entry.kind) < 8 else "倉頡字母",
                parts=[{"role": p.role, "rule": p.rule, "keys": "".join(p.keys)} for p in entry.parts],
                structure=[list(x) for x in STRUCTURES[s]] if s is not None else None,
                rule_problems=problems,
            )
            kinds[row["kind"]] += 1
            structures[" + ".join(f"{r}{n}" for r, n in STRUCTURES[s]) if s is not None else "?"] += 1
            if entry.code in codes:
                agree += 1
            else:
                disagree.append(f"{char} hk={entry.code} 五代={codes}")
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"hkcards pages: {have}/4808; code agrees with 五代 table: {agree}/{have}; rule violations: {violations}")
    print("kinds:", dict(kinds.most_common()))
    print("structures:")
    for s, c in structures.most_common():
        print(f"  {c:5d}  {s}")
    print("code disagreements (first 30):", disagree[:30])


if __name__ == "__main__":
    main()
