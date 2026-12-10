"""Loaders for every data source the decomposition experiments use.

All third-party data lives in cache/ (gitignored). See README.md for sources.
"""

from __future__ import annotations

import html as htmllib
import json
import re
from collections import defaultdict
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

HERE = Path(__file__).parent
CACHE = HERE / "cache"
REPO_EXPERIMENT = HERE.parent

KEY_NAMES = "日月金木水火土竹戈十大中一弓人心手口尸廿山女田難卜重"
LETTER_OF_NAME = {name: chr(ord("a") + i) for i, name in enumerate(KEY_NAMES)}
NAME_OF_LETTER = {v: k for k, v in LETTER_OF_NAME.items()}


@cache
def common_chars() -> list[str]:
    """The 4808 常用國字 (MOE 常用國字標準字體表), in table order."""
    text = (CACHE / "cjkvi-tables" / "zhangyong1979.txt").read_text(encoding="utf-8")
    return [ch for ch in text.split("\n", 1)[1] if not ch.isspace()]


@cache
def cangjie5_codes() -> dict[str, list[str]]:
    """char -> list of 五代 codes (rime-cangjie cangjie5.base, from 五倉世紀)."""
    codes: dict[str, list[str]] = defaultdict(list)
    started = False
    path = CACHE / "rime-cangjie" / "cangjie5.base.dict.yaml"
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("..."):
            started = True
            continue
        if not started or "\t" not in line:
            continue
        char, code = line.split("\t")[:2]
        codes[char].append(code)
    return dict(codes)


def primary_codes(char: str) -> list[str]:
    """五代 codes without the x-prefixed 難字 alternatives."""
    all_codes = cangjie5_codes().get(char, [])
    plain = [c for c in all_codes if not c.startswith("x")]
    return plain or all_codes


@cache
def ids_table() -> dict[str, list[str]]:
    table = {}
    for line in (CACHE / "cjkvi-ids" / "ids.txt").read_text(encoding="utf-8").splitlines():
        if line.startswith(("#", ";")):
            continue
        parts = line.split("\t")
        if len(parts) >= 3:
            table[parts[1]] = parts[2:]
    return table


@dataclass
class Glyph:
    char: str
    strokes: list[str]  # SVG path data, 1024x1024, y down (same frame as svgsZhHant files)
    medians: list[list[list[float]]]
    acjk: str | None = None
    decomposition: str | None = None
    source: str = "ZhHant"


_NUMBER_PAIR = re.compile(r"(-?\d+(?:\.\d+)?)[ ,](-?\d+(?:\.\d+)?)")


def _flip_path(d: str) -> str:
    """graphics*.txt is y-up (MakeMeAHanzi frame); convert to the SVG frame, y' = 900 - y.

    Paths only use absolute M/C/Q/Z commands, so every number pair is a point.
    """
    return _NUMBER_PAIR.sub(lambda m: f"{m.group(1)} {900 - float(m.group(2)):g}", d)


def _read_jsonl(path: Path) -> dict[str, dict]:
    rows = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            rows[row["character"]] = row
    return rows


@cache
def animcjk(variant: str = "ZhHant") -> dict[str, Glyph]:
    graphics = _read_jsonl(CACHE / "animCJK" / f"graphics{variant}.txt")
    dictionary = _read_jsonl(CACHE / "animCJK" / f"dictionary{variant}.txt")
    glyphs = {}
    for char, g in graphics.items():
        d = dictionary.get(char, {})
        glyphs[char] = Glyph(
            char=char,
            strokes=[_flip_path(d) for d in g["strokes"]],
            medians=[[[x, 900 - y] for x, y in m] for m in g["medians"]],
            acjk=d.get("acjk"),
            decomposition=d.get("decomposition"),
            source=variant,
        )
    return glyphs


# --------------------------------------------------------------------------
# hkcards.com pages (personal research cache, never committed)
# --------------------------------------------------------------------------


@dataclass
class HkPart:
    role: str  # 整體 | 字首 | 字身 | 次字首 | 次字身
    rule: str  # e.g. 取首尾碼, 一個碼
    keys: list[str]  # letters a..z


