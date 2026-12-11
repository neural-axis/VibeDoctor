from fastapi import Depends, FastAPI

app = FastAPI()


def greeting():
    return "hello"


@app.get("/")
def example(first: str = Depends(greeting), second: str = Depends(greeting)):
    return first, second

errors = (TypeError,)

try:
    raise ValueError
except (ValueError, ValueError, errors[0]):
    pass


def receive(**options):
    return options


defaults = {"x": 1}
merge = receive(**{**(options := defaults)})
