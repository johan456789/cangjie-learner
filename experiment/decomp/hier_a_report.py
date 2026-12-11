"""Page of stage-A mistakes from held-out (cross-validated) predictions.

uv run python hier_a_report.py hier_A_cnn [hier_A_tf]  -> out/hier_A_errors.html
Reference: hkcards (整體字 / 合體字). Glyph: AnimCJK. Codes shown as 倉頡字母.
"""

from __future__ import annotations

import json
import sys

import cjdata

OUT = cjdata.HERE / "out"
L = cjdata.NAME_OF_LETTER


def load(name: str) -> dict[str, dict]:
    return {r["char"]: r for r in map(json.loads, open(OUT / f"{name}_cv.jsonl", encoding="utf-8"))}


def predicted(r: dict) -> int:
    return int(r["p_compound"] > 0.5)


def glyph_svg(char: str, size: int = 80) -> str:
    g = cjdata.glyph(char)
    return f'<svg viewBox="0 0 1024 1024" width="{size}" height="{size}" fill="#222">' + "".join(f'<path d="{d}"/>' for d in g.strokes) + "</svg>"


def input_png(char: str, size: int = 224) -> str:
    """The 224px binary image the first CNN run actually saw, as a data URI."""
    import base64
    import io

    from PIL import Image

    from geometry import rasterize

    ink = rasterize(cjdata.glyph(char).strokes, size)
    buf = io.BytesIO()
    Image.fromarray(((~ink) * 255).astype("uint8")).save(buf, format="PNG")
    return f'<img src="data:image/png;base64,{base64.b64encode(buf.getvalue()).decode()}" width="{size}" height="{size}" style="image-rendering:pixelated">'


def main():
    names = sys.argv[1:] or ["hier_A_cnn"]
    runs = {n: load(n) for n in names}
    main_run = runs[names[0]]
    sections = []
    for truth, label, wrong_label in ((0, "整體字", "合體字"), (1, "合體字", "整體字")):
        wrong = [r for r in main_run.values() if r["compound"] == truth and predicted(r) != truth]
        wrong.sort(key=lambda r: -abs(r["p_compound"] - 0.5))
        cards = []
        for r in wrong:
            code = "".join(L.get(c, c) for c in r["code"])
            others = "".join(
                f"<div class='o'>{n.replace('hier_A_', '')}: {'對' if predicted(runs[n][r['char']]) == truth else '錯'}</div>"
                for n in names[1:] if r["char"] in runs[n]
            )
            src = "" if r["source"] == "ZhHant" else "<div class='o'>簡體字形</div>"
            cards.append(f"<div class='card'>{input_png(r['char'])}<div class='ch'>{r['char']}</div><div>{code}</div>"
                         f"<div class='o'>P(合體字) {r['p_compound']:.2f}</div>{src}{others}</div>")
        n_truth = sum(r["compound"] == truth for r in main_run.values())
        sections.append(f"<h2>正確是{label}、預測成{wrong_label}：{len(wrong)} / {n_truth} 字</h2>{''.join(cards)}")
    page = (
        '<!doctype html><meta charset="utf-8"><title>A 整體字／合體字的錯誤</title>'
        "<style>body{font-family:sans-serif;max-width:1150px;margin:auto;padding:1em}"
        ".card{display:inline-block;width:232px;vertical-align:top;border:1px solid #ddd;margin:3px;padding:4px;text-align:center;font-size:13px}"
        ".ch{font-size:26px}.o{color:#666;font-size:12px}</style>"
        f"<h1>A 整體字／合體字：{names[0].replace('hier_A_', '')} 的錯誤（交叉驗證，每字都由沒看過它的模型預測）</h1>"
        "<p>正確答案取自 hkcards。圖是模型實際看到的 224×224 黑白輸入（AnimCJK 字形）。每類依模型把握程度排序，最有把握卻錯的在前。</p>"
        + "".join(sections)
    )
    (OUT / "hier_A_errors.html").write_text(page, encoding="utf-8")
    print("-> out/hier_A_errors.html")


if __name__ == "__main__":
    main()
