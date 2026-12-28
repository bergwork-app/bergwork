#!/usr/bin/env python3
"""Independent Fernwork FWENC1 interoperability check using cryptography."""
import base64
import json
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC


ROOT = Path(__file__).resolve().parents[2]
vector = json.loads((ROOT / "test/fixtures/crypto/fwenc1-vector.json").read_text())
prefix, header_part, ciphertext_part = vector["value"].split(".")


def b64url(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


assert prefix == "FWENC1"
header = json.loads(b64url(header_part))
key = PBKDF2HMAC(
    algorithm=hashes.SHA256(),
    length=32,
    salt=b64url(header["salt"]),
    iterations=header["iter"],
).derive(vector["password"].encode())
plaintext = AESGCM(key).decrypt(
    b64url(header["iv"]),
    b64url(ciphertext_part),
    f"{prefix}.{header_part}".encode(),
).decode()
assert plaintext == vector["plaintext"]
print("FWENC1 Python interoperability: OK")
