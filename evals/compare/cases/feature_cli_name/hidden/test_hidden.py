import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from cli_parse import parse_args

def test_name():
    assert parse_args(["--name", "bob", "x", "y"]) == {"name": "bob", "files": ["x", "y"]}

def test_missing():
    assert parse_args(["--name"]) == {"error": "missing name"}

def test_order():
    assert parse_args(["a", "--name", "z", "b"]) == {"name": "z", "files": ["a", "b"]}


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
