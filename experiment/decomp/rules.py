"""倉頡五代 取碼 rules.

A decomposition gives every part its *full* key sequence (the keys you would
type for that shape on its own, already broken into 字母 / 輔助字形). The rules
pick which keys survive:

  字母          the key itself
  連體字 (整體) 首、二、三、尾 (all keys if 4 or fewer)
  分體字        字首 取首尾 (max 2) + 字身 (max 3):
                  字身 undivided:  首、二、尾 (all if 3 or fewer)
                  字身 divided into 次字首 + 次字身:
                    次字身 has 1 key  -> 次字首 取首尾 (max 2), 次字身 1
                    otherwise         -> 次字首 取首 (1),       次字身 取首尾 (max 2)

Every hkcards page parsed so far satisfies check_parts (0 violations).
"""

from __future__ import annotations

from dataclasses import dataclass


def first_last(keys: str, limit: int = 2) -> str:
    return keys if len(keys) <= limit else keys[0] + keys[-1]


def first_second_last(keys: str) -> str:
    return keys if len(keys) <= 3 else keys[0] + keys[1] + keys[-1]


def first_second_third_last(keys: str) -> str:
    return keys if len(keys) <= 4 else keys[:3] + keys[-1]


@dataclass
class Decomposition:
    kind: str  # 字母 | 連體 | 分體
    whole: str = ""  # 字母 / 連體: full keys
    head: str = ""  # 分體: 字首 full keys
    body: str = ""  # 分體 with undivided 字身
    sub_head: str = ""  # 分體 with divided 字身
    sub_body: str = ""

    @property
    def is_body_divided(self) -> bool:
        return bool(self.sub_head)


def take_keys(d: Decomposition) -> list[tuple[str, str]]:
    """Return [(role, kept keys)] in code order."""
    if d.kind == "字母":
        return [("字母", d.whole[:1])]
    if d.kind == "連體":
        return [("整體", first_second_third_last(d.whole))]
    if d.kind != "分體":
        raise ValueError(d.kind)
    parts = [("字首", first_last(d.head))]
    if not d.is_body_divided:
        parts.append(("字身", first_second_last(d.body)))
    elif len(d.sub_body) == 1:
        parts += [("次字首", first_last(d.sub_head)), ("次字身", d.sub_body)]
    else:
        parts += [("次字首", d.sub_head[:1]), ("次字身", first_last(d.sub_body))]
    return parts


def code_of(d: Decomposition) -> str:
    return "".join(keys for _, keys in take_keys(d))


ROLE_LIMITS = {"整體": 4, "字首": 2, "字身": 3, "次字首": 2, "次字身": 2, "字母": 1}


def check_parts(parts: list[tuple[str, str]]) -> list[str]:
    """Validate an already-selected part list (as on hkcards) against the rules."""
    problems = []
    roles = [r for r, _ in parts]
    allowed = (
        ["字母"],
        ["整體"],
        ["字首", "字身"],
        ["字首", "次字首", "次字身"],
    )
    if roles and roles not in [list(a) for a in allowed]:
        problems.append(f"role sequence {roles}")
    for role, keys in parts:
        if len(keys) > ROLE_LIMITS.get(role, 5):
            problems.append(f"{role} has {len(keys)} keys")
    if roles == ["字首", "次字首", "次字身"]:
        sub_head, sub_body = parts[1][1], parts[2][1]
        if len(sub_head) + len(sub_body) > 3 or (len(sub_head) == 2 and len(sub_body) != 1):
            problems.append(f"次字首/次字身 split {len(sub_head)}+{len(sub_body)}")
    if len("".join(k for _, k in parts)) > 5:
        problems.append("more than 5 keys")
    return problems
