import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from decode import Priors, key_order, segment_decode, stroke_logp  # noqa: E402


def _row(char, code, slots):
    return {"char": char, "code": code, "ok": True, "strokes": [{"slot": s} for s in slots]}


def test_key_order():
    assert key_order([0, 0, 1, 1]) == (0, 1)
    assert key_order([1, 1, 1, 1, 0]) == (1, 0)
    assert key_order([0, -1, 0, 1]) == (0, 1)
    assert key_order([0, 1, 0]) is None


def test_length_prior_moves_the_boundary():
    # 口 (r) has 3 strokes in training; the model is unsure about stroke 2
    priors = Priors([_row(f"x{i}", "rc", [0, 0, 0, 1, 1]) for i in range(20)])
    probs = np.array([[0.0, 1.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.45, 0.55], [0.0, 0.0, 1.0], [0.0, 0.0, 1.0]])
    lp = stroke_logp(np.repeat(probs, 8, axis=0))
    assert segment_decode(lp, "rc", priors, w_len=0.0, omit_pen=1.0, w_order=0.0)[0] == [0, 0, 1, 1, 1]
    assert segment_decode(lp, "rc", priors, w_len=0.4, omit_pen=1.0, w_order=0.0)[0] == [0, 0, 0, 1, 1]


def test_seen_key_order_is_decodable():
    priors = Priors([_row(f"x{i}", "pt", [1, 1, 1, 1, 0]) for i in range(5)])
    probs = np.array([[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0]], float) * 0.98 + 0.01
    lp = stroke_logp(np.repeat(probs, 8, axis=0))
    assert segment_decode(lp, "pt", priors, w_len=0.0, omit_pen=1.0, w_order=0.05)[0] == [1, 1, 1, 1, 0]


def test_too_few_strokes_returns_none():
    priors = Priors([])
    lp = stroke_logp(np.full((8, 4), 0.25))
    assert segment_decode(lp, "abc", priors)[0] is None
