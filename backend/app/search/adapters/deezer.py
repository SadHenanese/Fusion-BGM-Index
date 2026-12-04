"""Deezer Adapter — 使用 Deezer 公开搜索 API，返回 30 秒官方试听。

无需密钥；搜索接口在中国大陆通常需要代理，net.py 会自动读取 Windows 系统代理。
试听地址为 Deezer 官方 preview（30 秒、带版权），仅作选曲参考，不可直接商用。
"""
from __future__ import annotations

from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://api.deezer.com/search"


class DeezerAdapter(BaseAdapter):
    platform_id = "deezer"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 25))
        page = max(1, int(f.get("page", 1)))
        params = {"q": keyword, "limit": limit, "index": (page - 1) * limit}

        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout, headers=self.ctx.request_headers())
        except Exception as exc:
            raise AdapterError(f"Deezer 搜索失败（已尝试系统代理与直连）: {exc}") from exc

        if resp.status_code != 200:
            raise AdapterError(f"Deezer 搜索返回异常状态 {resp.status_code}")
        try:
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Deezer 返回非 JSON 内容（HTTP {resp.status_code}）") from exc
        if not isinstance(data, dict):
            raise AdapterError(f"Deezer 搜索返回格式异常（HTTP {resp.status_code}）")
        if data.get("error"):
            err = data["error"]
            raise AdapterError(f"Deezer 接口错误: {err.get('message') if isinstance(err, dict) else err}")

        tracks: list[dict[str, Any]] = []
        for item in data.get("data") or []:
            preview = item.get("preview")
            if not preview:
                continue  # 无试听地址的结果不返回，避免"能搜不能播"
            album = item.get("album") or {}
            artist = item.get("artist") or {}
            cover = album.get("cover_medium") or album.get("cover_big") or album.get("cover") or None
            duration = item.get("duration")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=item.get("id") or "",
                    title=item.get("title") or "Untitled",
                    artist=artist.get("name") or "Deezer",
                    cover=cover,
                    duration=float(duration) if duration else None,
                    preview_url=preview,
                    source_url=item.get("link") or f"https://www.deezer.com/track/{item.get('id')}",
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": album.get("title"),
                        "previewNote": "Deezer 官方 30 秒试听，仅作选曲参考，商用请前往原平台授权",
                        "rank": item.get("rank"),
                    },
                )
            )
        return tracks
