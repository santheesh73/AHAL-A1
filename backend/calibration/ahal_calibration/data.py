"""
Calibration rows: reading the B10 dataset and converting live outcome exports (B8) to the same
shape.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable
from dataclasses import dataclass

import numpy as np

# Contract order of the seven risk terms (shared/contracts enums, core/risk/src/weights.ts
# TERM_NAMES).
TERM_NAMES: tuple[str, ...] = (
    "fan_in",
    "depth",
    "public_surface",
    "test_gap",
    "history",
    "uncertainty",
    "size",
)

ROW_VERSION = 1
# Outcomes that mean "the change later needed a fix". Post-merge CI failures are correlation, not
# attribution.
FIX_OUTCOMES = frozenset({"revert", "hotfix", "szz"})


@dataclass(frozen=True)
class Row:
    repo: str
    sha: str
    split: str  # "fit" | "evaluation"
    x: tuple[float, ...]  # normalised terms in TERM_NAMES order
    label: int  # 0 | 1


def canonical_line(value: object) -> str:
    """
    One line of canonical JSON (sorted keys, no whitespace): the row format the TypeScript side
    writes.
    """
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def parse_row(obj: dict) -> Row:
    if obj.get("v") != ROW_VERSION:
        raise ValueError(f"unsupported row version {obj.get('v')!r}")
    terms = obj["terms"]
    missing = [t for t in TERM_NAMES if t not in terms]
    if missing:
        raise ValueError(f"row {obj.get('sha')} lacks terms {missing}")
    x = tuple(float(terms[t]) for t in TERM_NAMES)
    if any(not (0.0 <= v <= 1.0) for v in x):
        raise ValueError(f"row {obj.get('sha')} has a term outside [0, 1]")
    if obj["split"] not in ("fit", "evaluation"):
        raise ValueError(f"row {obj.get('sha')} has split {obj['split']!r}")
    if obj["label"] not in (0, 1):
        raise ValueError(f"row {obj.get('sha')} has label {obj['label']!r}")
    return Row(repo=obj["repo"], sha=obj["sha"], split=obj["split"], x=x, label=int(obj["label"]))


def read_rows(texts: Iterable[str]) -> tuple[list[Row], str]:
    """
    Rows from JSONL texts, sorted by (repo, split, sha), and the sha256 of their canonical form.
    """
    rows: list[Row] = []
    seen: set[tuple[str, str]] = set()
    for text in texts:
        for line in text.splitlines():
            if not line.strip():
                continue
            row = parse_row(json.loads(line))
            if (row.repo, row.sha) in seen:
                raise ValueError(f"duplicate row {row.repo} {row.sha}")
            seen.add((row.repo, row.sha))
            rows.append(row)
    rows.sort(key=lambda r: (r.repo, r.split, r.sha))
    digest = hashlib.sha256()
    for r in rows:
        digest.update(f"{r.repo}\t{r.sha}\t{r.split}\t{r.label}\t{r.x!r}\n".encode())
    return rows, digest.hexdigest()


def matrix(rows: list[Row]) -> tuple[np.ndarray, np.ndarray]:
    x = np.array([r.x for r in rows], dtype=float).reshape(len(rows), len(TERM_NAMES))
    y = np.array([r.label for r in rows], dtype=float)
    return x, y


def rows_from_outcomes(lines: Iterable[str], fit_share: float = 0.7) -> list[dict]:
    """
    B8 `ahal outcomes export` lines → calibration rows. Only closed windows of the merged head count
    (an open window can still gain outcomes; a superseded prediction is not what merged). Label 1
    when any revert, hotfix or SZZ outcome was linked. Per repository, the earliest `fit_share` of
    windows by merge time are `fit`, the rest `evaluation` (time split, as in the benchmark).
    """
    by_repo: dict[str, list[dict]] = {}
    for line in lines:
        if not line.strip():
            continue
        o = json.loads(line)
        if o.get("v") != 1:
            raise ValueError(f"unsupported outcome export version {o.get('v')!r}")
        w = o["window"]
        if w["closedAt"] is None or not w["headMatches"]:
            continue
        p = o["prediction"]
        terms = {t["name"]: t["normalized"] for t in p["terms"]}
        row = {
            "v": ROW_VERSION,
            "repo": o["repo"],
            "sha": p["headSha"],
            "terms": {k: terms[k] for k in sorted(terms)},
            "score": p["score"],
            "weightsVersion": p["weightsVersion"],
            "label": int(any(x["type"] in FIX_OUTCOMES for x in o["outcomes"])),
            "labelSources": {
                m: sum(1 for x in o["outcomes"] if x["type"] == m)
                for m in ("hotfix", "revert", "szz")
            },
            "_mergedAt": w["mergedAt"],
        }
        by_repo.setdefault(o["repo"], []).append(row)
    out: list[dict] = []
    for repo in sorted(by_repo):
        items = sorted(by_repo[repo], key=lambda r: (r["_mergedAt"], r["sha"]))
        cut = round(len(items) * fit_share)
        for i, r in enumerate(items):
            r.pop("_mergedAt")
            r["split"] = "fit" if i < cut else "evaluation"
            out.append(r)
    return out
