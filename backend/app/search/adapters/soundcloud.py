"""SoundCloud Adapter — 配置 client_id 后真实搜索；流播放需鉴权，明确不伪造地址。"""
from __future__ import annotations

import os
from typing import Any

from ... import net
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://api-v2.soundcloud.com/search/tracks"


class SoundCloudAdapter(BaseAdapter):
    platform_id = "soundcloud"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        client_id = os.environ.get("SOUNDCLOUD_CLIENT_ID", "").strip()
        if not client_id:
            raise AdapterError("SoundCloud 未配置 SOUNDCLOUD_CLIENT_ID")
        limit = max(1, min(int((filters or {}).get("limit", 20)), 50))
        params = {"q": keyword, "client_id": client_id, "limit": limit, "offset": 0}
        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout,
                                 headers=self.ctx.request_headers())
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"SoundCloud 请求失败（已尝试代理与直连）: {exc}") from exc

        collection = data.get("collection") or []
        tracks: list[dict[str, Any]] = []
        for item in collection:
            artwork = item.get("artwork_url")
            if artwork:
                artwork = artwork.replace("-large.", "-t67x67.")
            user = item.get("user") or {}
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=str(item.get("id") or item.get("permalink_url")),
                    title=item.get("title", ""),
                    artist=user.get("username", ""),
                    cover=artwork,
                    duration=(item.get("duration", 0) / 1000) if item.get("duration") else None,
                    preview_url=None,  # 流地址需鉴权，不伪造
                    source_url=item.get("permalink_url") or "https://soundcloud.com",
                    risk=self.config.get("risk", "high"),
                    extra={"genre": item.get("genre", "")},
                )
            )
        return tracks
