import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from ranges import merge_ranges


def test_touch_and_empty():
    assert merge_ranges([(1, 3), (3, 5)]) == [(1, 5)]
    assert merge_ranges([(2, 2), (5, 1), (0, 1)]) == [(0, 1)]


def test_unsorted():
    assert merge_ranges([(5, 8), (1, 4), (2, 3)]) == [(1, 4), (5, 8)]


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
