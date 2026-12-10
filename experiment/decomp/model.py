"""Stroke-point tagger: predicts each median point's key slot (D) and the
character's structure class (A/B/C), given the glyph and its known code."""

from __future__ import annotations

import torch
from torch import nn

from dataset import MAX_STROKES, POINTS_PER_STROKE, STRUCTURES, structure_length

N_LETTERS = 26
MAX_KEYS = 5


class DecompositionModel(nn.Module):
    def __init__(
        self,
        d: int = 128,
        layers: int = 4,
        heads: int = 4,
        dropout: float = 0.1,
        stroke_index: bool = True,
        split_component: bool = False,
    ):
        """stroke_index=False hides the absolute stroke number (a shortcut to "keys follow
        stroke order"); split_component=True adds which ':' component a stroke belongs to
        (feature column 14: 0 none, 1.. per component, 國's 囗 strokes 0, 1, 10 share one)."""
        super().__init__()
        self.config = {"d": d, "layers": layers, "heads": heads, "dropout": dropout, "stroke_index": stroke_index, "split_component": split_component}
        self.use_stroke_index = stroke_index
        self.use_split_component = split_component
        self.split_comp_emb = nn.Embedding(4, d) if split_component else None
        self.point_in = nn.Sequential(nn.Linear(9, d), nn.GELU(), nn.Linear(d, d))
        self.top_emb = nn.Embedding(5, d)
        self.sub_emb = nn.Embedding(5, d)
        self.op_emb = nn.Embedding(len("⿰⿱⿲⿳⿴⿵⿶⿷⿸⿹⿺⿻") + 1, d)
        self.stroke_emb = nn.Embedding(MAX_STROKES, d)
        self.point_emb = nn.Embedding(POINTS_PER_STROKE, d)
        self.letter_emb = nn.Embedding(N_LETTERS, d)
        self.key_pos_emb = nn.Embedding(MAX_KEYS, d)
        self.type_emb = nn.Embedding(3, d)  # 0 cls, 1 key, 2 point
        self.cls = nn.Parameter(torch.zeros(1, 1, d))
        layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout, batch_first=True, norm_first=True)
        self.encoder = nn.TransformerEncoder(layer, layers)
        self.query = nn.Linear(d, d)
        self.key = nn.Linear(d, d)
        self.omit = nn.Parameter(torch.zeros(d))
        self.structure_head = nn.Sequential(nn.Linear(d, d), nn.GELU(), nn.Linear(d, len(STRUCTURES)))
        lengths = torch.tensor([structure_length(i) for i in range(len(STRUCTURES))])
        self.register_buffer("structure_lengths", lengths)

    def forward(self, feats, point_mask, letters, key_mask):
        """feats (B,N,14) point_mask (B,N) letters (B,K) key_mask (B,K).

        Returns slot logits (B,N,1+K) [omit, key0..] and structure logits (B,S)."""
        b = feats.shape[0]
        cont = torch.cat([feats[..., :5], feats[..., 9:11], feats[..., 12:14]], dim=-1)
        p = self.point_in(cont)
        p = p + self.top_emb(feats[..., 7].long().clamp(0, 4)) + self.sub_emb(feats[..., 8].long().clamp(0, 4))
        p = p + self.op_emb(feats[..., 11].long())
        if self.use_stroke_index:
            p = p + self.stroke_emb(feats[..., 5].long().clamp(max=MAX_STROKES - 1))
        if self.use_split_component:
            p = p + self.split_comp_emb(feats[..., 14].long().clamp(0, 3))
        p = p + self.point_emb(feats[..., 6].long().clamp(max=POINTS_PER_STROKE - 1))
        p = p + self.type_emb.weight[2]
        k_idx = torch.arange(letters.shape[1], device=letters.device)
        k = self.letter_emb(letters) + self.key_pos_emb(k_idx)[None] + self.type_emb.weight[1]
        c = self.cls.expand(b, 1, -1) + self.type_emb.weight[0]
        x = torch.cat([c, k, p], dim=1)
        pad = torch.cat([torch.zeros(b, 1, dtype=torch.bool, device=x.device), ~key_mask, ~point_mask], dim=1)
        h = self.encoder(x, src_key_padding_mask=pad)
        h_cls, h_keys, h_pts = h[:, 0], h[:, 1 : 1 + letters.shape[1]], h[:, 1 + letters.shape[1] :]
        q = self.query(h_pts)  # B,N,d
        keys = torch.cat([self.omit.expand(b, 1, -1), self.key(h_keys)], dim=1)  # B,1+K,d
        slot_logits = torch.einsum("bnd,bkd->bnk", q, keys) / q.shape[-1] ** 0.5
        key_valid = torch.cat([torch.ones(b, 1, dtype=torch.bool, device=x.device), key_mask], dim=1)
        slot_logits = slot_logits.masked_fill(~key_valid[:, None, :], -1e4)
        s_logits = self.structure_head(h_cls)
        n_keys = key_mask.sum(1, keepdim=True)
        s_logits = s_logits.masked_fill(self.structure_lengths[None] != n_keys, -1e4)
        return slot_logits, s_logits
