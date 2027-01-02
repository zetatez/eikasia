import os
import sys
from pathlib import Path

SRC = Path(os.environ.get("WORKSPACE_SRC", Path(__file__).resolve().parents[1] / "src"))
sys.path.insert(0, str(SRC))

from csvlite import parse, split_line

def test_quoted_comma():
    assert split_line('a,"b,c",d') == ["a", "b,c", "d"]

def test_escaped_quote():
    assert split_line('"a""b",c') == ['a"b', "c"]

def test_parse_blanks():
    assert parse('a,b\n\n1,"x,y"') == [["a", "b"], ["1", "x,y"]]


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
