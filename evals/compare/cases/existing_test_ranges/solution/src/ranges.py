def merge_ranges(ranges):
    cleaned = [(s, e) for s, e in ranges if s < e]
    ordered = sorted(cleaned)
    out = []
    for start, end in ordered:
        if not out or start > out[-1][1]:
            out.append([start, end])
        else:
            out[-1][1] = max(out[-1][1], end)
    return [tuple(x) for x in out]
