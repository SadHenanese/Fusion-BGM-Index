"""酷狗音乐 Adapter — 真实公开搜索接口 + 免费曲目公开试听。

能力边界：
- 搜索：songsearch.kugou.com 公开接口，无需登录。
- 试听：通过酷狗移动端公开 playInfo 接口换取免费曲目地址；版权/付费曲目
  返回空地址，preview 明确为空，不绕过登录与付费。
"""
from __future__ import annotations

import asyncio
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track, verify_audio_url

SEARCH_API = "https://songsearch.kugou.com/song_search_v2"
PLAY_API = "https://m.kugou.com/app/i/getSongInfo.php"
PREVIEW_LIMIT = 16


def _cover(url: str | None) -> str | None:
    if not url:
        return None
    return url.replace("{size}", "400")


class KugouAdapter(BaseAdapter):
    platform_id = "kugou"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        filters = filters or {}
        limit = max(1, min(int(filters.get("limit", MAX_RESULTS_PER_PLATFORM)), 50))
        page = max(1, int(filters.get("page", 1)))
        offset = max(0, int(filters.get("offset", 0)))
        if offset and "page" not in filters:
            page = offset // limit + 1

        headers = self.ctx.request_headers()
        headers["Referer"] = "https://www.kugou.com/"
        params = {
            "keyword": keyword,
            "page": page,
            "pagesize": limit,
            # 不带 platform 参数时召回完整曲库；带 WebFilter 会被站点大幅过滤到个位数
        }
        try:
            resp = await net.get(SEARCH_API, params=params, timeout=self.ctx.timeout, headers=headers)
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"酷狗音乐请求失败: {exc}") from exc

        if data.get("status") != 1:
            raise AdapterError(f"酷狗音乐返回异常: {data.get('error_msg', 'unknown')}")

        items = ((data.get("data") or {}).get("lists")) or []
        tracks: list[dict[str, Any]] = []
        for item in items:
            file_hash = item.get("FileHash") or item.get("HQFileHash")
            if not file_hash:
                continue
            duration = item.get("Duration") or item.get("HQDuration")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=file_hash,
                    title=item.get("SongName", ""),
                    artist=item.get("SingerName", ""),
                    cover=_cover(item.get("Image") or item.get("AlbumImage")),
                    duration=float(duration) if duration else None,
                    preview_url=None,
                    source_url=(
                        f"https://www.kugou.com/song/#hash={file_hash}"
                        f"&album_id={item.get('AlbumID', '')}"
                    ),
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": item.get("AlbumName", ""),
                        "fileHash": file_hash,
                        "songId": item.get("SongID") or item.get("Audioid"),
                        "albumId": item.get("AlbumID"),
                        "privilege": item.get("Privilege"),
                        "payType": item.get("PayType"),
                    },
                )
            )

        await self._attach_previews(tracks)
        return tracks[:limit]

    async def _attach_previews(self, tracks: list[dict[str, Any]]) -> None:
        """并发解析前若干首的免费试听地址；拿不到就保持 preview 为空。"""
        candidates = [t for t in tracks if t.get("previewUrl") is None][:PREVIEW_LIMIT]
        if not candidates:
            return

        async def resolve(track: dict[str, Any]) -> None:
            file_hash = (track.get("extra") or {}).get("fileHash")
            if not file_hash:
                return
            try:
                resp = await net.get(
                    PLAY_API,
                    params={"cmd": "playInfo", "hash": file_hash},
                    timeout=min(2.0, self.ctx.timeout),
                    headers={"Referer": "https://m.kugou.com/", "User-Agent": self.ctx.request_headers()["User-Agent"]},
                )
                data = resp.json()
            except Exception:
                return
            url = data.get("url") or ""
            if not url:
                backup = data.get("backup_url") or []
                url = backup[0] if isinstance(backup, list) and backup else ""
            if isinstance(url, str) and url.startswith("http"):
                if not await verify_audio_url(url, timeout=min(1.5, self.ctx.timeout), referer="https://www.kugou.com/"):
                    return
                track["previewUrl"] = url
                track["previewSupported"] = True
                if not track.get("cover") and data.get("imgUrl"):
                    track["cover"] = _cover(data.get("imgUrl"))

        try:
            await asyncio.wait_for(
                asyncio.gather(*(resolve(t) for t in candidates)),
                timeout=min(2.2, self.ctx.timeout),
            )
        except asyncio.TimeoutError:
            pass
