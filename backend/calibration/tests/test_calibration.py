import json
import re
from pathlib import Path

import numpy as np
import pytest

from ahal_calibration.calibrate import (
    ECE_TARGET,
    V0_HANDSET,
    calibrate,
    render_report,
    version_tag,
)
from ahal_calibration.cli import main
from ahal_calibration.data import TERM_NAMES, canonical_line, read_rows, rows_from_outcomes
from ahal_calibration.fit import Fit, core_probability, fit_logistic, shrinkage_precision
from ahal_calibration.reliability import ece, ece_interval, reliability

K = len(TERM_NAMES)


def synthetic(n: int, beta0: float, beta: list[float], seed: int) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    x = rng.random((n, K))
    p = 1 / (1 + np.exp(-(beta0 + x @ np.array(beta))))
    return x, (rng.random(n) < p).astype(float)


TRUE = [1.0, 0.5, 2.0, 0.0, 1.5, 0.2, 0.8]


def rows_text(
    repo: str, n: int, beta0: float, beta: list[float], seed: int, fit_share: float = 0.7
) -> str:
    x, y = synthetic(n, beta0, beta, seed)
    cut = int(n * fit_share)
    lines = []
    for i in range(n):
        lines.append(
            canonical_line(
                {
                    "v": 1,
                    "repo": repo,
                    "sha": f"{seed:04d}{i:036d}",
                    "split": "fit" if i < cut else "evaluation",
                    "terms": {t: round(float(x[i, j]), 4) for j, t in enumerate(TERM_NAMES)},
                    "score": 0,
                    "weightsVersion": "v0-handset",
                    "label": int(y[i]),
                    "labelSources": {"hotfix": 0, "revert": 0, "szz": int(y[i])},
                }
            )
        )
    return "\n".join(lines) + "\n"


def test_fit_recovers_known_weights() -> None:
    x, y = synthetic(20_000, -2.0, TRUE, 1)
    f = fit_logistic(x, y, prior_precision=np.zeros(K + 1))
    assert f.intercept == pytest.approx(-2.0, abs=0.15)
    assert np.allclose(f.terms, TRUE, atol=0.15)


def test_term_weights_are_never_negative() -> None:
    x, y = synthetic(5_000, -1.0, [1.0, -2.0, 0.5, 0, 0, 0, 0], 2)
    f = fit_logistic(x, y)
    assert min(f.terms) >= 0.0
    assert f.terms[1] == 0.0
    assert f.terms[0] > 0.5


def test_shrinkage_pulls_a_small_repo_towards_the_prior() -> None:
    prior = np.array([-2.0, *TRUE])
    x, y = synthetic(60, -2.0, [3.0, 0, 0, 0, 0, 0, 0], 3)
    loose = fit_logistic(x, y, prior_mean=prior, prior_precision=np.full(K + 1, 1e-3))
    tight = fit_logistic(x, y, prior_mean=prior, prior_precision=np.full(K + 1, 50.0))
    dist = lambda f: np.abs(np.array([f.intercept, *f.terms]) - prior).sum()  # noqa: E731
    assert dist(tight) < dist(loose)
    fits = [Fit(0.0, (1.0,) * K, 0), Fit(2.0, (3.0,) * K, 0)]
    assert np.allclose(shrinkage_precision(fits, 0.25), 1 / 2.0)  # var of {0, 2} with ddof=1 is 2
    assert np.allclose(shrinkage_precision(fits[:1], 0.25), 4.0)  # one repo: the floor


def test_ece_is_zero_when_calibrated_and_large_when_not() -> None:
    p = np.repeat(np.linspace(0.05, 0.95, 10), 100)
    y = np.concatenate(
        [
            np.r_[np.ones(round(q * 100)), np.zeros(100 - round(q * 100))]
            for q in np.linspace(0.05, 0.95, 10)
        ]
    )
    assert ece(p, y) == pytest.approx(0.0, abs=1e-9)
    assert ece(np.full(1000, 0.9), np.zeros(1000)) == pytest.approx(0.9)
    bins = reliability(p, y)
    assert len(bins) == 10 and sum(b.n for b in bins) == 1000
    lo, hi = ece_interval(p, y)
    assert 0.0 <= lo <= hi
    assert ece_interval(p, y) == (lo, hi)  # seeded


def test_core_probability_matches_core_rounding_and_zero_signal() -> None:
    x = np.array([[0.0] * K, [1.0] * K])
    p = core_probability(V0_HANDSET, x)
    assert p[0] == 0.0  # no term carries signal → core scores 0
    assert p[1] == pytest.approx(round(100 / (1 + np.exp(-(-3 + sum(V0_HANDSET.terms))))) / 100)


