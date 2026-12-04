"""Jamendo Adapter — 配置 JAMENDO_CLIENT_ID 后提供真实搜索与试听。

Jamendo 公开 API v3.0 需要免费注册的 client_id；返回 CC 授权曲目、
官方 mp32 试听地址与封面。未配置时平台状态为 needs_config，不会伪造结果。
"""
from __future__ import annotations

import os
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://api.jamendo.com/v3.0/tracks/"


class JamendoAdapter(BaseAdapter):
    platform_id = "jamendo"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        client_id = os.environ.get("JAMENDO_CLIENT_ID", "").strip()
        if not client_id:
            raise AdapterError("Jamendo 未配置 JAMENDO_CLIENT_ID，无法返回真实数据")
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 40))
        page = max(1, int(f.get("page", 1)))
        params = {
            "client_id": client_id,
            "format": "json",
            "limit": limit,
            "offset": (page - 1) * limit,
            "search": keyword,
            "audioformat": "mp32",
            "include": "licenses",
            "order": "relevance",
        }
        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout,
                                 headers=self.ctx.request_headers())
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Jamendo 搜索失败（已尝试系统代理与直连）: {exc}") from exc

        if not isinstance(data, dict):
            raise AdapterError("Jamendo 返回格式异常")
        headers = data.get("headers") or {}
        if resp.status_code != 200 or headers.get("status") == "failed":
            message = headers.get("error_message") or f"HTTP {resp.status_code}"
            raise AdapterError(f"Jamendo 搜索失败: {message}")

        tracks: list[dict[str, Any]] = []
        for item in data.get("results") or []:
            preview = item.get("audio") or item.get("audiodownload")
            if not preview:
                continue
            duration = float(item.get("duration")) if item.get("duration") else None
            if duration is not None and not (5 <= duration <= 900):
                continue
            musicinfo = item.get("musicinfo") or {}
            tags = musicinfo.get("tags") or []
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=str(item.get("id")),
                    title=item.get("name") or "Untitled",
                    artist=item.get("artist_name") or "Jamendo",
                    cover=item.get("image"),
                    duration=duration,
                    preview_url=preview,
                    source_url=item.get("shareurl") or f"https://www.jamendo.com/track/{item.get('id')}",
                    risk=self.config.get("risk", "low"),
                    extra={
                        "license": item.get("license_ccurl") or item.get("license_cc"),
                        "tags": tags,
                        "genre": musicinfo.get("genre"),
                        "previewNote": "Jamendo 官方 mp32 试听；商用请按 CC 许可证使用",
                    },
                )
            )
        return tracks
