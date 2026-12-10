import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from rules import Decomposition, check_parts, code_of, take_keys  # noqa: E402


def test_letter():
    assert code_of(Decomposition("字母", whole="m")) == "m"


def test_connected_takes_first_three_and_last():
    # 丐 myvs (4 keys, all kept)
    assert code_of(Decomposition("連體", whole="myvs")) == "myvs"
    # a 6-key whole keeps 1,2,3,last
    assert code_of(Decomposition("連體", whole="abcdef")) == "abcf"


def test_head_takes_first_and_last():
    # 艙 hyoir: 字首 舟 keeps 首尾 (竹…卜), 字身 倉 = 次字首 人 + 次字身 戈…口
    d = Decomposition("分體", head="hmy", sub_head="o", sub_body="imr")
    assert take_keys(d) == [("字首", "hy"), ("次字首", "o"), ("次字身", "ir")]
    assert code_of(d) == "hyoir"


def test_body_undivided_takes_first_second_last():
    # 好 vnd: 字首 女 v, 字身 子 nd
    assert code_of(Decomposition("分體", head="v", body="nd")) == "vnd"
    assert code_of(Decomposition("分體", head="v", body="abcd")) == "vabd"


def test_divided_body_with_single_key_sub_body():
    # 務 pattern: 次字首 取首尾 (2) + 次字身 1
    d = Decomposition("分體", head="nh", sub_head="oke", sub_body="s")
    assert take_keys(d)[1:] == [("次字首", "oe"), ("次字身", "s")]


def test_check_parts_accepts_hkcards_patterns():
    assert check_parts([("字首", "hy"), ("次字首", "o"), ("次字身", "ir")]) == []
    assert check_parts([("整體", "myvs")]) == []
    assert check_parts([("字首", "ne"), ("字身", "m")]) == []


def test_check_parts_rejects_bad_splits():
    assert check_parts([("字首", "abc"), ("字身", "d")])
    assert check_parts([("字首", "a"), ("次字首", "bc"), ("次字身", "de")])
