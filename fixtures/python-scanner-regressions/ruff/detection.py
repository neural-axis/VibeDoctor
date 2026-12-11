import math

if __name__ == "__main__":
    if math.pi:
        for math in (1, 2):
            print(math)


def handle_failure(flag):
    try:
        raise ValueError
    finally:
        if not flag:
            print("continuing")
        else:
            return 1
