def parse_line(line):
    if not line or "," not in line:
        return None
    name, count = line.split(",", 1)
    name = name.strip()
    count = count.strip()
    if not name:
        return None
    try:
        number = int(count)
    except ValueError:
        return None
    if number <= 0:
        return None
    return name, number
