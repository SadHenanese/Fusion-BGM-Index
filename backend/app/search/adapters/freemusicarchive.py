"""Free Music Archive Adapter — 解析站点公开搜索结果，无需密钥。

Free Music Archive（FMA）是 CC 授权音乐聚合站。搜索页把曲目信息放在
`data-track-info` 属性中，包含标题、作者、原站页面、官方 stream 地址。
试听使用 FMA 官方 /track/{handle}/stream/ 地址；下载地址会跳登录页，不采用。

授权因曲目而异，平台按高风险来源处理，商用前需核对原站许可证。
"""
from __future__ import annotations

import asyncio
import html
import json
import re
from typing import Any
from urllib.parse import urlencode

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

SEARCH = "https://freemusicarchive.org/search/"
TRACK_INFO_RE = re.compile(r"data-track-info='([^']+)'")
_DURATION_RE = re.compile(
    r'<span class="inline-flex items-center col-span-1 align-self-end pl-6">\s*'
    r"(\d{1,2}):(\d{2})\s*</span>",
    re.S,
)


def _duration(chunk: str) -> float | None:
    match = _DURATION_RE.search(chunk)
    if not match:
        return None
    minutes, seconds = int(match.group(1)), int(match.group(2))
    total = minutes * 60 + seconds
    return float(total) if total > 0 else None


def _parse_page(text: str) -> list[tuple[dict[str, Any], float | None]]:
    matches = list(TRACK_INFO_RE.finditer(text))
    out: list[tuple[dict[str, Any], float | None]] = []
    for index, match in enumerate(matches):
        raw = html.unescape(match.group(1))
        try:
            item = json.loads(raw)
        except Exception:
            continue
        if not isinstance(item, dict):
            continue
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        chunk = text[match.end():end]
        out.append((item, _duration(chunk)))
    return out


class FreeMusicArchiveAdapter(BaseAdapter):
    platform_id = "freemusicarchive"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 40))
        page = max(1, int(f.get("page", 1)))
        # FMA 每页 20 条；需要 40 条时并发抓两页，避免串行等待。
        pages = [page, page + 1] if limit > 20 else [page]
        urls = [
            f"{SEARCH}?{urlencode({'quicksearch': keyword, 'page': p})}"
            for p in pages
        ]

        async def fetch(url: str) -> str:
            resp = await net.get(url, timeout=self.ctx.timeout,
                                 headers=self.ctx.request_headers())
            if resp.status_code != 200:
                raise AdapterError(f"Free Music Archive 搜索返回异常状态 {resp.status_code}")
            return resp.text

        try:
            responses = await asyncio.gather(*(fetch(url) for url in urls), return_exceptions=True)
        except Exception as exc:
            raise AdapterError(
                f"Free Music Archive 搜索失败（已尝试系统代理与直连）: {exc}"
            ) from exc

        texts: list[str] = []
        errors: list[Exception] = []
        for response in responses:
            if isinstance(response, Exception):
                errors.append(response)
            else:
                texts.append(response)
        if not texts:
            detail = "; ".join(str(e) for e in errors[:2])
            raise AdapterError(f"Free Music Archive 搜索失败: {detail or '无响应'}")

        tracks: list[dict[str, Any]] = []
        seen: set[str] = set()
        for text in texts:
            for item, duration in _parse_page(text):
                raw_id = str(item.get("id") or "")
                if not raw_id or raw_id in seen:
                    continue
                seen.add(raw_id)
                title = (item.get("title") or "").strip()
                artist = (item.get("artistName") or "").strip()
                preview = item.get("playbackUrl")
                source = item.get("url")
                if not title or not preview or not source:
                    continue
                if duration is not None and not (5 <= duration <= 900):
                    continue
                tracks.append(
                    normalize_track(
                        platform=self.platform_id,
                        raw_id=raw_id,
                        title=title,
                        artist=artist or "Free Music Archive",
                        cover=None,
                        duration=duration,
                        preview_url=preview,
                        source_url=source,
                        risk=self.config.get("risk", "high"),
                        extra={
                            "handle": item.get("handle"),
                            "artistUrl": item.get("artistUrl"),
                            "downloadUrl": item.get("downloadUrl"),
                            "source": "Free Music Archive",
                            "licenseNote": "授权以 FMA 原站曲目页为准，商用前请核对许可证",
                            "previewNote": "FMA 官方 stream，无需登录",
                        },
                    )
                )
                if len(tracks) >= limit:
                    return tracks
        return tracks
