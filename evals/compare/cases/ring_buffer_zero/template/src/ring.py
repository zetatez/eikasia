class Ring:
    def __init__(self, capacity):
        self.capacity = capacity
        self.items = []

    def push(self, value):
        if self.capacity == 0:
            raise ValueError("zero capacity")
        self.items.append(value)
        if len(self.items) > self.capacity:
            self.items.pop(0)

    def pop(self):
        if not self.items:
            return None
        return self.items.pop(0)

    def to_list(self):
        return list(self.items)
