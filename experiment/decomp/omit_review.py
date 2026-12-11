"""Hand-check stage-A mistakes that the silver labels say skip no 字形.

If a code skips no 字形, 整體字 vs 合體字 gives the same code, so an A mistake there is
harmless — but "skips nothing" comes from silver per-key labels. This page lists every
character that any CV run got wrong and that silver marks as skipping nothing, with the
hkcards images, so the user can label whether the code really skips a 字形.

uv run python omit_review.py  -> builds out/omit_review.html (silver: skips nothing) and
                                 out/omit_review_skipped.html (silver: skips a 字形), serves on :5532
Labels are saved to out/omit_review.json (gitignored, derived from hkcards).
"""

from __future__ import annotations

import html
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import cjdata
from hier_labels import load_labelled, majority_key

OUT = cjdata.HERE / "out"
PAGES = {False: OUT / "omit_review.html", True: OUT / "omit_review_skipped.html"}
SAVED = OUT / "omit_review.json"
RUNS = {"hier_A_cnn": "第一次 CNN", "hier_A_animcjk": "只用 AnimCJK", "hier_A_multi": "多字型"}
PORT = 5532
L = cjdata.NAME_OF_LETTER
KEY_COLORS = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4"]


def load_run(name: str) -> dict[str, dict]:
    rows = map(json.loads, open(OUT / f"{name}_cv.jsonl", encoding="utf-8"))
    return {r["char"]: r for r in rows if r["source"] in ("AnimCJK", "ZhHant", "ZhHans")}


def is_wrong(r: dict) -> bool:
    return (r["p_compound"] > 0.5) != bool(r["compound"])


def skips_nothing(d: dict) -> bool:
    return not any(majority_key(st) < 0 for st in d["segments"])


def silver_svg(char: str, d: dict, size: int = 150) -> str:
    """AnimCJK strokes coloured by the silver key of each stroke; grey = skipped."""
    g = cjdata.glyph(char)
    paths = []
    for path, segments in zip(g.strokes, d["segments"]):
        k = majority_key(segments)
        color = KEY_COLORS[k % len(KEY_COLORS)] if k >= 0 else "#bbb"
        paths.append(f'<path d="{path}" fill="{color}"/>')
    return f'<svg viewBox="0 0 1024 1024" width="{size}" height="{size}">{"".join(paths)}</svg>'


def silver_legend(code: str) -> str:
    return "".join(f'<span style="color:{KEY_COLORS[i % len(KEY_COLORS)]}">■{L.get(c, c)}</span> ' for i, c in enumerate(code))


