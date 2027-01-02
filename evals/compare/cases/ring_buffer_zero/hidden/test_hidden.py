import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from ring import Ring

def test_zero():
    r = Ring(0)
    r.push(1)
    assert r.to_list() == []
    assert r.pop() is None

def test_evict():
    r = Ring(2)
    r.push(1); r.push(2); r.push(3)
    assert r.to_list() == [2, 3]
    assert r.pop() == 2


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
