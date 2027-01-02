def parse_args(args):
    name = "anon"
    files = []
    i = 0
    while i < len(args):
        if args[i] == "--name":
            if i + 1 >= len(args):
                return {"error": "missing name"}
            name = args[i + 1]
            i += 2
        else:
            files.append(args[i])
            i += 1
    return {"name": name, "files": files}
