"""Command-line entry point (B10): fit weights, print reliability, convert live outcome exports."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from ahal_calibration import __version__
from ahal_calibration.calibrate import calibrate, render_report
from ahal_calibration.data import canonical_line, read_rows, rows_from_outcomes

FAILURE_EXIT_CODE = 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="ahal-calibration",
        description="Fit AHAL risk weights: pooled prior, per-repo shrinkage, reliability curves.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command")
    fit = sub.add_parser(
        "fit", help="fit weights on the fit split, judge them on the evaluation split"
    )
    fit.add_argument(
        "--in", dest="inputs", action="append", required=True, help="rows JSONL (repeatable)"
    )
    fit.add_argument(
        "--out", required=True, help="weights JSON (input of `ahal calibration publish`)"
    )
    fit.add_argument("--report", help="also write a Markdown report")
    rel = sub.add_parser("reliability", help="print the held-out reliability of a weights file")
    rel.add_argument("--weights", required=True)
    conv = sub.add_parser(
        "convert-outcomes", help="`ahal outcomes export` JSONL → calibration rows"
    )
    conv.add_argument("--in", dest="input", required=True)
    conv.add_argument("--out", required=True)
    conv.add_argument("--fit-share", type=float, default=0.7)
    return parser


def _json(doc: object) -> str:
    return json.dumps(doc, sort_keys=True, indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        parser.print_help()
        return 0
    try:
        if args.command == "fit":
            rows, digest = read_rows(Path(p).read_text(encoding="utf-8") for p in args.inputs)
            doc = calibrate(rows, digest)
            Path(args.out).write_text(_json(doc), encoding="utf-8")
            if args.report:
                Path(args.report).write_text(render_report(doc), encoding="utf-8")
            for w in doc["weights"]:
                print(
                    f"{w['version']}: held-out ECE {w['ece']} on {w['n']['evaluation']} rows, "
                    f"calibrated {str(w['calibrated']).lower()}"
                )
            return 0
        if args.command == "reliability":
            doc = json.loads(Path(args.weights).read_text(encoding="utf-8"))
            sys.stdout.write(render_report(doc))
            return 0
        if args.command == "convert-outcomes":
            lines = Path(args.input).read_text(encoding="utf-8").splitlines()
            rows = rows_from_outcomes(lines, args.fit_share)
            Path(args.out).write_text(
                "".join(canonical_line(r) + "\n" for r in rows), encoding="utf-8"
            )
            print(f"{len(rows)} rows ({sum(r['label'] for r in rows)} positive) → {args.out}")
            return 0
    except (OSError, ValueError, KeyError) as e:
        print(f"error: {e}", file=sys.stderr)
        return FAILURE_EXIT_CODE
    parser.error(f"unknown command {args.command}")
    return FAILURE_EXIT_CODE
