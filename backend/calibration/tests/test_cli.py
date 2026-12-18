import pytest

from ahal_calibration.cli import main


def test_help_exits_zero(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        main(["--help"])
    assert exc.value.code == 0
    assert "ahal-calibration" in capsys.readouterr().out


def test_no_command_prints_help() -> None:
    assert main([]) == 0


@pytest.mark.parametrize("command", ["fit", "reliability", "convert-outcomes"])
def test_commands_require_their_arguments(command: str) -> None:
    with pytest.raises(SystemExit) as exc:
        main([command])
    assert exc.value.code == 2
