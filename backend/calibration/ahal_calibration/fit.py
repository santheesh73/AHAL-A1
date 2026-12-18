"""
Logistic fits for the risk score (B10, ADR 0020). Deterministic: Newton's method with a fixed
tolerance and iteration cap, no randomness. Term weights are constrained to be ≥ 0: core gives a
negatively weighted term no contribution in its explanation, so a negative weight would move the
score without saying why.

The model is core's: p = sigmoid(β₀ + Σ βᵢ·xᵢ), with xᵢ the normalised terms in [0, 1].
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

MAX_ITER = 100
TOL = 1e-10


@dataclass(frozen=True)
class Fit:
    intercept: float
    terms: tuple[float, ...]
    iterations: int


def _sigmoid(z: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(z, -35.0, 35.0)))


def _newton(
    a: np.ndarray, y: np.ndarray, mean: np.ndarray, precision: np.ndarray, free: np.ndarray
) -> tuple[np.ndarray, int]:
    """
    MAP of a logistic model with an independent Gaussian prior (precision 0 = flat) on the `free`
    columns.
    """
    beta = mean.copy()
    beta[~free] = 0.0
    cols = np.flatnonzero(free)
    sub = a[:, cols]
    m, lam = mean[cols], precision[cols]
    b = beta[cols]
    it = 0
    while it < MAX_ITER:
        it += 1
        p = _sigmoid(sub @ b)
        grad = sub.T @ (p - y) + lam * (b - m)
        w = p * (1.0 - p)
        hess = (sub * w[:, None]).T @ sub + np.diag(lam) + 1e-9 * np.eye(len(cols))
        step = np.linalg.solve(hess, grad)
        b = b - step
        if float(np.max(np.abs(step))) < TOL:
            break
    beta[cols] = b
    return beta, it


def fit_logistic(
    x: np.ndarray,
    y: np.ndarray,
    prior_mean: np.ndarray | None = None,
    prior_precision: np.ndarray | None = None,
) -> Fit:
    """
    MAP logistic regression on [1, x] with term weights ≥ 0 (active set: a weight that comes out
    negative is fixed at 0 and the rest refitted, until none is). `prior_mean` / `prior_precision`
    cover the intercept and the terms (length 1 + k); default: flat intercept, precision 1 on terms
    around 0 (mild ridge).
    """
    n, k = x.shape
    if n == 0:
        raise ValueError("no rows to fit")
    a = np.hstack([np.ones((n, 1)), x])
    mean = np.zeros(k + 1) if prior_mean is None else np.asarray(prior_mean, dtype=float).copy()
    precision = (
        np.concatenate([[0.0], np.ones(k)])
        if prior_precision is None
        else np.asarray(prior_precision, dtype=float)
    )
    # A prior mean below the constraint is moved onto it (the constrained MAP cannot use it).
    mean[1:] = np.maximum(mean[1:], 0.0)
    free = np.ones(k + 1, dtype=bool)
    iterations = 0
    for _ in range(k + 1):
        beta, it = _newton(a, y, mean, precision, free)
        iterations += it
        negative = np.flatnonzero((beta[1:] < 0) & free[1:]) + 1
        if len(negative) == 0:
            break
        free[negative] = False
    beta[1:] = np.maximum(beta[1:], 0.0)
    return Fit(
        intercept=float(beta[0]), terms=tuple(float(v) for v in beta[1:]), iterations=iterations
    )


def shrinkage_precision(repo_fits: list[Fit], floor_variance: float) -> np.ndarray:
    """
    Empirical-Bayes prior precision per coefficient (intercept first): 1 / max(floor, variance of
    the per-repo estimates across repositories). With few repositories the variance is crude, so the
    floor matters; it is a reported parameter.
    """
    if len(repo_fits) < 2:
        width = len(repo_fits[0].terms) + 1 if repo_fits else 0
        return np.full(width, 1.0 / floor_variance)
    est = np.array([[f.intercept, *f.terms] for f in repo_fits], dtype=float)
    var = est.var(axis=0, ddof=1)
    return 1.0 / np.maximum(var, floor_variance)


def core_probability(fit: Fit, x: np.ndarray) -> np.ndarray:
    """
    The probability core reports, as score / 100: round(100·sigmoid(linear)), and 0 when no term
    carries positive weighted signal (core/risk/src/score.ts scoreRisk).
    """
    terms = np.asarray(fit.terms, dtype=float)
    weighted = x * terms
    signal = np.maximum(weighted, 0.0).sum(axis=1)
    linear = fit.intercept + weighted.sum(axis=1)
    # Math.round in JS rounds .5 up; np.round rounds half to even, so use floor(v + 0.5).
    score = np.floor(100.0 * _sigmoid(linear) + 0.5)
    return np.where(signal > 0, score, 0.0) / 100.0
