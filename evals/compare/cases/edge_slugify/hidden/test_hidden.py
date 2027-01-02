import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from slug import slugify

def test_runs():
    assert slugify("  A---B!!C  ") == "a-b-c"

def test_unicode():
    assert slugify("Café 编号 2") == "café-编号-2"

def test_empty():
    assert slugify("---") == ""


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
