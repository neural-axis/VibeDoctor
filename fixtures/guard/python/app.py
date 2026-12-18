# Guard rule fixture. Lines ending in "vd-expect: <rule-id>" must be reported;
# every other line must stay quiet. Values below are fake.
import hashlib
import logging
import os
import pickle
import random
import secrets
import subprocess

import jwt
import requests
import yaml
from flask import Flask
from yaml import CSafeLoader as FastLoader

logger = logging.getLogger(__name__)
app = Flask(__name__)


def load_config(stream, path):
    yaml.load(stream)  # vd-expect: py.yaml-unsafe-load
    yaml.load(stream, Loader=yaml.Loader)  # vd-expect: py.yaml-unsafe-load
    yaml.unsafe_load(stream)  # vd-expect: py.yaml-unsafe-load
    yaml.load(stream, Loader=yaml.SafeLoader)
    yaml.load(stream, Loader=FastLoader)
    yaml.safe_load(stream)
    # yaml.load(stream) in a comment is fine
    note = "never call yaml.load(stream) on uploads"
    return note


def fetch(url):
    requests.get(url, verify=False, timeout=5)  # vd-expect: py.tls-verification-disabled
    requests.get(url, verify=True, timeout=5)
    requests.get(url, verify="/etc/ssl/corp-ca.pem", timeout=5)


def run(user_input, filename):
    subprocess.run(f"convert {filename} out.png", shell=True)  # vd-expect: py.command-injection
    os.system("rm -rf /tmp/" + user_input)  # vd-expect: py.command-injection
    subprocess.run(["convert", filename, "out.png"])
    subprocess.run("ls -la", shell=True)
    subprocess.run(f"echo {filename}", shell=False)
    os.system("clear")


def evaluate(expr, model):
    eval(expr)  # vd-expect: py.dynamic-eval
    eval("1 + 1")
    model.eval()
    exec(compile(expr, "<expr>", "exec"))  # vd-expect: py.dynamic-eval


class Scorer:
    def eval(self, value):
        return value


def restore(blob):
    return pickle.loads(blob)  # vd-expect: py.unsafe-deserialization


def find_user(cursor, user_id, name):
    cursor.execute(f"SELECT * FROM users WHERE id = {user_id}")  # vd-expect: py.sql-injection
    cursor.execute("SELECT * FROM users WHERE name = '%s'" % name)  # vd-expect: py.sql-injection
    cursor.execute("SELECT * FROM users WHERE id = %s", (user_id,))
    query = f"DELETE FROM sessions WHERE user = {user_id}"
    cursor.execute(query)  # vd-expect: py.sql-injection
    safe = "SELECT id FROM users WHERE id = %s"
    cursor.execute(safe, (user_id,))
    cursor.execute(f"VACUUM")


def hash_password(password, file_bytes):
    digest = hashlib.md5(password.encode()).hexdigest()  # vd-expect: py.weak-password-hash
    checksum = hashlib.sha256(file_bytes).hexdigest()
    return digest, checksum


def tokens(payload, token):
    jwt.decode(token, options={"verify_signature": False})  # vd-expect: py.jwt-verification-disabled
    jwt.encode(payload, "super-secret-value", algorithm="HS256")  # vd-expect: py.hardcoded-jwt-secret
    jwt.encode(payload, os.environ["JWT_SECRET"], algorithm="HS256")
    return jwt.decode(token, os.environ["JWT_SECRET"], algorithms=["HS256"])


app.config["SECRET_KEY"] = "dev-key-123"  # vd-expect: py.hardcoded-secret-key
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", "")
SECRET_KEY = "django-insecure-abc"  # vd-expect: py.hardcoded-secret-key
SECRET_KEY_HELP = "set SECRET_KEY in the environment"


def make_codes(length):
    otp = random.randint(100000, 999999)  # vd-expect: py.insecure-random-secret
    reset_token = "".join(random.choices("abcdef0123456789", k=32))  # vd-expect: py.insecure-random-secret
    sample_size = random.randint(1, length)
    good_otp = secrets.randbelow(900000) + 100000
    return otp, reset_token, sample_size, good_otp


def audit(user, password, access_token, response, max_tokens):
    logger.info("login for %s with %s", user.email, password)  # vd-expect: py.secret-logged
    print(f"token={access_token}")  # vd-expect: py.secret-logged
    logger.info("Invalid password for user %s", user.id)
    print(response.usage.total_tokens, max_tokens)
    logger.debug("password_length=%d", len(password) if False else 0)


if __name__ == "__main__":
    app.run(debug=True)  # vd-expect: py.flask-debug-enabled
    app.run(debug=os.environ.get("FLASK_DEBUG") == "1")
