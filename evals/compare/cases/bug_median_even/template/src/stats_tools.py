def median(values):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[len(ordered) // 2]
