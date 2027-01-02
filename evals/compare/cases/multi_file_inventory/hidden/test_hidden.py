import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from inventory.parser import parse_line
from inventory.report import summarize, total

def test_edges():
    assert parse_line("  ") is None
    assert parse_line("a, x") is None
    assert parse_line("a, 0") is None

def test_report():
    assert total([]) == 0
    assert summarize([" bolts , 4 ", "", "nuts,3", "bad"]) == {"count": 2, "total": 7}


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
