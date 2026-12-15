import secrets
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict

_EPHEMERAL_JWT_SECRET = secrets.token_urlsafe(32)
_EPHEMERAL_VAULT_KEY = secrets.token_urlsafe(32)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "OSPF Link Cost Control API"
    dry_run: bool = True
    default_save_config: bool = True
    database_url: str = "sqlite:///./ospf_control.db"
    jwt_secret: str = _EPHEMERAL_JWT_SECRET
    jwt_ttl_seconds: int = 28800
    vault_master_key: str = _EPHEMERAL_VAULT_KEY
    login_rate_limit_max: int = 5
    login_rate_limit_window_seconds: int = 300
    telemetry_provider: str = "mock"
    telemetry_poll_interval_seconds: int = 120
    max_sync_workers: int = 8
    enable_commit_confirmed: bool = True
    zabbix_url: str = ""
    zabbix_api_token: str = ""
    librenms_url: str = ""
    librenms_api_token: str = ""
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    cors_origins: str = "http://localhost:3000,http://localhost:5173,http://localhost:8080"


@lru_cache
def get_settings() -> Settings:
    return Settings()
