import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from .config import get_settings
from .database import get_db
from .models import User

bearer_scheme = HTTPBearer(auto_error=False)

ROLE_WEIGHT = {"viewer": 1, "operator": 2, "admin": 3}


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=64)
    return f"{salt}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    parts = stored_hash.split(":")
    if len(parts) != 2:
        return False
    salt, expected_hex = parts
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("utf-8"), n=16384, r=8, p=1, dklen=64)
    return hmac.compare_digest(derived, bytes.fromhex(expected_hex))


def create_access_token(user: User) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "exp": now + timedelta(seconds=settings.jwt_ttl_seconds),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


def require_role(min_role: str):
    def _dependency(
        creds: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
        db: Session = Depends(get_db),
    ) -> User:
        if not creds or creds.scheme.lower() != "bearer":
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")

        settings = get_settings()
        try:
            payload = jwt.decode(creds.credentials, settings.jwt_secret, algorithms=["HS256"])
            user_id = int(payload["sub"])
        except Exception:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")

        user = db.get(User, user_id)
        if not user or not user.is_active:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Inactive or missing user")

        if ROLE_WEIGHT.get(user.role, 0) < ROLE_WEIGHT.get(min_role, 99):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Requires role '{min_role}' or higher")
        return user

    return _dependency


import threading
import time

_RATE_LOCK = threading.Lock()
_LOGIN_FAILURES: dict[str, list[float]] = {}


def check_login_rate_limit(key: str) -> tuple[bool, int]:
    settings = get_settings()
    max_attempts = max(1, settings.login_rate_limit_max)
    window = max(10, settings.login_rate_limit_window_seconds)
    now = time.monotonic()

    with _RATE_LOCK:
        timestamps = [ts for ts in _LOGIN_FAILURES.get(key, []) if now - ts < window]
        if not timestamps:
            _LOGIN_FAILURES.pop(key, None)
            return True, 0
        _LOGIN_FAILURES[key] = timestamps
        if len(timestamps) >= max_attempts:
            retry_after = max(1, int(timestamps[0] + window - now) + 1)
            return False, retry_after
        return True, 0


def record_failed_login(key: str) -> None:
    settings = get_settings()
    window = max(10, settings.login_rate_limit_window_seconds)
    now = time.monotonic()
    with _RATE_LOCK:
        timestamps = [ts for ts in _LOGIN_FAILURES.get(key, []) if now - ts < window]
        timestamps.append(now)
        _LOGIN_FAILURES[key] = timestamps


def clear_login_attempts(key: str) -> None:
    with _RATE_LOCK:
        _LOGIN_FAILURES.pop(key, None)