def build(silver_skips: bool) -> list[str]:
    """silver_skips=False: mistakes silver says skip nothing; True: mistakes silver says skip a 字形."""
    data = load_labelled()
    runs = {n: load_run(n) for n in RUNS}
    chars = sorted(
        {c for run in runs.values() for c, r in run.items() if c in data and is_wrong(r) and skips_nothing(data[c]) != silver_skips},
        key=lambda c: (-sum(c in run and is_wrong(run[c]) for run in runs.values()), c),
    )
    verdict = "有省略" if silver_skips else "不省略"
    cards = []
    for c in chars:
        d = data[c]
        r = next(run[c] for run in runs.values() if c in run)
        truth = "合體字" if r["compound"] else "整體字"
        wrong = "合體字" if not r["compound"] else "整體字"
        code = "".join(L.get(k, k) for k in r["code"])
        verdicts = " · ".join(f"{label}{'錯' if is_wrong(runs[n][c]) else '對'}" for n, label in RUNS.items() if c in runs[n])
        parts_img = cjdata.CACHE / "hkcards" / "img_parts" / f"{c}.png"
        parts = f'<img class="parts" src="../cache/hkcards/img_parts/{c}.png" alt="">' if parts_img.exists() else ""
        flag = "" if d["ok"] else '<span class="warn">silver 對應程式自己標記可能失敗</span>'
        e = html.escape(c)
        cards.append(
            f'<div class="card" data-char="{e}"><div class="head"><span class="ch">{e}</span> {code}　'
            f"hkcards：{truth}　模型判成：{wrong}　<span class='o'>{verdicts}</span> {flag}</div>"
            f'<img class="hk" src="../cache/hkcards/img/{c}.png" alt="hkcards 圖缺">{parts}'
            f'<div class="silver">{silver_svg(c, d)}<div class="o">silver 標記：每筆依取到的字母上色，灰色＝沒取到<br>{silver_legend(r["code"])}</div></div>'
            f'<div class="ask">取碼有沒有省略字形？'
            f'<label><input type="radio" name="{e}" value="不省略">不省略</label>'
            f'<label><input type="radio" name="{e}" value="有省略">有省略</label>'
            f'<label><input type="radio" name="{e}" value="不確定">不確定</label>'
            f'<input class="note" placeholder="備註（選填）"></div></div>'
        )
    page = f"""<!doctype html><meta charset="utf-8"><title>A 錯字：取碼有沒有省略字形（silver 說{verdict}）</title>
<style>
body{{font-family:sans-serif;max-width:1100px;margin:auto;padding:1em}}
.card{{border:1px solid #ccc;margin:10px 0;padding:8px;border-radius:6px}}
.card.done{{background:#f2fbf2}}
.head{{font-size:15px;margin-bottom:4px}}.ch{{font-size:30px}}
.o{{color:#666;font-size:13px}}.warn{{color:#c60;font-size:13px}}
img.hk,img.parts{{width:100%;max-width:1000px;display:block}}
img.parts{{max-width:600px;opacity:.95}}
.silver{{display:flex;gap:10px;align-items:center;margin:4px 0}}
.ask{{font-size:16px;margin-top:6px}}.ask label{{margin-left:14px;cursor:pointer}}
.note{{margin-left:14px;width:260px}}
#bar{{position:sticky;top:0;background:#fff;padding:6px 0;border-bottom:1px solid #ddd;z-index:1}}
</style>
<div id="bar"><b>A 判錯、且 silver 說「{verdict}」的字：{len(chars)} 個</b>　已標 <span id="count">0</span>／{len(chars)}　<span id="status" class="o"></span></div>
<p class="o">每個字：上方是 hkcards 取碼圖（紅色＝每一碼取的字形；從頭到尾都沒變紅的筆畫就是被省略），
有的話下方是 hkcards 的字首／字身分割圖，再下方是 silver 標記。依「幾次訓練判錯」排序。每次點選自動存檔。</p>
{"".join(cards)}
<script>
const statusEl = document.getElementById("status");
const cards = [...document.querySelectorAll(".card")];
const collect = () => Object.fromEntries(cards.flatMap(card => {{
  const picked = card.querySelector("input[type=radio]:checked");
  const note = card.querySelector(".note").value.trim();
  return picked || note ? [[card.dataset.char, {{answer: picked?.value ?? null, note}}]] : [];
}}));
const refresh = () => {{
  let done = 0;
  for (const card of cards) {{
    const isDone = !!card.querySelector("input[type=radio]:checked");
    card.classList.toggle("done", isDone);
    done += isDone;
  }}
  document.getElementById("count").textContent = done;
}};
const save = async () => {{
  refresh();
  try {{
    const response = await fetch("save", {{method: "POST", headers: {{"Content-Type": "application/json"}}, body: JSON.stringify({{...collect(), _chars: cards.map(card => card.dataset.char)}})}});
    statusEl.textContent = response.ok ? `已存檔 ${{new Date().toLocaleTimeString()}}` : "存檔失敗";
  }} catch {{ statusEl.textContent = "存檔失敗（伺服器沒開？）"; }}
}};
const load = async () => {{
  const saved = await (await fetch("saved")).json();
  for (const card of cards) {{
    const entry = saved[card.dataset.char];
    if (!entry) continue;
    if (entry.answer) card.querySelector(`input[value="${{entry.answer}}"]`).checked = true;
    card.querySelector(".note").value = entry.note ?? "";
  }}
  refresh();
}};
document.addEventListener("change", save);
load();
</script>"""
    PAGES[silver_skips].write_text(page, encoding="utf-8")
    return chars


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(cjdata.HERE), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/":
            self.send_response(302)
            self.send_header("Location", "/out/omit_review.html")
            self.end_headers()
        elif self.path.endswith("/saved"):
            body = SAVED.read_bytes() if SAVED.exists() else b"{}"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        else:
            super().do_GET()

    def do_POST(self):
        if not self.path.endswith("/save"):
            self.send_error(404)
            return
        labels = json.loads(SAVED.read_text(encoding="utf-8")) if SAVED.exists() else {}
        page_labels = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        for char in page_labels.pop("_chars", []):
            labels.pop(char, None)
        labels.update(page_labels)
        SAVED.write_text(json.dumps(labels, ensure_ascii=False, indent=1), encoding="utf-8")
        self.send_response(204)
        self.end_headers()


def main():
    for silver_skips, page in PAGES.items():
        print(f"{len(build(silver_skips))} chars -> http://0.0.0.0:{PORT}/out/{page.name}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
