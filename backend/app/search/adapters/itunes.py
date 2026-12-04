"""Apple Music / iTunes Adapter — 使用 iTunes Search 公开接口，返回 30 秒试听。

iTunes Search API 无需密钥（https://itunes.apple.com/search），返回 previewUrl
与 artworkUrl100。这里只提供官方 30 秒试听，不绕过订阅或版权保护。
"""
from __future__ import annotations

import asyncio
import re
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

API = "https://itunes.apple.com/search"


class ITunesAdapter(BaseAdapter):
    platform_id = "applemusic"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        f = filters or {}
        limit = max(1, min(int(f.get("limit", MAX_RESULTS_PER_PLATFORM)), 50))
        countries = self.config.get("countries") or ["us"]
        if not isinstance(countries, list):
            countries = ["us"]
        countries = [str(c).lower() for c in countries if c][:6] or ["us"]
        # 多地区 storefront 并发检索：美/英/日/韩等地区曲库并不完全重合，
        # 只搜美国区会漏掉大量本地发行。每区取 20 条，最后按地区轮询合并。
        per_country = max(8, min(limit, 20))

        async def fetch(country: str) -> list[dict[str, Any]]:
            params = {
                "term": keyword,
                "media": "music",
                "entity": "song",
                "limit": per_country,
                "country": country,
                "lang": "en_us",
            }
            resp = await net.get(
                API, params=params, timeout=self.ctx.timeout,
                headers=self.ctx.request_headers(),
            )
            if resp.status_code != 200:
                raise AdapterError(f"Apple Music({country}) 返回异常状态 {resp.status_code}")
            try:
                data = resp.json()
            except Exception as exc:
                raise AdapterError(
                    f"Apple Music({country}) 返回非 JSON 内容（HTTP {resp.status_code}）"
                ) from exc
            if not isinstance(data, dict):
                raise AdapterError(f"Apple Music({country}) 返回格式异常")
            return list(data.get("results") or [])

        results = await asyncio.gather(
            *(fetch(country) for country in countries), return_exceptions=True
        )
        buckets: list[list[dict[str, Any]]] = []
        errors: list[str] = []
        for country, result in zip(countries, results):
            if isinstance(result, Exception):
                errors.append(f"{country}: {type(result).__name__}: {result}")
                continue
            buckets.append(result)
        if not buckets:
            raise AdapterError(
                "Apple Music 多地区搜索全部失败（已尝试系统代理与直连）: "
                + "; ".join(errors[:2])
            )

        tracks: list[dict[str, Any]] = []
        seen: set[str] = set()
        max_len = max((len(bucket) for bucket in buckets), default=0)
        # 轮询合并，避免美国区结果把其他地区全部挤到 40 条之后
        for index in range(max_len):
            for bucket in buckets:
                if index >= len(bucket):
                    continue
                item = bucket[index]
                preview = item.get("previewUrl")
                if not preview:
                    continue
                raw_id = str(item.get("trackId") or preview)
                if raw_id in seen:
                    continue
                seen.add(raw_id)
                duration_ms = item.get("trackTimeMillis")
                tracks.append(
                    normalize_track(
                        platform=self.platform_id,
                        raw_id=raw_id,
                        title=item.get("trackName") or "Untitled",
                        artist=item.get("artistName") or "Apple Music",
                        cover=self._artwork(item.get("artworkUrl100")),
                        duration=float(duration_ms) / 1000 if duration_ms else None,
                        preview_url=preview,
                        source_url=item.get("trackViewUrl") or "https://music.apple.com",
                        risk=self.config.get("risk", "high"),
                        extra={
                            "album": item.get("collectionName"),
                            "genre": item.get("primaryGenreName"),
                            "storefront": item.get("country") or None,
                            "previewNote": "iTunes 官方 30 秒试听，仅作选曲参考，商用需购买/授权",
                        },
                    )
                )
                if len(tracks) >= limit:
                    return tracks
        return tracks

    @staticmethod
    def _artwork(url: str | None) -> str | None:
        if not url:
            return None
        # 100x100bb -> 300x300bb，足够播放器/列表清晰显示
        updated = re.sub(r"/\d+x\d+bb\.", "/300x300bb.", url)
        return updated or url
