#!/usr/bin/env bash
# Re-run everything on whatever hkcards data has been fetched so far.
# The scraper (scrape_hkcards.py) can keep running meanwhile; all steps are incremental or cheap.
set -euo pipefail
cd "$(dirname "$0")"
export PYTHONWARNINGS=ignore
uv run python transfer.py                       # new characters only
uv run python compare_sources.py --reuse | head -3
uv run python structure_rules.py | head -1
uv run python train.py --epochs 200 | tail -40
uv run python export_structures.py | head -3
uv run python pipeline.py                       # all 4808 that have an AnimCJK glyph
uv run python eval_forms.py | head -2
