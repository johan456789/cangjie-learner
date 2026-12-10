import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from decode import Priors, stroke_logp  # noqa: E402
from general_decode import (  # noqa: E402
    OFF,
    Candidate,
    best,
    generate,
    key_sequences,
    sequence_decode,
    split_variants,
    structure_of,
    weights_vector,
)


def W(k):
    return ((k, 0.0, 1.0),)


def test_structure_of_counts_inversions_reopens_splits_and_omits():
    # 世 pt: P's 乚 is the last stroke, the first 一 is split P|T
    segs = (((0, 0.0, 0.5), (1, 0.5, 1.0)), W(1), W(1), W(1), W(0))
    assert structure_of(segs, 2) == (0, 1, 1, 0, True)
    # 內 ob: 冂 (b) first, then 人 (o)
    assert structure_of((W(1), W(1), W(0), W(0)), 2) == (1, 0, 0, 0, True)
    # an omitted stroke inside a key's strokes gives it a second run
    assert structure_of((W(0), W(1), W(-1), W(1)), 2) == (0, 1, 0, 1, True)
    # a key without strokes is not a valid labelling
    assert structure_of((W(0), W(0)), 2)[-1] is False


def test_key_sequences_cover_all_orders_and_second_runs():
    seqs = key_sequences(3)
    assert {s for s in seqs if len(s) == 3} == {(0, 1, 2), (0, 2, 1), (1, 0, 2), (1, 2, 0), (2, 0, 1), (2, 1, 0)}
    assert (0, 1, 2, 0) in seqs  # 國: 囗 closed by the last stroke
    assert (0, 1, 0, 2) in seqs
    assert all(len(set(s)) == 3 for s in seqs)


def test_sequence_decode_follows_the_given_order():
    probs = np.array([[0, 0, 1], [0, 0, 1], [0, 1, 0], [0, 1, 0]], float) * 0.98 + 0.01
    lp = stroke_logp(np.repeat(probs, 8, axis=0))
    priors = Priors([])
    assert sequence_decode(lp, "ob", priors, (1, 0), None, 0.0, 1.0, 0.0)[1] == [1, 1, 0, 0]
    # forced into code order, the model's preference is overruled
    assert sequence_decode(lp, "ob", priors, (0, 1), None, 0.0, 1.0, 0.0)[1][0] == 0


def test_split_variants_split_at_key_boundaries():
    # 丈 jk: points of stroke 1 go 十 then 大
    point_lp = np.log(np.full((3, 8, 3), 1 / 3))
    point_lp[1, :3, 1] = 0.0
    point_lp[1, 3:, 2] = 0.0
    variants = split_variants([0, 1, 1], point_lp)
    assert (W(0), ((0, 0.0, 3 / 8), (1, 3 / 8, 1.0)), W(1)) in variants
    assert (W(0), ((0, 0.0, 0.5), (1, 0.5, 1.0)), W(1)) in variants


def test_generate_finds_a_split_stroke_and_rerank_prefers_it_when_allowed():
    pts = np.zeros((24, 3)) + 0.01
    pts[0:8, 1] = 0.98  # stroke 0: j
    pts[8:11, 1] = 0.98  # stroke 1: j then k
    pts[11:16, 2] = 0.98
    pts[16:24, 2] = 0.98  # stroke 2: k
    cands = generate(pts, 2)
    split = [c for c in cands if c.splits]
    assert split and split[0].segs[1][0][0] == 0 and split[0].segs[1][1][0] == 1
    loose = best(cands, weights_vector(0, 0, 1, 1, 1, 0.1))
    strict = best(cands, weights_vector(0, 0, 1, 1, 1, OFF))
    assert loose.splits == 1 and strict.splits == 0


def test_best_of_no_candidates_is_none():
    assert best([], weights_vector(1, 1, 1, 1, 1, 1)) is None
    assert isinstance(Candidate(()).features(), np.ndarray)