def test_calibrate_end_to_end_is_deterministic_and_marks_calibrated() -> None:
    texts = [rows_text("a", 3000, -1.5, TRUE, 10), rows_text("b", 3000, -1.0, TRUE, 11)]
    rows, digest = read_rows(texts)
    doc = calibrate(rows, digest)
    again = calibrate(*read_rows(reversed(texts)))
    assert json.dumps(doc, sort_keys=True) == json.dumps(again, sort_keys=True)
    pooled = doc["weights"][0]
    assert pooled["scope"] == "pooled" and pooled["version"] == f"pooled-{version_tag(digest)}"
    assert pooled["n"] == {"fit": 4200, "evaluation": 1800}
    assert pooled["ece"] <= ECE_TARGET and pooled["calibrated"] is True
    assert [w["repo"] for w in doc["weights"][1:]] == ["a", "b"]
    assert doc["baseline"]["version"] == "v0-handset"
    report = render_report(doc)
    assert "| v0-handset (today)" in report and "## Reliability" in report


def test_too_few_held_out_rows_is_never_calibrated() -> None:
    rows, digest = read_rows([rows_text("a", 60, -1.0, TRUE, 12, fit_share=0.5)])
    doc = calibrate(rows, digest)
    assert doc["weights"][0]["n"]["evaluation"] < 50
    assert doc["weights"][0]["calibrated"] is False
    assert len(doc["weights"]) == 1  # under 50 positive fit rows: no per-repo weights


def test_rows_are_validated() -> None:
    good = json.loads(rows_text("a", 1, 0, TRUE, 13).strip())
    with pytest.raises(ValueError, match="version"):
        read_rows([canonical_line({**good, "v": 2})])
    with pytest.raises(ValueError, match="lacks terms"):
        read_rows([canonical_line({**good, "terms": {"size": 0.1}})])
    with pytest.raises(ValueError, match="outside"):
        read_rows([canonical_line({**good, "terms": {**good["terms"], "size": 1.5}})])
    with pytest.raises(ValueError, match="duplicate"):
        read_rows([canonical_line(good) + "\n" + canonical_line(good)])


def test_outcome_exports_convert_closed_merged_windows_only() -> None:
    def line(sha: str, merged: str, closed: str | None, head: bool, outcomes: list[str]) -> str:
        return json.dumps(
            {
                "v": 1,
                "repo": "acme/web",
                "prediction": {
                    "headSha": sha,
                    "score": 40,
                    "weightsVersion": "v0-handset",
                    "terms": [
                        {"name": t, "normalized": 0.5, "rawValue": 1, "contribution": 1}
                        for t in TERM_NAMES
                    ],
                },
                "window": {"mergedAt": merged, "closedAt": closed, "headMatches": head},
                "outcomes": [{"type": t} for t in outcomes],
            }
        )

    rows = rows_from_outcomes(
        [
            line("c", "2026-01-03", "2026-01-20", True, ["ci_fail"]),
            line("a", "2026-01-01", "2026-01-18", True, ["szz", "ci_fail"]),
            line("b", "2026-01-02", None, True, ["revert"]),  # open: skipped
            line("d", "2026-01-04", "2026-01-21", False, []),  # superseded head: skipped
        ],
        fit_share=0.5,
    )
    assert [(r["sha"], r["split"], r["label"]) for r in rows] == [
        ("a", "fit", 1),
        ("c", "evaluation", 0),
    ]
    assert rows[0]["labelSources"] == {"hotfix": 0, "revert": 0, "szz": 1}


def test_cli_fit_reliability_and_convert(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    data = tmp_path / "rows.jsonl"
    data.write_text(rows_text("a", 1500, -1.0, TRUE, 14), encoding="utf-8")
    out, report = tmp_path / "w.json", tmp_path / "r.md"
    assert main(["fit", "--in", str(data), "--out", str(out), "--report", str(report)]) == 0
    first = out.read_bytes()
    assert main(["fit", "--in", str(data), "--out", str(out)]) == 0
    assert out.read_bytes() == first  # byte-identical
    assert "held-out ECE" in capsys.readouterr().out
    assert main(["reliability", "--weights", str(out)]) == 0
    assert "# B10 calibration run" in capsys.readouterr().out
    assert main(["fit", "--in", str(tmp_path / "missing.jsonl"), "--out", str(out)]) == 1
    exports = tmp_path / "o.jsonl"
    exports.write_text("", encoding="utf-8")
    assert (
        main(["convert-outcomes", "--in", str(exports), "--out", str(tmp_path / "rows2.jsonl")])
        == 0
    )


def test_v0_copy_matches_core() -> None:
    src = (Path(__file__).parents[2] / "core/risk/src/weights.ts").read_text(encoding="utf-8")
    block = src[src.index("export const V0_HANDSET") :]
    block = block[: block.index("};")]
    intercept = float(re.search(r"intercept:\s*(-?[\d.]+)", block).group(1))
    terms = {
        m[1]: float(m[2]) for m in re.finditer(r"(\w+):\s*(-?[\d.]+),", block.split("terms:")[1])
    }
    assert intercept == V0_HANDSET.intercept
    assert tuple(terms[t] for t in TERM_NAMES) == V0_HANDSET.terms


def test_version_tag_covers_the_fit_parameters(monkeypatch):
    import ahal_calibration.calibrate as cal

    digest = "a" * 64
    before = version_tag(digest)
    assert before == version_tag(digest) and len(before) == 8
    monkeypatch.setattr(cal, "FLOOR_VARIANCE", 0.5)
    assert version_tag(digest) != before
