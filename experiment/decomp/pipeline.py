"""End-to-end: [char] -> AnimCJK SVG -> structure (A/B/C) -> per-key strokes (D)
-> matched 輔助字形 -> coloured SVG + 倉頡碼.

Uses the trained taggers (ENSEMBLE in out/) for every character with an AnimCJK
glyph and a 五代 code; where an hkcards-derived silver label exists it is
stored alongside as `reference` so the gallery can show disagreements.

uv run python pipeline.py [chars...]
Writes out/pipeline/<char>.json, out/pipeline/<char>.svg and out/gallery.html
(everything in out/ is derived partly from hkcards: keep it out of git).
"""

from __future__ import annotations

import html
import json
import sys
import os
import pickle
import time
from concurrent.futures import ProcessPoolExecutor

for _var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(_var, "1")


import cjdata
from decode import Priors, shape_costs
from general_decode import WEIGHTS, best, candidates_for
import train
from dataset import STRUCTURES, Example, point_features, roles_for_structure, structure_of_entry
from form_matcher import match_slot_instances
from render_colored import PALETTE, colored_svg

OUT = cjdata.HERE / "out"
PIPE = OUT / "pipeline"


def choose_code(char: str) -> str | None:
    codes = cjdata.primary_codes(char)
    hk = cjdata.hkcards_entries().get(char)
    if hk and hk.code in codes:
        return hk.code
    return codes[0] if codes else None


# Ensemble: all members share train.py's seed-0 split; see README 結果 v6.
#   comp*  train.py --split-component --init-seed N
#   both*  train.py --split-component --no-stroke-index --init-seed N
ENSEMBLE = ["model_comp1.pt", "model_comp2.pt", "model_comp3.pt", "model_both1.pt", "model_both2.pt", "model_both3.pt"]


def load_models() -> list:
    paths = [OUT / f for f in ENSEMBLE if (OUT / f).exists()]
    return train.load_models(paths)


def run(chars: list[str]) -> list[dict]:
    models = load_models()
    silver = {}
    path = OUT / "transfer.jsonl"
    if path.exists():
        for line in open(path, encoding="utf-8"):
            r = json.loads(line)
            silver[r["char"]] = r
    examples = []
    for char in chars:
        glyph = cjdata.glyph(char)
        code = choose_code(char)
        if glyph and code and len(code) <= 5 and code.isalpha():
            examples.append(Example(char, code, point_features(glyph), None, None))
    PIPE.mkdir(parents=True, exist_ok=True)
    raw = train.predict_many(models, examples)
    shape_cache_path = OUT / "shape_costs.pkl"
    shape_cache = pickle.load(open(shape_cache_path, "rb")) if shape_cache_path.exists() else {}
    jobs = [(e.char, e.code, probs, shape_cache.get((e.char, e.code))) for e, probs, _ in raw]
    decoded = []
    start = time.time()
    with ProcessPoolExecutor(max_workers=6) as pool:
        for n, ((e, _, _), result) in enumerate(zip(raw, pool.map(_decode_and_forms, jobs, chunksize=4)), 1):
            decoded.append(result)
            shape_cache[(e.char, e.code)] = result[2]
            if n % 100 == 0 or n == len(jobs):
                elapsed = time.time() - start
                eta = elapsed / n * (len(jobs) - n)
                print(f"decoded {n}/{len(jobs)}  elapsed {elapsed / 60:.1f} min  ETA {eta / 60:.1f} min", flush=True)
            if n % 300 == 0 or n == len(jobs):  # checkpoint: an interrupted run keeps its shape costs
                pickle.dump(shape_cache, open(shape_cache_path, "wb"))
    rows = []
    for (e, _, s_pred), (strokes, forms, _) in zip(raw, decoded):
        roles = roles_for_structure(s_pred)
        hk = cjdata.hkcards_entries().get(e.char)
        ref_structure = structure_of_entry(hk) if hk and hk.code == e.code else None
        row = {
            "char": e.char,
            "code": e.code,
            "glyph_source": cjdata.glyph(e.char).source,
            "structure": [list(x) for x in STRUCTURES[s_pred]],
            "key_roles": roles,
            "strokes": [[list(seg) for seg in s] for s in strokes],
            "forms": forms,
            "reference": {
                "structure": [list(x) for x in STRUCTURES[ref_structure]] if ref_structure is not None else None,
                "strokes": silver[e.char]["strokes"] if e.char in silver else None,
                "silver_ok": silver[e.char]["ok"] if e.char in silver else None,
            },
        }
        (PIPE / f"{e.char}.json").write_text(json.dumps(row, ensure_ascii=False), encoding="utf-8")
        (PIPE / f"{e.char}.svg").write_text(colored_svg(e.char, strokes, size=130, title="".join(cjdata.NAME_OF_LETTER.get(c, c) for c in e.code)), encoding="utf-8")
        rows.append(row)
    return rows


