"""QQ音乐 Adapter — 真实公开搜索接口 + 免费曲目公开 vkey 试听。

能力边界：
- 搜索：官网公开的 client_search_cp 接口，无需登录。
- 试听：仅对 pay_play=0 的免费曲目，通过公开的 vkey 接口换取官方试听地址；
  付费/VIP 曲目不绕过登录与付费，preview 明确为空。
"""
from __future__ import annotations

import asyncio
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track, verify_audio_url

SEARCH_API = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp"
VKEY_API = "https://u.y.qq.com/cgi-bin/musicu.fcg"
STREAM_BASE = "https://ws.stream.qqmusic.qq.com/"
COVER_TEMPLATE = "https://y.qq.com/music/photo_new/T002R300x300M000{album_mid}.jpg"
PREVIEW_LIMIT = 20  # 单次搜索最多解析的试听数量，避免拖慢首屏


class QQMusicAdapter(BaseAdapter):
    platform_id = "qqmusic"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        filters = filters or {}
        limit = max(1, min(int(filters.get("limit", MAX_RESULTS_PER_PLATFORM)), 50))
        page = max(1, int(filters.get("page", 1)))
        offset = max(0, int(filters.get("offset", 0)))
        if offset and "page" not in filters:
            page = offset // limit + 1

        headers = self.ctx.request_headers()
        headers["Referer"] = "https://y.qq.com/"
        params = {"w": keyword, "format": "json", "n": limit, "p": page, "cr": 1, "new_json": 1}
        try:
            resp = await net.get(SEARCH_API, params=params, timeout=self.ctx.timeout, headers=headers)
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"QQ音乐请求失败: {exc}") from exc

        if data.get("code") != 0:
            raise AdapterError(f"QQ音乐返回异常: code={data.get('code')}")
        items = (((data.get("data") or {}).get("song") or {}).get("list")) or []

        tracks: list[dict[str, Any]] = []
        for item in items:
            mid = item.get("mid") or item.get("songmid")
            if not mid:
                continue
            album = item.get("album") or {}
            album_mid = album.get("mid") or item.get("albummid") or ""
            cover = COVER_TEMPLATE.format(album_mid=album_mid) if album_mid else None
            artists = item.get("singer") or []
            artist = ", ".join(a.get("name", "") for a in artists if a.get("name"))
            pay = item.get("pay") or {}
            pay_play = pay.get("pay_play")
            duration = item.get("interval")
            bpm = item.get("bpm") or 0
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=mid,
                    title=item.get("name") or item.get("title") or "",
                    artist=artist,
                    cover=cover,
                    duration=float(duration) if duration else None,
                    bpm=float(bpm) if bpm else None,
                    preview_url=None,
                    source_url=f"https://y.qq.com/n/ryqq/songDetail/{mid}",
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": album.get("name") or item.get("albumname", ""),
                        "songmid": mid,
                        "songId": item.get("id"),
                        "payPlay": pay_play,
                        "free": pay_play != 1,
                    },
                )
            )

        await self._attach_previews(tracks, headers)
        return tracks[:limit]

    async def _attach_previews(self, tracks: list[dict[str, Any]], headers: dict[str, str]) -> None:
        """批量换取免费曲目的官方试听地址（仅公开 vkey 接口，不伪造）。"""
        free = [
            t for t in tracks
            if (t.get("extra") or {}).get("free") and t.get("previewUrl") is None
        ][:PREVIEW_LIMIT]
        mids = [(t.get("extra") or {}).get("songmid") for t in free]
        mids = [m for m in mids if m]
        if not mids:
            return

        url_map: dict[str, str] = {}
        for start in range(0, len(mids), 20):
            batch = mids[start:start + 20]
            payload = {
                "req_0": {
                    "module": "vkey.GetVkeyServer",
                    "method": "CgiGetVkey",
                    "param": {
                        "guid": "10000",
                        "songmid": batch,
                        "songtype": [0] * len(batch),
                        "uin": "0",
                        "loginflag": 1,
                        "platform": "20",
                        "filename": [f"C400{m}.m4a" for m in batch],
                    },
                },
                "comm": {"uin": 0, "format": "json", "ct": 24, "cv": 0},
            }
            try:
                resp = await net.post(
                    VKEY_API, json_body=payload, timeout=min(4.0, self.ctx.timeout), headers=headers,
                )
                infos = (((resp.json().get("req_0") or {}).get("data") or {}).get("midurlinfo")) or []
            except Exception:
                continue
            for info in infos:
                mid = info.get("songmid")
                purl = info.get("purl") or ""
                if mid and purl:
                    url_map[str(mid)] = STREAM_BASE + purl

        if not url_map:
            return
        verified = await asyncio.gather(
            *(verify_audio_url(url, timeout=min(1.5, self.ctx.timeout), referer="https://y.qq.com/")
              for url in url_map.values())
        )
        good_urls = {url for url, ok in zip(url_map.values(), verified) if ok}
        if not good_urls:
            return
        for track in free:
            mid = str((track.get("extra") or {}).get("songmid") or "")
            url = url_map.get(mid)
            if url and url in good_urls:
                track["previewUrl"] = url
                track["previewSupported"] = True
