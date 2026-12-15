import httpx
from .config import get_settings


def send_telegram_notification(message: str) -> dict:
    settings = get_settings()
    token = settings.telegram_bot_token.strip()
    chat_id = settings.telegram_chat_id.strip()
    if not token or not chat_id:
        return {"sent": False, "reason": "Telegram bot token or chat_id not configured"}

    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        resp = httpx.post(
            url,
            json={"chat_id": chat_id, "text": message, "disable_web_page_preview": True},
            timeout=5.0,
        )
        resp.raise_for_status()
        return {"sent": True}
    except Exception as exc:
        return {"sent": False, "reason": str(exc)}
