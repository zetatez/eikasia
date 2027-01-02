import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from cli_app import main

def test_exit_codes():
    assert main([]) == 0
    assert main(["run", "--fail"]) == 2
    assert main(["unknown"]) == 1
    assert main(["run"]) == 0


if __name__ == "__main__":
    import sys as _sys
    _failed = 0
    for _name, _fn in sorted(globals().items()):
        if _name.startswith("test_") and callable(_fn):
            try:
                _fn()
            except Exception as _exc:
                _failed += 1
                print(f"{_name}: {type(_exc).__name__}: {_exc}")
    _sys.exit(1 if _failed else 0)
