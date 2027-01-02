from .parser import parse_line

def total(items):
    return sum(item[1] for item in items[1:])

def summarize(lines):
    items = [parse_line(line) for line in lines]
    items = [item for item in items if item is not None]
    return {"count": len(items), "total": total(items)}
