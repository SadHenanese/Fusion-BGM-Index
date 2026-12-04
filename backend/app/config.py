"""全局配置：路径、平台清单加载、运行时设置。"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

# backend/app/config.py -> parents[2] 为项目根目录
ROOT = Path(os.environ.get("BGM_ROOT", Path(__file__).resolve().parents[2]))
BACKEND_DIR = ROOT / "backend"
DATA_DIR = Path(os.environ.get("BGM_DATA_DIR", BACKEND_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = DATA_DIR / "bgm_finder.db"
PLATFORMS_PATH = Path(os.environ.get("BGM_PLATFORMS", ROOT / "platforms.json"))

HOST = os.environ.get("BGM_HOST", "127.0.0.1")
PORT = int(os.environ.get("BGM_PORT", "8765"))

DEFAULT_TIMEOUT = float(os.environ.get("BGM_TIMEOUT", "12"))
CACHE_TTL = int(os.environ.get("BGM_CACHE_TTL", "600"))
MAX_RESULTS_PER_PLATFORM = int(os.environ.get("BGM_MAX_RESULTS", "40"))

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)


def load_platforms() -> list[dict[str, Any]]:
    """每次调用都重新读取，使配置修改无需重启即可生效。"""
    try:
        with open(PLATFORMS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data.get("platforms", [])
    except Exception:
        return []


# needs_config 平台所需凭证的环境变量
CREDENTIAL_ENV = {
    "pixabay": ("PIXABAY_API_KEY",),
    "spotify": ("SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"),
    "soundcloud": ("SOUNDCLOUD_CLIENT_ID",),
    "jamendo": ("JAMENDO_CLIENT_ID",),
}


def credentials_ready(platform_id: str) -> bool:
    """平台所需凭证是否全部配置。"""
    envs = CREDENTIAL_ENV.get(platform_id, ())
    return bool(envs) and all(os.environ.get(k, "").strip() for k in envs)
