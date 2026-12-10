"""Compare transfer variants on the characters that also have own labels.

uv run python transfer_eval.py none component key
Reference: out/own_transfer.jsonl (own 字例 labels, kept fixed). Reports agreement
with it (char exact / per stroke) and the clean rate, overall and for ≥12 strokes.
"""

import json
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict

import cjdata
import transfer


def _run(args):
    variant, char = args
    transfer.REFINE = variant
    try:
        r = transfer.transfer(char)
    except Exception as e:  # noqa: BLE001
        return char, None, repr(e)
    return char, asdict(r) if r else None, None


def main(variants):
    own = {}
    for line in open(cjdata.HERE / "out" / "own_transfer.jsonl", encoding="utf-8"):
        r = json.loads(line)
        own.setdefault(r["char"], r)
    chars = sorted(own)
    for variant in variants:
        stats = {"all": [0, 0, 0, 0, 0], "≥12": [0, 0, 0, 0, 0]}  # chars, exact, strokes, same, ok
        errors = 0
        rows = {}
        with ProcessPoolExecutor(6) as ex:
            for char, r, err in ex.map(_run, [(variant, c) for c in chars], chunksize=4):
                errors += err is not None
                if not r or r["code"] != own[char]["code"]:
                    continue
                rows[char] = r
                a = [s["slot"] for s in r["strokes"]]
                b = [s["slot"] for s in own[char]["strokes"]]
                for key in ["all"] + (["≥12"] if len(a) >= 12 else []):
                    st = stats[key]
                    st[0] += 1
                    st[1] += a == b
                    st[2] += len(a)
                    st[3] += sum(x == y for x, y in zip(a, b))
                    st[4] += r["ok"]
        with open(cjdata.HERE / "out" / f"transfer_eval_{variant}.jsonl", "w", encoding="utf-8") as f:
            for r in rows.values():
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        for key, (n, ex_, s, same, ok) in stats.items():
            print(f"{variant:10s} {key:4s} chars {n:3d}  char exact {ex_ / n:.1%}  stroke {same / s:.1%}  clean {ok / n:.1%}", flush=True)
        if errors:
            print(f"{variant}: {errors} errors")


if __name__ == "__main__":
    main(sys.argv[1:] or ["none", "component", "key"])
