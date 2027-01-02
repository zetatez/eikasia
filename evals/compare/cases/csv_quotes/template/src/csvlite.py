def split_line(line):
    return line.split(",")

def parse(text):
    return [split_line(line) for line in text.splitlines() if line]