@dataclass
class HkEntry:
    char: str
    code: str  # letters, from the page header
    kind: str  # 連體字 | 分體字 | ... (first sentence)
    sentences: list[str]
    parts: list[HkPart] = field(default_factory=list)
    explanation: str = ""

    @property
    def part_code(self) -> str:
        return "".join("".join(p.keys) for p in self.parts)


def _text(fragment: str) -> str:
    return htmllib.unescape(re.sub(r"<[^>]+>", "", fragment)).strip()


def _letters(names: str) -> list[str]:
    return [LETTER_OF_NAME[n] for n in names if n in LETTER_OF_NAME]


_TOKEN = re.compile(
    r"<h4[^>]*>(?P<h4>.*?)</h4>"
    r"|<h5[^>]*>(?P<h5>.*?)</h5>"
    r'|<p class="text-center fw-bold fs-6[^"]*"[^>]*>(?P<rule>.*?)</p>'
    r'|<div class="text-center fw-bold fs-3">(?P<keys>.*?)</div>'
    r"|<p[^>]*>(?P<para>.*?)</p>",
    re.S,
)


def parse_hkcards(char: str, page: str) -> HkEntry | None:
    header = re.search(r"倉頡碼：<strong>(.*?)</strong>", page)
    start = page.find("字拆解規則</h2>")
    if not header or start < 0:
        return None
    end_candidates = [i for i in (page.find("倉頡碼之解説", start), page.find("倉頡速成練習專區", start)) if i > 0]
    section = page[start : min(end_candidates) if end_candidates else start + 20000]
    section = re.sub(r"<style.*?</style>", "", section, flags=re.S)

    sentences: list[str] = []
    parts: list[HkPart] = []
    role = "整體"
    rule = ""
    in_body = False
    for m in _TOKEN.finditer(section):
        if m.group("h4") is not None:
            role = _text(m.group("h4"))
            in_body = role == "字身"
            rule = ""
        elif m.group("h5") is not None:
            role = _text(m.group("h5"))
            rule = ""
        elif m.group("rule") is not None:
            text = _text(m.group("rule"))
            if not text.startswith("最多取") and not text.startswith("字身最多"):
                rule = text
        elif m.group("keys") is not None:
            parts.append(HkPart(role=role, rule=rule, keys=_letters(_text(m.group("keys")))))
        elif m.group("para") is not None:
            text = _text(m.group("para"))
            if text:
                sentences.append(text)
    del in_body

    explanation = ""
    exp_start = page.find("倉頡碼之解説")
    if exp_start > 0:
        exp_end = page.find("</section>", exp_start)
        explanation = re.sub(r"\s+", " ", _text(page[exp_start:exp_end]))

    kind_match = re.search(r"是「?([^「」，。]*?字)」?[，。]", sentences[0]) if sentences else None
    return HkEntry(
        char=char,
        code="".join(_letters(_text(header.group(1)))),
        kind=kind_match.group(1) if kind_match else (sentences[0] if sentences else ""),
        sentences=sentences,
        parts=parts,
        explanation=explanation,
    )


@cache
def hkcards_entries() -> dict[str, HkEntry]:
    entries = {}
    for path in sorted((CACHE / "hkcards" / "html").glob("*.html")):
        entry = parse_hkcards(path.stem, path.read_text(encoding="utf-8"))
        if entry:
            entries[path.stem] = entry
    return entries


def hkcards_image(char: str) -> Path | None:
    path = CACHE / "hkcards" / "img" / f"{char}.png"
    return path if path.exists() else None


# --------------------------------------------------------------------------
# The project's own hand labels (experiment/component_labels.json etc.)
# --------------------------------------------------------------------------


@cache
def own_component_labels() -> dict[str, dict]:
    return json.loads((REPO_EXPERIMENT / "component_labels.json").read_text(encoding="utf-8"))


@cache
def own_slot_forms() -> dict[str, dict]:
    return json.loads((REPO_EXPERIMENT / "aux_form_slots.json").read_text(encoding="utf-8"))


def glyph(char: str) -> Glyph | None:
    """Taiwan-standard AnimCJK glyph, else the ZhHans one (mainland shape and stroke order)."""
    return animcjk().get(char) or animcjk("ZhHans").get(char)
