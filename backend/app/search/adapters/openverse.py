"""Openverse Adapter — 聚合 CC0 / CC BY 免费音乐（Jamendo、Freesound 等）。

Openverse 是公开 API，无需密钥：https://api.openverse.org/v1/audio/
只保留可用于商业使用的 CC0 / CC BY 授权结果，并附带署名信息；
返回的 url 为可直接播放的音频文件（Freesound 试听 mp3 / Jamendo mp32）。
"""
from __future__ import annotations

import re
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://api.openverse.org/v1/audio/"
# 仅保留允许商业使用且无需相同方式共享的许可证
ALLOWED_LICENSES = {"cc0", "by"}
_EXT_RE = re.compile(r"\.(wav|mp3|flac|ogg|m4a|aiff|aif)$", re.IGNORECASE)
_FREESOUND_PREVIEW_RE = re.compile(r"/previews/(\d+)/(\d+)_(\d+)-", re.IGNORECASE)


def _clean_title(value: str | None) -> str:
    return _EXT_RE.sub("", (value or "").strip()) or "Untitled"


def _freesound_cover(preview_url: str | None) -> str | None:
    """Freesound 无专辑图，用其公开波形图作为封面（displays CDN，无需登录）。"""
    if not preview_url:
        return None
    m = _FREESOUND_PREVIEW_RE.search(preview_url)
    if not m:
        return None
    prefix, sound_id, user_id = m.groups()
    return f"https://cdn.freesound.org/displays/{prefix}/{sound_id}_{user_id}_wave_bw_L.png"



class OpenverseAdapter(BaseAdapter):
    platform_id = "openverse"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 20))
        page = max(1, int(f.get("page", 1)))
        params = {
            "q": keyword,
            "page_size": limit,
            "page": page,
            "license_type": "commercial",
        }

        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout, headers=self.ctx.request_headers())
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Openverse 搜索失败（已尝试系统代理与直连）: {exc}") from exc

        if resp.status_code != 200 or not isinstance(data, dict):
            raise AdapterError(f"Openverse 搜索返回异常状态 {resp.status_code}")

        tracks: list[dict[str, Any]] = []
        for item in data.get("results") or []:
            url = item.get("url")
            license_code = (item.get("license") or "").lower()
            if not url or license_code not in ALLOWED_LICENSES:
                continue

            duration_ms = item.get("duration")
            duration = float(duration_ms) / 1000 if duration_ms else None
            # 过滤过短音效与超大文件，保证结果适合做 BGM 且能稳定播放
            if duration is not None and not (5 <= duration <= 900):
                continue
            size = item.get("filesize")
            try:
                if size and int(size) > 30 * 1024 * 1024:
                    continue
            except (TypeError, ValueError):
                pass  # 文件大小字段脏数据不影响这条结果本身

            creator = item.get("creator") or item.get("source") or "Openverse"
            title = _clean_title(item.get("title"))
            license_url = item.get("license_url") or ""
            attribution = f"「{title}」by {creator}（{license_code.upper()}）"
            cover = item.get("thumbnail") or _freesound_cover(url)
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=item.get("id") or url,
                    title=title,
                    artist=creator,
                    cover=cover,
                    duration=duration,
                    preview_url=url,
                    source_url=item.get("foreign_landing_url") or url,
                    risk=self.config.get("risk", "low"),
                    extra={
                        "license": license_code.upper(),
                        "licenseUrl": license_url,
                        "source": item.get("source"),
                        "filetype": item.get("filetype"),
                        "attribution": attribution,
                        "previewNote": "CC0/CC BY 免费音乐，商用请按许可证署名",
                    },
                )
            )
        return tracks
