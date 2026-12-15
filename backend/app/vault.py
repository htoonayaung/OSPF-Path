import base64
import hashlib
import os
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import get_settings


def _get_vault_key() -> bytes:
    raw = get_settings().vault_master_key.strip()
    return hashlib.sha256(raw.encode("utf-8")).digest()


def is_persistent_vault_configured() -> bool:
    raw = os.environ.get("VAULT_MASTER_KEY", "").strip()
    return len(raw) >= 16


def encrypt_vault_secret(plaintext: str) -> str:
    key = _get_vault_key()
    iv = os.urandom(12)
    aesgcm = AESGCM(key)
    ciphertext = aesgcm.encrypt(iv, plaintext.encode("utf-8"), None)
    # cryptography AESGCM appends 16-byte tag to ciphertext
    enc_body, tag = ciphertext[:-16], ciphertext[-16:]
    return ":".join(
        [
            "v1",
            base64.b64encode(iv).decode("ascii"),
            base64.b64encode(tag).decode("ascii"),
            base64.b64encode(enc_body).decode("ascii"),
        ]
    )


def decrypt_vault_secret(stored: str) -> str:
    parts = stored.split(":")
    if len(parts) != 4 or parts[0] != "v1":
        raise ValueError("Unsupported encrypted vault format")
    _, iv_b64, tag_b64, body_b64 = parts
    iv = base64.b64decode(iv_b64)
    tag = base64.b64decode(tag_b64)
    body = base64.b64decode(body_b64)
    aesgcm = AESGCM(_get_vault_key())
    plaintext = aesgcm.decrypt(iv, body + tag, None)
    return plaintext.decode("utf-8")