_PRIORS = None


def _decode_and_forms(job):
    """Worker: shape costs (cached) -> general decoder -> top-3 輔助字形 per key."""
    global _PRIORS
    char, code, probs, shape = job
    if _PRIORS is None:
        _PRIORS = Priors.from_file(OUT / "transfer.jsonl")
    if shape is None:
        shape = shape_costs(char, code, len(probs) // 8)
    chosen = best(candidates_for(char, code, probs, _PRIORS, shape), WEIGHTS)
    if chosen is None:  # no labelling gives every key a stroke
        from train import decode_strokes

        strokes = decode_strokes(probs, len(code))
    else:
        strokes = [list(st) for st in chosen.segs]
    return strokes, _forms_for((char, code, strokes)), shape


def _forms_for(job) -> list[list[str]]:
    """Top-3 輔助字形 per key (templates + hand-paired instances)."""
    char, code, strokes = job
    return [[f for f, _ in match_slot_instances(char, strokes, k, letter)[:3]] for k, letter in enumerate(code)]


def gallery(rows: list[dict]) -> str:
    def code_html(code: str) -> str:
        return "".join(
            f'<span style="color:{PALETTE[i % 5]}">{cjdata.NAME_OF_LETTER.get(c, c)}</span>' for i, c in enumerate(code)
        )

    cards = []
    for r in rows:
        ref = r["reference"]
        # per stroke, the sequence of keys along it: 丈's 撇 must be 十|大, not just mostly 大
        pred_keys = [[seg[0] for seg in s] for s in r["strokes"]]
        agree = ""
        if ref["strokes"]:
            ref_keys = [[seg[0] for seg in s["segments"]] for s in ref["strokes"]]
            agree = "same" if ref_keys == pred_keys else "diff"
        struct_ok = ref["structure"] is None or ref["structure"] == r["structure"]
        silver_svg = (
            colored_svg(r["char"], [[tuple(x) for x in s["segments"]] for s in ref["strokes"]], size=80, id_prefix="ref")
            if ref["strokes"]
            else ""
        )
        forms = "".join(
            f'<img title="{html.escape(f[0])}" src="../../輔助字形/{f[0]}" height="34">' for f in r["forms"] if f
        )
        structure = " + ".join(f"{role}{n}" for role, n in r["structure"])
        cards.append(
            f'<div class="card {agree} {"" if struct_ok else "sdiff"}" data-agree="{agree}">'
            f'<div class="svg">{(PIPE / (r["char"] + ".svg")).read_text(encoding="utf-8")}</div>'
            f'<div class="meta"><b>{r["char"]}</b> {code_html(r["code"])}'
            f'{"" if r["glyph_source"] == "ZhHant" else " <i>(ZhHans 字形)</i>"}<br>{structure}'
            f'{"" if struct_ok else "<br><i>ref: " + " + ".join(f"{a}{b}" for a, b in ref["structure"]) + "</i>"}'
            f'<div class="forms">{forms}</div></div>'
            f'<div class="silver">{silver_svg}<small>{"silver " + agree if agree else ""}</small></div></div>'
        )
    return f"""<!doctype html><meta charset="utf-8"><title>倉頡拆碼 pipeline</title>
<style>
body{{font-family:system-ui,sans-serif;margin:16px;background:#fafafa}}
.grid{{display:flex;flex-wrap:wrap;gap:10px}}
.card{{background:#fff;border:2px solid #ddd;border-radius:8px;padding:6px;display:flex;gap:6px;align-items:center}}
.card.diff{{border-color:#e4572e}} .card.sdiff .meta{{background:#fff3e0}}
.meta{{font-size:13px;line-height:1.5;min-width:150px}} .meta b{{font-size:22px}}
.silver small{{display:block;color:#888;text-align:center}}
.forms img{{margin-right:2px;border:1px solid #eee}}
</style>
<h1>倉頡五代拆碼：模型預測（大圖）vs hkcards 銀標（小圖）</h1>
<p>{len(rows)} 字。紅框 = 模型與銀標逐筆不同；橘底 = 結構（A/B/C）與 hkcards 不同。灰色 = 不取碼。
<label><input type="checkbox" id="only"> 只看不同</label></p>
<div class="grid">{"".join(cards)}</div>
<script>document.getElementById('only').onchange=e=>document.querySelectorAll('.card').forEach(c=>c.style.display=e.target.checked&&!c.classList.contains('diff')&&!c.classList.contains('sdiff')?'none':'')</script>
"""


def main(chars: list[str]) -> None:
    rows = run(chars)
    (OUT / "gallery.html").write_text(gallery(rows), encoding="utf-8")
    print(f"pipeline rows {len(rows)} -> {OUT / 'gallery.html'}")


if __name__ == "__main__":
    main(sys.argv[1:] or cjdata.common_chars())
