import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from transfer import _segments, _stroke_options, _viterbi, decode_assignment  # noqa: E402


def test_viterbi_smooths_a_single_flip():
    # key 0 everywhere except one noisy point -> stays key 0
    d = np.array([[0, 0, 0, 9, 0, 0, 0], [9, 9, 9, 0, 9, 9, 9]], dtype=float)
    assert _viterbi(d).tolist() == [0] * 7


def test_viterbi_keeps_a_real_switch():
    d = np.array([[0] * 6 + [9] * 6, [9] * 6 + [0] * 6], dtype=float)
    assert _viterbi(d).tolist() == [0] * 6 + [1] * 6


def test_segments_merge_tiny_runs():
    labels = np.array([0] * 10 + [1] + [0] * 9)
    assert _segments(labels) == [(0, 0.0, 1.0)]


def test_decode_gives_every_key_a_stroke():
    # stroke evidence says everything is key 1, but key 0 must get something:
    # the cheapest fix is the first stroke, which is ambiguous
    opts = [
        _stroke_options(np.array([0, 0, 1, 1]), 2),
        _stroke_options(np.array([1, 1, 1, 1]), 2),
        _stroke_options(np.array([1, 1, 1, 1]), 2),
    ]
    chosen = decode_assignment(opts, 2)
    used = {seg[0] for segs in chosen for seg in segs}
    assert used == {0, 1}
    assert chosen[1] == [(1, 0.0, 1.0)] and chosen[2] == [(1, 0.0, 1.0)]


def test_decode_allows_omitted_strokes():
    opts = [
        _stroke_options(np.array([0, 0, 0, 0]), 2),
        _stroke_options(np.array([-1, -1, -1, -1]), 2),
        _stroke_options(np.array([1, 1, 1, 1]), 2),
    ]
    assert decode_assignment(opts, 2) == [[(0, 0.0, 1.0)], [(-1, 0.0, 1.0)], [(1, 0.0, 1.0)]]
