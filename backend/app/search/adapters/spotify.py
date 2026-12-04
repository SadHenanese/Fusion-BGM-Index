"""Spotify Adapter — 配置 Client Credentials 后真实搜索；官方已下线大部分试听片段，不伪造。"""
from __future__ import annotations

import os
from typing import Any

from ... import net
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

TOKEN_URL = "https://accounts.spotify.com/api/token"
SEARCH_URL = "https://api.spotify.com/v1/search"


class SpotifyAdapter(BaseAdapter):
    platform_id = "spotify"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        cid = os.environ.get("SPOTIFY_CLIENT_ID", "").strip()
        secret = os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip()
        if not cid or not secret:
            raise AdapterError("Spotify 未配置 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET")
        limit = max(1, min(int((filters or {}).get("limit", 20)), 50))
        try:
            token_resp = await net.post(
                TOKEN_URL,
                form_data={"grant_type": "client_credentials"},
                auth=(cid, secret),
                timeout=self.ctx.timeout,
                headers=self.ctx.request_headers(),
            )
            token = token_resp.json()["access_token"]
            resp = await net.get(
                SEARCH_URL,
                params={"q": keyword, "type": "track", "limit": limit},
                timeout=self.ctx.timeout,
                headers={**self.ctx.request_headers(), "Authorization": f"Bearer {token}"},
            )
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"Spotify 请求失败（已尝试代理与直连）: {exc}") from exc

        items = ((data.get("tracks") or {}).get("items")) or []
        tracks: list[dict[str, Any]] = []
        for item in items:
            album = item.get("album") or {}
            images = album.get("images") or []
            cover = images[-1].get("url") if images else None
            artists = item.get("artists") or []
            artist = ", ".join(a.get("name", "") for a in artists if a.get("name"))
            external = (item.get("external_urls") or {}).get("spotify", "")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=item.get("id") or external,
                    title=item.get("name", ""),
                    artist=artist,
                    cover=cover,
                    duration=(item.get("duration_ms", 0) / 1000) if item.get("duration_ms") else None,
                    preview_url=item.get("preview_url"),  # 通常为 None，如实呈现
                    source_url=external or "https://open.spotify.com",
                    risk=self.config.get("risk", "high"),
                    extra={"album": album.get("name", "")},
                )
            )
        return tracks
