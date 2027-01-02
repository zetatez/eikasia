def parse_line(line):
    if "," not in line:
        return None
    name, count = line.split(",", 1)
    return name, int(count)
