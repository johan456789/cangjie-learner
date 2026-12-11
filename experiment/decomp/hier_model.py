"""Models for the A→B→C stages (D reuses the per-key tagger, model.py).

One encoder over [CLS] + key tokens + median points (same inputs as model.py), with
each key token also carrying its role. Heads:
  compound (A): CLS → logit of 合體字 (vs 整體字, which includes single-letter 字母)
  group (B, C):  point → logit of belonging to the first group (字首 / 次字首)
"""

from __future__ import annotations

import torch
from torch import nn

from dataset import MAX_STROKES, POINTS_PER_STROKE

ROLES = ["?", "字首", "字身", "次字首", "次字身"]  # "?" = role not given (stage A)


class HierModel(nn.Module):
    def __init__(self, task: str, d: int = 128, layers: int = 4, heads: int = 4, dropout: float = 0.1):
        super().__init__()
        assert task in ("A", "B", "C")
        self.config = {"task": task, "d": d, "layers": layers, "heads": heads, "dropout": dropout}
        self.task = task
        self.point_in = nn.Sequential(nn.Linear(9, d), nn.GELU(), nn.Linear(d, d))
        self.top_emb = nn.Embedding(5, d)
        self.sub_emb = nn.Embedding(5, d)
        self.op_emb = nn.Embedding(13, d)
        self.stroke_emb = nn.Embedding(MAX_STROKES, d)
        self.point_emb = nn.Embedding(POINTS_PER_STROKE, d)
        self.split_comp_emb = nn.Embedding(4, d)
        self.letter_emb = nn.Embedding(26, d)
        self.key_pos_emb = nn.Embedding(5, d)
        self.role_emb = nn.Embedding(len(ROLES), d)
        self.type_emb = nn.Embedding(3, d)
        self.cls = nn.Parameter(torch.zeros(1, 1, d))
        layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout, batch_first=True, norm_first=True)
        self.encoder = nn.TransformerEncoder(layer, layers, enable_nested_tensor=False)
        self.group_head = nn.Sequential(nn.Linear(d, d), nn.GELU(), nn.Linear(d, 1))
        self.compound_head = nn.Sequential(nn.Linear(d, d), nn.GELU(), nn.Linear(d, 1))

    def forward(self, feats, point_mask, letters, roles, key_mask):
        """feats (B,N,15) point_mask (B,N) letters/roles/key_mask (B,K).
        Returns group logits (B,N) and compound logits (B,)."""
        b = feats.shape[0]
        cont = torch.cat([feats[..., :5], feats[..., 9:11], feats[..., 12:14]], dim=-1)
        p = self.point_in(cont)
        p = p + self.top_emb(feats[..., 7].long().clamp(0, 4)) + self.sub_emb(feats[..., 8].long().clamp(0, 4))
        p = p + self.op_emb(feats[..., 11].long().clamp(0, 12))
        p = p + self.stroke_emb(feats[..., 5].long().clamp(max=MAX_STROKES - 1))
        p = p + self.point_emb(feats[..., 6].long().clamp(max=POINTS_PER_STROKE - 1))
        p = p + self.split_comp_emb(feats[..., 14].long().clamp(0, 3)) + self.type_emb.weight[2]
        k_idx = torch.arange(letters.shape[1], device=letters.device)
        k = self.letter_emb(letters) + self.key_pos_emb(k_idx)[None] + self.role_emb(roles) + self.type_emb.weight[1]
        c = self.cls.expand(b, 1, -1) + self.type_emb.weight[0]
        x = torch.cat([c, k, p], dim=1)
        pad = torch.cat([torch.zeros(b, 1, dtype=torch.bool, device=x.device), ~key_mask, ~point_mask], dim=1)
        h = self.encoder(x, src_key_padding_mask=pad)
        group = self.group_head(h[:, 1 + letters.shape[1] :]).squeeze(-1)
        return group, self.compound_head(h[:, 0]).squeeze(-1)
