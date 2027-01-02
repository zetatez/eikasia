def slugify(text):
    out = []
    pending = False
    for ch in text.lower():
        if ch.isalnum():
            out.append(ch)
            pending = False
        elif out:
            pending = True
    result = "".join(out)
    # preserve separators between kept runs, then strip edges
    parts = []
    run = []
    for ch in text.lower():
        if ch.isalnum():
            run.append(ch)
        elif run:
            parts.append("".join(run))
            run = []
    if run:
        parts.append("".join(run))
    return "-".join(parts)
