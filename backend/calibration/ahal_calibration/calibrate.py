"""
The calibration run (B10, ADR 0020): fit on the `fit` split, judge on the held-out `evaluation`
split only.

- Pooled prior: one fit over the fit rows of every repository.
- Per repository with ≥ MIN_POSITIVES positive fit rows: a MAP fit centred on the pooled weights,
  with an empirical-Bayes prior precision from the spread of the per-repository estimates (floored).
- Each set of weights gets a held-out reliability curve and ECE measured on core's own score
  (rounded sigmoid, 0 without signal). `calibrated` is true only when ECE ≤ ECE_TARGET on at least
  MIN_HELD_OUT held-out rows.

Same rows and parameters → byte-identical output (no clock, seeded bootstrap).
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

import numpy as np

from ahal_calibration.data import TERM_NAMES, Row, matrix
from ahal_calibration.fit import (
    MAX_ITER,
    TOL,
    Fit,
    core_probability,
    fit_logistic,
    shrinkage_precision,
)
from ahal_calibration.reliability import ece, ece_interval, reliability

OUTPUT_VERSION = 1
ECE_TARGET = 0.05
MIN_POSITIVES = 50
MIN_HELD_OUT = 50
FLOOR_VARIANCE = 0.25

# core/risk/src/weights.ts V0_HANDSET, for the baseline row (keep in sync; a TS test checks the
# copy).
V0_HANDSET = Fit(intercept=-3.0, terms=(1.2, 0.8, 1.5, 1.0, 1.2, 0.6, 0.7), iterations=0)


def _r(v: float) -> float:
    return round(float(v), 6)


# Bump when the fitting method changes in a way the parameters below do not capture.
FITTER_VERSION = 1


def version_tag(digest: str) -> str:
    """
    8 hex characters naming a run: the input rows and everything that shapes the fit, so the same
    version always means the same weights (publishing refuses a version with different weights).
    """
    params = {
        "fitter": FITTER_VERSION,
        "output": OUTPUT_VERSION,
        "eceTarget": ECE_TARGET,
        "minPositives": MIN_POSITIVES,
        "minHeldOut": MIN_HELD_OUT,
        "floorVariance": FLOOR_VARIANCE,
        "maxIter": MAX_ITER,
        "tol": TOL,
    }
    key = digest + json.dumps(params, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(key.encode()).hexdigest()[:8]


def _rounded(fit: Fit) -> Fit:
    """The weights as published (6 decimals): evaluation scores exactly what core will."""
    return Fit(
        intercept=_r(fit.intercept),
        terms=tuple(_r(w) for w in fit.terms),
        iterations=fit.iterations,
    )


@dataclass(frozen=True)
class Evaluation:
    n: int
    positives: int
    ece: float | None
    interval: tuple[float, float] | None
    bins: list[dict]


def evaluate(fit: Fit, rows: list[Row]) -> Evaluation:
    if not rows:
        return Evaluation(n=0, positives=0, ece=None, interval=None, bins=[])
    x, y = matrix(rows)
    p = core_probability(fit, x)
    lo, hi = ece_interval(p, y)
    return Evaluation(
        n=len(rows),
        positives=int(y.sum()),
        ece=_r(ece(p, y)),
        interval=(_r(lo), _r(hi)),
        bins=[
            {
                "lower": _r(b.lower),
                "upper": _r(b.upper),
                "n": b.n,
                "meanPredicted": _r(b.mean_predicted),
                "observed": _r(b.observed),
            }
            for b in reliability(p, y)
        ],
    )


def _entry(
    scope: str, repo: str | None, version: str, fit: Fit, fit_rows: list[Row], held: list[Row]
):
    fit = _rounded(fit)
    ev = evaluate(fit, held)
    calibrated = ev.ece is not None and ev.n >= MIN_HELD_OUT and ev.ece <= ECE_TARGET
    return {
        "scope": scope,
        "repo": repo,
        "version": version,
        "intercept": _r(fit.intercept),
        "terms": {name: _r(w) for name, w in zip(TERM_NAMES, fit.terms, strict=True)},
        "calibrated": calibrated,
        "ece": ev.ece,
        "eceInterval": list(ev.interval) if ev.interval else None,
        "reliability": ev.bins,
        "n": {"fit": len(fit_rows), "evaluation": ev.n},
        "positives": {"fit": sum(r.label for r in fit_rows), "evaluation": ev.positives},
    }


def calibrate(rows: list[Row], digest: str) -> dict:
    fit_rows = [r for r in rows if r.split == "fit"]
    held = [r for r in rows if r.split == "evaluation"]
    if not fit_rows:
        raise ValueError("no fit rows")
    tag = version_tag(digest)
    x, y = matrix(fit_rows)
    pooled = fit_logistic(x, y)
    repos = sorted({r.repo for r in rows})

    eligible: dict[str, list[Row]] = {}
    for repo in repos:
        rr = [r for r in fit_rows if r.repo == repo]
        if sum(r.label for r in rr) >= MIN_POSITIVES:
            eligible[repo] = rr
    # Per-repository estimates around the pooled fit, for the spread (weak prior: pooled mean,
    # precision 1e-3).
    weak = np.concatenate([[1e-3], np.full(len(TERM_NAMES), 1e-3)])
    mean = np.array([pooled.intercept, *pooled.terms])
    own = {
        repo: fit_logistic(*matrix(rr), prior_mean=mean, prior_precision=weak)
        for repo, rr in eligible.items()
    }
    precision = shrinkage_precision(list(own.values()), FLOOR_VARIANCE)

    weights = [_entry("pooled", None, f"pooled-{tag}", pooled, fit_rows, held)]
    per_repo_pooled = {}
    for repo in repos:
        repo_held = [r for r in held if r.repo == repo]
        per_repo_pooled[repo] = evaluate(pooled, repo_held)
        if repo in eligible:
            shrunk = fit_logistic(
                *matrix(eligible[repo]), prior_mean=mean, prior_precision=precision
            )
            weights.append(
                _entry("repo", repo, f"repo-{repo}-{tag}", shrunk, eligible[repo], repo_held)
            )

    baseline = evaluate(V0_HANDSET, held)
    return {
        "v": OUTPUT_VERSION,
        "input": {"rows": len(rows), "sha256": digest, "repos": repos},
        "params": {
            "eceTarget": ECE_TARGET,
            "minPositives": MIN_POSITIVES,
            "minHeldOut": MIN_HELD_OUT,
            "floorVariance": FLOOR_VARIANCE,
            "shrinkagePrecision": [_r(v) for v in precision],
        },
        "baseline": {
            "version": "v0-handset",
            "ece": baseline.ece,
            "eceInterval": list(baseline.interval) if baseline.interval else None,
            "reliability": baseline.bins,
        },
        "pooledByRepo": {
            repo: {"n": ev.n, "positives": ev.positives, "ece": ev.ece}
            for repo, ev in per_repo_pooled.items()
        },
        "weights": weights,
    }


def _pct(v: float | None) -> str:
    return "—" if v is None else f"{v * 100:.1f} %"


def render_report(doc: dict) -> str:
    lines = [
        "# B10 calibration run",
        "",
        f"Input: {doc['input']['rows']} rows from {', '.join(doc['input']['repos'])} "
        f"(sha256 `{doc['input']['sha256'][:16]}…`). Fit on the `fit` split; every number below "
        "is on the held-out `evaluation` split, measured on core's own score (rounded, 0 without "
        "signal).",
        "",
        f"Target: ECE ≤ {doc['params']['eceTarget']} on at least "
        f"{doc['params']['minHeldOut']} held-out rows. Interval: 95 % bootstrap.",
        "",
        "| Weights | Held-out n | Positives | ECE | 95 % interval | Calibrated |",
        "| --- | ---: | ---: | ---: | --- | --- |",
    ]
    b = doc["baseline"]
    held_n = sum(v["n"] for v in doc["pooledByRepo"].values())
    held_pos = sum(v["positives"] for v in doc["pooledByRepo"].values())
    iv = b["eceInterval"]
    lines.append(
        f"| v0-handset (today) | {held_n} | {held_pos} | {_pct(b['ece'])} | "
        f"{_pct(iv[0]) if iv else '—'} to {_pct(iv[1]) if iv else '—'} | no |"
    )
    for w in doc["weights"]:
        iv = w["eceInterval"]
        interval = f"{_pct(iv[0])} to {_pct(iv[1])}" if iv else "—"
        lines.append(
            f"| `{w['version']}` | {w['n']['evaluation']} | {w['positives']['evaluation']} | "
            f"{_pct(w['ece'])} | {interval} | {'**yes**' if w['calibrated'] else 'no'} |"
        )
    lines += [
        "",
        "Pooled weights per repository (held out):",
        "",
        "| Repo | n | Positives | ECE |",
        "| --- | ---: | ---: | ---: |",
    ]
    for repo, v in doc["pooledByRepo"].items():
        lines.append(f"| {repo} | {v['n']} | {v['positives']} | {_pct(v['ece'])} |")
    lines += [
        "",
        "## Coefficients",
        "",
        "| Weights | β₀ | " + " | ".join(TERM_NAMES) + " |",
        "| --- | " + "---: | " * (len(TERM_NAMES) + 1),
    ]
    lines.append("| v0-handset | -3 | " + " | ".join(f"{v:g}" for v in V0_HANDSET.terms) + " |")
    for w in doc["weights"]:
        lines.append(
            f"| `{w['version']}` | {w['intercept']:.3f} | "
            + " | ".join(f"{w['terms'][t]:.3f}" for t in TERM_NAMES)
            + " |"
        )
    for w in [{"version": "v0-handset", "reliability": b["reliability"]}, *doc["weights"]]:
        lines += [
            "",
            f"## Reliability: `{w['version']}`",
            "",
            "| Bin | n | Predicted range | Mean predicted | Observed |",
            "| ---: | ---: | --- | ---: | ---: |",
        ]
        for i, bin_ in enumerate(w["reliability"], 1):
            lines.append(
                f"| {i} | {bin_['n']} | {_pct(bin_['lower'])} to {_pct(bin_['upper'])} | "
                f"{_pct(bin_['meanPredicted'])} | {_pct(bin_['observed'])} |"
            )
    return "\n".join(lines) + "\n"
