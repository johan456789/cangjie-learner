"""Fetch hkcards.com Cangjie decomposition pages and sprite images.

Personal research cache only: the site is (c) hkcards.com with no license,
so everything lands in cache/hkcards/ (gitignored) and must never be committed.
Honours robots.txt Crawl-delay: 3 (one request every 3+ seconds).

Order: characters in both the 4808 list and AnimCJK ZhHant first (html+png),
then the rest of the 4808 (html only: their sprites have no AnimCJK glyph to transfer onto). Resumable: skips files
that already exist.
"""

import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
CACHE = HERE / "cache"
OUT = CACHE / "hkcards"
DELAY_SECONDS = 3.2
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) personal-research-script"


def load_common_chars() -> list[str]:
    text = (CACHE / "cjkvi-tables" / "zhangyong1979.txt").read_text(encoding="utf-8")
    body = text.split("\n", 1)[1]
    return [ch for ch in body if not ch.isspace()]


def load_animcjk_chars() -> set[str]:
    chars = set()
    with open(CACHE / "animCJK" / "dictionaryZhHant.txt", encoding="utf-8") as f:
        for line in f:
            chars.add(json.loads(line)["character"])
    return chars


def fetch(url: str, dest: Path) -> str:
    if dest.exists():
        return "cached"
    started = time.monotonic()
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = response.read()
    except urllib.error.HTTPError as error:
        status = f"http{error.code}"
    except (urllib.error.URLError, TimeoutError) as error:
        status = f"error:{error}"
    else:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        status = "ok"
    # Crawl-delay is the gap between request starts
    time.sleep(max(0.0, DELAY_SECONDS - (time.monotonic() - started)))
    return status


def page_url(char: str) -> str:
    return f"https://www.hkcards.com/cj/cj-char-{urllib.parse.quote(char)}.html"


def image_url(char: str) -> str:
    return f"https://www.hkcards.com/img/cj/{urllib.parse.quote(char)}.png"


def main() -> None:
    common = load_common_chars()
    covered = load_animcjk_chars()
    first = [c for c in common if c in covered]
    rest = [c for c in common if c not in covered]
    jobs = []
    for char in first:
        jobs.append((page_url(char), OUT / "html" / f"{char}.html"))
        jobs.append((image_url(char), OUT / "img" / f"{char}.png"))
    jobs += [(page_url(c), OUT / "html" / f"{c}.html") for c in rest]
    # sprites are only useful where AnimCJK has the glyph, so skip the rest

    log = open(OUT / "fetch_log.tsv", "a", encoding="utf-8")
    print(f"common={len(common)} animcjk_overlap={len(first)} jobs={len(jobs)}", flush=True)
    for index, (url, dest) in enumerate(jobs, 1):
        status = fetch(url, dest)
        if status != "cached":
            log.write(f"{dest.name}\t{status}\n")
            log.flush()
        if index % 100 == 0:
            print(f"{index}/{len(jobs)}", flush=True)
    print("done", flush=True)


if __name__ == "__main__":
    sys.exit(main())
