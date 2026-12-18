"""Reliability curves and expected calibration error (B10)."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

BINS = 10
BOOTSTRAP_RESAMPLES = 1000
BOOTSTRAP_SEED = 20261218  # fixed: the interval is reproducible


@dataclass(frozen=True)
class Bin:
    lower: float
    upper: float
    n: int
    mean_predicted: float
    observed: float


def reliability(p: np.ndarray, y: np.ndarray, bins: int = BINS) -> list[Bin]:
    """
    Equal-count bins by predicted probability (ties broken by input order); empty input → no bins.
    """
    n = len(p)
    if n == 0:
        return []
    order = np.lexsort((np.arange(n), p))
    out: list[Bin] = []
    for part in np.array_split(order, min(bins, n)):
        if len(part) == 0:
            continue
        pp, yy = p[part], y[part]
        out.append(
            Bin(
                lower=float(pp.min()),
                upper=float(pp.max()),
                n=len(part),
                mean_predicted=float(pp.mean()),
                observed=float(yy.mean()),
            )
        )
    return out


def ece(p: np.ndarray, y: np.ndarray, bins: int = BINS) -> float:
    """Σ (n_b / N) · |observed_b - mean_predicted_b| over equal-count bins."""
    n = len(p)
    if n == 0:
        return float("nan")
    return float(sum(b.n / n * abs(b.observed - b.mean_predicted) for b in reliability(p, y, bins)))


def ece_interval(p: np.ndarray, y: np.ndarray, bins: int = BINS) -> tuple[float, float]:
    """
    95 % percentile bootstrap interval of the ECE (seeded, so the same data gives the same
    interval).
    """
    n = len(p)
    if n == 0:
        return (float("nan"), float("nan"))
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    samples = np.empty(BOOTSTRAP_RESAMPLES)
    for i in range(BOOTSTRAP_RESAMPLES):
        idx = rng.integers(0, n, n)
        samples[i] = ece(p[idx], y[idx], bins)
    lo, hi = np.percentile(samples, [2.5, 97.5])
    return (float(lo), float(hi))
