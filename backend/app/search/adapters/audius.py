"""Audius Adapter — 公开 API，无需密钥。

Audius 是去中心化音乐流媒体，曲库以独立音乐人上传为主。
搜索接口：https://api.audius.co/v1/tracks/search
试听接口：https://api.audius.co/v1/tracks/{id}/stream?app_name=BGMFinder
（返回 302 到签名 CDN，播放器/后端音频代理会自动跟随重定向）

只返回平台标记为可流式播放、未设流媒体门禁、且时长适合做 BGM 的曲目；
不绕过任何付费/门禁内容。商用需获得上传者授权。
"""
from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://api.audius.co/v1/tracks/search"
STREAM = "https://api.audius.co/v1/tracks/{track_id}/stream"
APP_NAME = "BGMFinder"
MIN_DURATION = 8.0
MAX_DURATION = 900.0


def _number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _artist(item: dict[str, Any]) -> str:
    user = item.get("user") or {}
    return (user.get("name") or user.get("handle") or "Audius").strip()


def _cover(item: dict[str, Any]) -> str | None:
    artwork = item.get("artwork") or {}
    return artwork.get("480x480") or artwork.get("150x150") or artwork.get("1000x1000")


def _source_url(item: dict[str, Any]) -> str:
    permalink = str(item.get("permalink") or "")
    if permalink.startswith("/"):
        return f"https://audius.co{permalink}"
    if permalink.startswith("http"):
        return permalink
    return "https://audius.co"


def _preview_url(item: dict[str, Any]) -> str | None:
    track_id = item.get("id")
    if not track_id:
        return None
    return STREAM.format(track_id=quote(str(track_id), safe="")) + f"?app_name={APP_NAME}"


class AudiusAdapter(BaseAdapter):
    platform_id = "audius"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 40))
        page = max(1, int(f.get("page", 1)))
        params = {
            "query": keyword,
            "app_name": APP_NAME,
            "limit": limit,
        }
        # Audius 搜索接口使用 offset 分页；offset 超出范围时返回空列表。
        if page > 1:
            params["offset"] = (page - 1) * limit
        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout,
                                 headers=self.ctx.request_headers())
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Audius 搜索失败（已尝试系统代理与直连）: {exc}") from exc

        if resp.status_code != 200 or not isinstance(data, dict):
            raise AdapterError(f"Audius 搜索返回异常状态 {resp.status_code}")

        tracks: list[dict[str, Any]] = []
        for item in data.get("data") or []:
            if not isinstance(item, dict):
                continue
            if item.get("is_streamable") is not True or item.get("is_stream_gated"):
                continue
            if item.get("is_available") is False:
                continue
            duration = _number(item.get("duration"))
            if duration is not None and not (MIN_DURATION <= duration <= MAX_DURATION):
                continue
            preview = _preview_url(item)
            if not preview:
                continue
            bpm = _number(item.get("bpm"))
            tags = item.get("tags")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=str(item.get("id") or item.get("track_id") or ""),
                    title=item.get("title") or "Untitled",
                    artist=_artist(item),
                    cover=_cover(item),
                    duration=duration,
                    bpm=bpm,
                    key=item.get("musical_key"),
                    preview_url=preview,
                    source_url=_source_url(item),
                    risk=self.config.get("risk", "high"),
                    extra={
                        "genre": item.get("genre"),
                        "mood": item.get("mood"),
                        "tags": tags.split(",") if isinstance(tags, str) else (tags or []),
                        "playCount": item.get("play_count"),
                        "verifiedArtist": bool((item.get("user") or {}).get("is_verified")),
                        "license": item.get("license"),
                        "previewNote": "Audius 公开流；商用需获得上传者授权",
                    },
                )
            )
        return tracks
