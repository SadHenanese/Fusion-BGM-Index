"""BeatStars Adapter — 使用站点公开 Algolia 搜索索引，返回真实 Beat 数据。

数据来源为 BeatStars 公开搜索索引（其前端使用的 search-only API Key），
试听地址为其公开 tagged stream（带水印的合法公开试听），不绕过登录或付费墙。
"""
from __future__ import annotations

import asyncio
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

ALGOLIA_HOST = "https://NMMGZJQ6QI-dsn.algolia.net"
ALGOLIA_INDEX = "public_prod_inventory_track_index"
APP_ID = "NMMGZJQ6QI"
# 站点前端公开的 search-only key（仅读，不允许写索引）
SEARCH_KEY = "b3513eb709fe8f444b4d5c191b63ea47"
# 试听探活最多探这么多首（只覆盖首屏可见的几条），剩下的原样返回：
# 探活是整条链路里最慢的一段，真正失效的链接在拖拽时还有 HLS 兜底。
PROBE_LIMIT = 6

KEY_NOTES = {
    "C_MAJOR": "C", "C_MINOR": "Cm", "C_SHARP_MAJOR": "C#", "C_SHARP_MINOR": "C#m",
    "D_MAJOR": "D", "D_MINOR": "Dm", "D_SHARP_MAJOR": "D#", "D_SHARP_MINOR": "D#m",
    "E_MAJOR": "E", "E_MINOR": "Em", "F_MAJOR": "F", "F_MINOR": "Fm",
    "F_SHARP_MAJOR": "F#", "F_SHARP_MINOR": "F#m", "G_MAJOR": "G", "G_MINOR": "Gm",
    "G_SHARP_MAJOR": "G#", "G_SHARP_MINOR": "G#m", "A_MAJOR": "A", "A_MINOR": "Am",
    "A_SHARP_MAJOR": "A#", "A_SHARP_MINOR": "A#m", "B_MAJOR": "B", "B_MINOR": "Bm",
}


def _as_dict(value: Any) -> dict[str, Any]:
    """Algolia 记录里的字段可能是 false/None 等标量（实测 fallbackArtwork 会给 false）。

    直接 .get() 会抛 AttributeError，让整个平台变成"失败"，用户侧就是"搜不到"。
    """
    return value if isinstance(value, dict) else {}


