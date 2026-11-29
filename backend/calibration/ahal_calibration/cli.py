"""Command-line entry point. Every command is a stub until milestone B10."""

from __future__ import annotations

import argparse
import sys

from ahal_calibration import MILESTONE, __version__

NOT_IMPLEMENTED_EXIT_CODE = 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="ahal-calibration",
        description="Fit AHAL risk weights: pooled prior, per-repo shrinkage, reliability curves.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command")
    fit = sub.add_parser("fit", help=f"fit weights from outcomes (milestone {MILESTONE})")
    fit.add_argument("--scope", choices=["pooled", "repo"], default="pooled")
    sub.add_parser("reliability", help=f"reliability curves and ECE (milestone {MILESTONE})")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command is None:
        parser.print_help()
        return 0
    print(f"Not implemented yet (milestone {MILESTONE})", file=sys.stderr)
    return NOT_IMPLEMENTED_EXIT_CODE
