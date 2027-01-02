def main(args):
    if not args:
        print("usage")
        return 0
    if args[0] == "run":
        if "--fail" in args[1:]:
            return 2
        print("ok")
        return 0
    return 1
