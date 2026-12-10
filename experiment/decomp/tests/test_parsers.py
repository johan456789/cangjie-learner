import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cjdata import parse_hkcards  # noqa: E402
from dataset import STRUCTURE_INDEX, parse_acjk, structure_of_entry  # noqa: E402


def test_parse_acjk_left_right():
    op, comps = parse_acjk("好⿰女.3子3", 6)
    assert op == 1
    assert comps == [(1, 0)] * 3 + [(2, 0)] * 3


def test_parse_acjk_nested_component():
    _, comps = parse_acjk("鰥⿰魚.11眔⿱⺫5氺5", 21)
    assert comps[:11] == [(1, 0)] * 11
    assert comps[11:16] == [(2, 1)] * 5
    assert comps[16:] == [(2, 2)] * 5


def test_parse_acjk_split_component_comes_back():
    # 國: 囗 is written in two parts around 或
    _, comps = parse_acjk("國⿴囗.:2或8囗.:1", 11)
    assert [t for t, _ in comps] == [1, 1] + [2] * 8 + [3]


def test_parse_acjk_rejects_wrong_count():
    assert parse_acjk("好⿰女.3子3", 7) is None


# A hand-written page fragment with the same markup shape as the site
PAGE = """
倉頡碼：<strong>竹卜人戈口</strong>
<h2>「艙」字拆解規則</h2>
<section class="cj-rule"><p class="mb-4">「艙」是分體字，可以拆做字首和字身。</p>
<h4>字首</h4><p class="text-center fw-bold fs-6 my-1">最多取2個碼</p>
<p class="text-center fw-bold fs-6 mb-1">取首尾碼</p><div class="text-center fw-bold fs-3">竹 卜</div>
<h4>字身</h4><p class="text-center fw-bold fs-6 my-1">字身最多取3個碼</p>
<h5>次字首</h5><p class="text-center fw-bold fs-6 mb-1">一個碼</p><div class="text-center fw-bold fs-3">人</div>
<h5>次字身</h5><p class="text-center fw-bold fs-6 mb-1">取首尾碼</p><div class="text-center fw-bold fs-3">戈 口</div>
</section>
<h2>倉頡速成練習專區</h2>
"""


def test_parse_hkcards_divided_body():
    e = parse_hkcards("艙", PAGE)
    assert e.code == "hyoir"
    assert e.kind == "分體字"
    assert [(p.role, p.rule, "".join(p.keys)) for p in e.parts] == [
        ("字首", "取首尾碼", "hy"),
        ("次字首", "一個碼", "o"),
        ("次字身", "取首尾碼", "ir"),
    ]
    assert e.part_code == e.code
    assert structure_of_entry(e) == STRUCTURE_INDEX[(("字首", 2), ("次字首", 1), ("次字身", 2))]


def test_split_components_from_acjk():
    from dataset import split_components

    assert split_components("國⿴囗.:2或8囗.:1", 11) == [("囗", (0, 1, 10))]
    assert split_components("成⿵戊⿰戈.:1丿1𠃌1戈.:3", 6) == [("戈", (0, 3, 4, 5))]
    assert split_components("也⿻乜:𠃌1丨1乜:乚.1", 3) == [("乜", (0, 2))]
    assert split_components("世⿻廿:一.1廿:3𠃊1", 5) == []  # 廿's pieces are adjacent: one run
    assert split_components("國⿴囗.:2或8囗.:1", 12) == []  # counts must add up
