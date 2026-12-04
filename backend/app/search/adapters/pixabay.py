"""Pixabay Music Adapter — 配置 PIXABAY_API_KEY 后提供真实搜索与真实试听。"""
from __future__ import annotations

import os
from typing import Any

from ... import net
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://pixabay.com/api/"


class PixabayAdapter(BaseAdapter):
    platform_id = "pixabay"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        key = os.environ.get("PIXABAY_API_KEY", "").strip()
        if not key:
            raise AdapterError("Pixabay 未配置 PIXABAY_API_KEY，无法返回真实数据")
        per_page = max(1, min(int((filters or {}).get("limit", 20)), 100))
        params = {"key": key, "q": keyword, "type": "audio", "per_page": per_page, "page": 1}
        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout,
                                 headers=self.ctx.request_headers())
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Pixabay 请求失败（已尝试代理与直连）: {exc}") from exc
        hits = data.get("hits") or []
        tracks: list[dict[str, Any]] = []
        for h in hits:
            preview = h.get("previewURL") or h.get("preview")
            cover = h.get("thumbnail") or h.get("webformatURL") or h.get("image")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=str(h.get("id")),
                    title=h.get("title") or (h.get("tags") or "Pixabay Audio").split(",")[0],
                    artist=h.get("user") or "Pixabay",
                    cover=cover,
                    duration=float(h.get("duration")) if h.get("duration") else None,
                    preview_url=preview,
                    source_url=h.get("pageURL") or h.get("url") or "https://pixabay.com/music/",
                    risk=self.config.get("risk", "low"),
                    extra={"tags": h.get("tags", "")},
                )
            )
        return tracks
