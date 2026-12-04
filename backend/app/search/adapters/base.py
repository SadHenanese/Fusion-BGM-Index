"""统一 Adapter 插件架构。

所有平台适配器继承 BaseAdapter，实现统一接口：
    search(keyword, filters) -> list[track]

不支持的能力必须保持默认实现，返回明确的 unsupported，绝不伪造数据。
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from typing import Any

from ...config import USER_AGENT


class UnsupportedError(Exception):
    """该平台不支持此能力。"""


class AdapterError(Exception):
    """平台请求失败。"""


def utc_id(platform: str, raw: str) -> str:
    """生成稳定的全局唯一结果 ID。"""
    digest = hashlib.sha1(f"{platform}:{raw}".encode("utf-8")).hexdigest()[:16]
    return f"{platform}:{digest}"


def _clean_key(key: str | None) -> str | None:
    """部分平台把缺失调性写成字符串 "None"/"N/A"，统一转成真正的 null。"""
    if key is None:
        return None
    text = str(key).strip()
    if text.lower() in {"none", "null", "n/a", "na", "-", "--", ""}:
        return None
    return text


def normalize_track(
    *,
    platform: str,
    raw_id: str,
    title: str,
    artist: str = "",
    cover: str | None = None,
    duration: float | None = None,
    bpm: float | None = None,
    key: str | None = None,
    preview_url: str | None = None,
    source_url: str,
    risk: str = "high",
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "id": utc_id(platform, str(raw_id)),
        "platform": platform,
        "title": (title or "").strip(),
        "artist": (artist or "").strip(),
        "cover": cover or None,
        "duration": duration,
        "bpm": bpm,
        "key": _clean_key(key),
        "previewUrl": preview_url or None,
        "previewSupported": bool(preview_url),
        "sourceUrl": source_url,
        "risk": risk,
        "extra": extra or {},
    }


async def verify_audio_url(
    url: str,
    *,
    timeout: float = 1.5,
    referer: str | None = None,
) -> bool:
    """校验试听地址是否真的能返回音频。

    部分平台的公开地址会因版权/地区限制返回 404 或 HTML 页面。
    只把真实返回 2xx 音频的地址标记为可试听，避免“点播放却报错”。
    """
    from ... import net

    headers: dict[str, str] = {"Range": "bytes=0-0"}
    if referer:
        headers["Referer"] = referer
    try:
        resp = await net.get(url, timeout=timeout, headers=headers)
        ctype = (resp.headers.get("content-type") or "").lower()
        bad_type = "text/" in ctype or "xml" in ctype or "html" in ctype
        return resp.status_code in (200, 206) and not bad_type and bool(resp.content)
    except Exception:
        return False


@dataclass
class AdapterContext:
    platform: dict[str, Any]
    timeout: float = 12.0
    headers: dict[str, str] = field(default_factory=dict)

    def request_headers(self) -> dict[str, str]:
        base = {
            "User-Agent": USER_AGENT,
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        }
        base.update(self.headers)
        return base


class BaseAdapter:
    platform_id: str = "base"

    def __init__(self, ctx: AdapterContext):
        self.ctx = ctx
        self.config = ctx.platform

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        raise UnsupportedError(f"{self.platform_id}: search unsupported")
