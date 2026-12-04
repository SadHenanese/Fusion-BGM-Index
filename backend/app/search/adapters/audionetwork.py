"""Audio Network Adapter — 使用站点前端公开的 Algolia 索引与公开试听地址。

数据来源：
1. 站点搜索页 __NEXT_DATA__ 中的 algoliaSearchKey（公开的 search-only key）；
2. Algolia 索引 tracks_live（与官网搜索同源）；
3. 试听地址为官网公开 preview CDN（v5res/{album}/{track}.mp3）。

不绕过登录/订阅，只读取官网公开展示的试听；下载与商用授权需前往原平台。
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any
from urllib.parse import quote

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

APP_ID = "XOB04RY4LD"
INDEX = "tracks_live"
SEARCH_PAGE = "https://www.audionetwork.com/search"
PREVIEW_BASE = "https://preview.audionetwork.com/Preview/tracks/mp3/v5res"
DEFAULT_CATALOGS = [1, 2, 3, 4, 5, 6, 7, 8]
# 搜索页当前公开 key 的兜底副本（页面不可达时使用；过期后会自动从页面刷新）
FALLBACK_KEY = (
    "YjA3YTJiZWMwOTU3NWQzMmNkNGFkMGJlNjBhOGVhOGZlMGZkMjlmZTM3MzVlNzdjNzBlMzlmOTY1MmI1NTExNnZhbGlkVW50aWw9MTc5NjAxMDAwMA=="
)
# 兜底 key 自带有效截止时间（2026-11-30）。启动时直接使用，避免首搜
# 为了抓取搜索页 key 而多等 5–7 秒；只有真正 403 时才刷新页面 key。
FALLBACK_KEY_UNTIL = 1796010000.0
_KEY_TTL = 3600
_key_state: dict[str, Any] = {
    "key": FALLBACK_KEY, "catalogs": DEFAULT_CATALOGS, "until": FALLBACK_KEY_UNTIL,
}
_key_lock = asyncio.Lock()

_CUSTOM_ID_RE = re.compile(r"^([A-Z0-9]+)T(\d+)$")
_FILENAME_RE = re.compile(r"^([A-Z0-9]+)_(\d+)_")
_NEXT_DATA_RE = re.compile(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', re.S)


async def _get_key(timeout: float) -> tuple[str, list[int]]:
    """获取 Algolia search key；每小时从搜索页刷新一次。"""
    async with _key_lock:
        if _key_state["until"] > time.time():
            return _key_state["key"], _key_state["catalogs"]
        try:
            resp = await net.get(SEARCH_PAGE, params={"q": "music"}, timeout=timeout, headers={"Accept-Language": "en-GB,en;q=0.9"})
            if resp.status_code == 200:
                m = _NEXT_DATA_RE.search(resp.text)
                if m:
                    props = (json.loads(m.group(1)).get("props") or {}).get("pageProps") or {}
                    search_key = (props.get("algoliaSearchKey") or {}).get("apiKey")
                    catalogs = props.get("viewableCatalogues")
                    if search_key:
                        _key_state["key"] = search_key
                        if isinstance(catalogs, list) and catalogs:
                            _key_state["catalogs"] = [int(c) for c in catalogs]
                        _key_state["until"] = time.time() + _KEY_TTL
                        return _key_state["key"], _key_state["catalogs"]
        except Exception:
            pass
        # 页面不可达时沿用旧 key（可能已过期，由请求 403 触发再次刷新）
        _key_state["until"] = time.time() + 300
        return _key_state["key"], _key_state["catalogs"]


def _invalidate_key() -> None:
    _key_state["until"] = 0.0


def _preview_url(hit: dict[str, Any]) -> str | None:
    custom_id = str(hit.get("CustomId") or "")
    m = _CUSTOM_ID_RE.match(custom_id)
    if m:
        base, number = m.group(1), int(m.group(2))
    else:
        m = _FILENAME_RE.match(str(hit.get("TrackFilenames") or ""))
        if not m:
            return None
        base, number = m.group(1), int(m.group(2))
    return f"{PREVIEW_BASE}/{base}/{number:02d}.mp3"


def _artist(hit: dict[str, Any]) -> str:
    album = hit.get("Album") or {}
    artists = album.get("Artists")
    if isinstance(artists, list):
        names = []
        for a in artists:
            if isinstance(a, dict):
                names.append(a.get("Name") or "")
            elif isinstance(a, str):
                names.append(a)
        text = ", ".join(n for n in names if n)
        if text:
            return text
    elif isinstance(artists, str) and artists:
        return artists
    composers = hit.get("Composers") or []
    names = []
    for comp in composers:
        if isinstance(comp, dict):
            names.append(f"{comp.get('FirstName') or ''} {comp.get('LastName') or ''}".strip())
    if names:
        return ", ".join(n for n in names[:2] if n)
    return hit.get("OriginalComposer") or "Audio Network"


def _cover(hit: dict[str, Any]) -> str | None:
    url = (hit.get("Album") or {}).get("ArtworkImageUrl")
    if not url:
        return None
    # Contentful 图片服务支持缩放，避免列表加载 3000px 原图
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}w=300&h=300&fit=fill&q=70"


class AudioNetworkAdapter(BaseAdapter):
    platform_id = "audionetwork"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 20))
        page = max(1, int(f.get("page", 1)))

        data: dict[str, Any] | None = None
        for attempt in range(2):
            key, catalogs = await _get_key(self.ctx.timeout)
            filt = " OR ".join(f"Album.Catalogue.Id = {c}" for c in catalogs)
            headers = {
                **self.ctx.request_headers(),
                "X-Algolia-API-Key": key,
                "X-Algolia-Application-Id": APP_ID,
                "Content-Type": "application/json",
            }
            body = {"query": keyword, "hitsPerPage": limit, "page": page - 1, "filters": filt}
            try:
                resp = await net.post(
                    f"https://{APP_ID}-dsn.algolia.net/1/indexes/{INDEX}/query",
                    json_body=body,
                    timeout=self.ctx.timeout,
                    headers=headers,
                )
                if resp.status_code == 403 and attempt == 0:
                    _invalidate_key()
                    continue
                if resp.status_code != 200:
                    raise AdapterError(f"Audio Network 搜索返回异常状态 {resp.status_code}")
                data = resp.json()
                break
            except AdapterError:
                raise
            except Exception as exc:
                raise AdapterError(f"Audio Network 搜索失败（已尝试系统代理与直连）: {exc}") from exc

        if not isinstance(data, dict):
            raise AdapterError("Audio Network 搜索无有效响应")

        tracks: list[dict[str, Any]] = []
        for hit in data.get("hits") or []:
            preview = _preview_url(hit)
            if not preview:
                continue
            album = hit.get("Album") or {}
            duration = hit.get("Duration")
            tempo = hit.get("Tempo") or hit.get("TempoStart")
            bpm = float(tempo) if tempo and float(tempo) >= 30 else None
            key = hit.get("Key") or hit.get("KeyStart") or None
            if key and str(key).strip().upper() in ("N/A", "NA", "-"):
                key = None
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=hit.get("objectID") or hit.get("Id") or "",
                    title=hit.get("Title") or "Untitled",
                    artist=_artist(hit),
                    cover=_cover(hit),
                    duration=float(duration) if duration else None,
                    bpm=bpm,
                    key=key,
                    preview_url=preview,
                    source_url=f"https://www.audionetwork.com/search?q={quote(hit.get('Title') or keyword)}",
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": album.get("Name"),
                        "genre": album.get("Genre"),
                        "subGenre": album.get("SubGenre"),
                        "moods": hit.get("Moods") or [],
                        "instrumentations": hit.get("Instrumentations") or [],
                        "vocal": bool(hit.get("Vocal")),
                        "isrc": hit.get("Isrc"),
                        "description": hit.get("Description"),
                        "previewNote": "Audio Network 官网公开试听，下载/商用需订阅授权",
                    },
                )
            )
        return tracks
