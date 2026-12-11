type Item = int

try:
    print("ordinary")
except ValueError, TypeError:
    pass

try:
    print("group")
except* ValueError, TypeError:
    pass
