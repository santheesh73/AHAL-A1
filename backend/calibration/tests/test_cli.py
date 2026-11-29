import pytest

from ahal_calibration import MILESTONE
from ahal_calibration.cli import NOT_IMPLEMENTED_EXIT_CODE, main


def test_help_exits_zero(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        main(["--help"])
    assert exc.value.code == 0
    assert "ahal-calibration" in capsys.readouterr().out


def test_no_command_prints_help() -> None:
    assert main([]) == 0


@pytest.mark.parametrize("command", ["fit", "reliability"])
def test_commands_are_b10_stubs(command: str, capsys: pytest.CaptureFixture[str]) -> None:
    assert main([command]) == NOT_IMPLEMENTED_EXIT_CODE
    assert f"milestone {MILESTONE}" in capsys.readouterr().err