class BeatStarsAdapter(BaseAdapter):
    platform_id = "beatstars"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        hits_per_page = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 60))
        page = max(0, int(f.get("page", 1)) - 1)
        headers = self.ctx.request_headers()
        headers.update({
            "Referer": "https://www.beatstars.com/",
            "Origin": "https://www.beatstars.com",
            "X-Algolia-API-Key": SEARCH_KEY,
            "X-Algolia-Application-Id": APP_ID,
        })
        payload: dict[str, Any] = {
            "query": keyword,
            "hitsPerPage": hits_per_page,
            "page": page,
        }
        # 公开筛选字段（与站点一致）
        if f.get("minBpm"):
            payload["numericFilters"] = [f"metadata.bpm>={int(f['minBpm'])}"]
        genres = f.get("genres")
        if isinstance(genres, list) and genres:
            payload["filters"] = " OR ".join(f'metadata.genres:"{g}"' for g in genres[:5])

        try:
            resp = await net.post(
                f"{ALGOLIA_HOST}/1/indexes/{ALGOLIA_INDEX}/query",
                json_body=payload,
                timeout=self.ctx.timeout,
                headers=headers,
            )
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"BeatStars 搜索失败（已尝试代理与直连）: {exc}") from exc

        hits = data.get("hits") or []
        want = max(1, min(int((filters or {}).get("limit", MAX_RESULTS_PER_PLATFORM)), 20))
        tracks = await self._build_tracks(hits[:min(len(hits), want)])
        # BeatStars 部分 prod/track/stream 地址的 S3 对象是私有的，直连会返回 403 XML。
        # 这里做一次快速探活：可用的保留原 MP3；失效的自动切到公开 HLS 试听；
        # 限并发 10、超时 2.2 秒，避免像之前 28 路并发那样拖垮整个搜索。
        tracks = await self._filter_playable(tracks)
        return tracks[:want]

    async def _build_tracks(self, hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """把 Algolia hits 转成 track 列表。"""
        tracks: list[dict[str, Any]] = []
        for h in hits:
            metadata = _as_dict(h.get("metadata"))
            bundle = _as_dict(h.get("bundle"))
            stream = _as_dict(bundle.get("stream"))
            preview = stream.get("url")
            # artwork.url 是 S3 原始对象地址，直连会 403；必须用 sizes 里的 CDN 缩放地址
            artwork = _as_dict(h.get("artwork"))
            cover = self._cover_url(artwork) or self._cover_url(h.get("fallbackArtwork"))
            track_id = h.get("id") or str(h.get("v2Id") or h.get("objectID") or "")
            if not track_id:
                continue
            profile = _as_dict(h.get("profile"))
            artist = metadata.get("artistName") or profile.get("displayName") or "BeatStars"
            key_note = metadata.get("keyNote")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=track_id,
                    title=h.get("title") or metadata.get("title") or "Untitled Beat",
                    artist=artist,
                    cover=cover,
                    duration=float(stream["duration"]) if stream.get("duration") else None,
                    bpm=float(metadata["bpm"]) if metadata.get("bpm") else None,
                    key=KEY_NOTES.get(key_note, (key_note or "").replace("_", " ").title() or None),
                    preview_url=preview,  # 公开带水印试听流
                    source_url=f"https://www.beatstars.com/track/{track_id}",
                    risk=self.config.get("risk", "low"),
                    extra={
                        "price": h.get("price"),
                        "freeDownload": bool(h.get("freeDownload")),
                        "genres": metadata.get("genres") or [],
                        "tags": h.get("tags") or [],
                        "hls": (bundle.get("hls") or {}).get("url"),
                        "previewNote": "官网公开带水印试听，下载/购买请前往原平台",
                    },
                )
            )
        return tracks

    @staticmethod
    def _cover_url(art: dict[str, Any] | None) -> str | None:
        """BeatStars 封面：优先取 CDN 缩放地址（cdn5），原始 S3 地址会 403。"""
        if not isinstance(art, dict):
            return None
        sizes = art.get("sizes")
        if isinstance(sizes, dict):
            for key in ("small", "medium", "large", "mini", "xlarge"):
                if sizes.get(key):
                    return sizes[key]
        url = art.get("url")
        return url if isinstance(url, str) and url else None

    async def _filter_playable(self, tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """快速探测试听地址，失效但有 HLS 的改用公开 HLS 地址。

        只做 Range 0-0 的探测，不下载整首；并发限制为 10、超时 2.2 秒。
        403 的 S3 对象会返回 XML，必须切换，否则拖拽时必然报「平台返回 403」。
        """
        import httpx

        sem = asyncio.Semaphore(8)

        async def probe_url(client: httpx.AsyncClient, url: str | None) -> str:
            """返回 ok / bad / unknown；unknown 是超时或网络抖动，不能据此丢掉结果。"""
            if not url:
                return "bad"
            try:
                async with sem:
                    async with client.stream(
                        "GET",
                        url,
                        headers={
                            "Range": "bytes=0-0",
                            "Referer": "https://www.beatstars.com/",
                            "Accept": "audio/*,*/*;q=0.8",
                        },
                    ) as r:
                        ct = (r.headers.get("content-type") or "").lower()
                        ok_status = r.status_code in (200, 206)
                        bad_type = "xml" in ct or "html" in ct or ct.startswith("text/")
                        return "ok" if ok_status and not bad_type else "bad"
            except Exception:
                return "unknown"

        async with httpx.AsyncClient(
            timeout=1.0, trust_env=True, follow_redirects=True,
        ) as client:
            async def probe(track: dict[str, Any]) -> dict[str, Any] | None:
                url = track.get("previewUrl")
                if not url:
                    return None
                stream_state = await probe_url(client, url)
                if stream_state == "ok":
                    return track
                hls = (track.get("extra") or {}).get("hls")
                hls_state = await probe_url(client, hls) if hls else "bad"
                if hls_state == "ok":
                    track["previewUrl"] = hls
                    track["extra"]["isHls"] = True
                    track["extra"]["previewNote"] = (
                        "官网公开 HLS 试听；MP3 直链受平台限制，拖出时会自动解码成 WAV"
                    )
                    return track
                # 直链只是超时（不是明确 403/XML）时保留，避免网络抖动误删整批结果
                if stream_state == "unknown":
                    return track
                return None

            # 只探前 12 首：整批探活是 BeatStars 最慢的一段（20 首×2.2 秒会把
            # 单平台拖到 7 秒以上，必然超过首屏预算）。其余结果原样保留，
            # 真失效时拖拽环节还有一次兜底。
            head = tracks[:PROBE_LIMIT]
            results = await asyncio.gather(*(probe(t) for t in head))
            tail = tracks[PROBE_LIMIT:]

        playable = [t for t in results if t is not None] + tail
        # 过滤后为空说明可能是本地网络整体抖动，保留原始结果由播放器/拖拽时兜底
        if not playable:
            return tracks
        return playable
