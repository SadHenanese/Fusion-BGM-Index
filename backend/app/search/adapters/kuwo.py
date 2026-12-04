"""酷我音乐 Adapter — 真实公开搜索接口 + 真实公开试听地址。

能力边界：
- 搜索：search.kuwo.cn 公开检索接口（旧版 web_2013 接口），无需登录。
- 试听：酷我 antiserver 的 convert_url 按 MUSIC_<rid> 返回该曲真实音频地址。
  注意必须用搜索结果里的 rid 请求：若用 URL 里的 musicId 反查，会得到所有曲子
  相同的默认片段（不可信）。所以试听地址在搜索时按 rid 现解析，不缓存、不伪造。
"""
from __future__ import annotations

import ast
import asyncio
import json
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

SEARCH_API = "https://search.kuwo.cn/r.s"
SEARCH_API_FALLBACK = "http://search.kuwo.cn/r.s"
COVER_BASE = "https://img1.kuwo.cn/star/albumcover/"
PREVIEW_API = "https://antiserver.kuwo.cn/anti.s"


def _clean_text(value: str | None) -> str:
    text = (value or "").replace("&nbsp;", " ")
    # 旧接口把 & 转义成了 \\u0026 / \u0026，统一还原
    text = text.replace("\\\\u0026", "&").replace("\\u0026", "&").replace("&amp;", "&")
    return text.strip()


def _parse_payload(text: str) -> dict[str, Any]:
    """酷我旧接口返回的是 Python dict 字面量，优先 JSON，失败再用字面量解析。"""
    text = text.strip()
    try:
        return json.loads(text)
    except Exception:
        pass
    try:
        data = ast.literal_eval(text)
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        raise AdapterError(f"酷我返回无法解析: {exc}") from exc


class KuwoAdapter(BaseAdapter):
    platform_id = "kuwo"

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        filters = filters or {}
        limit = max(1, min(int(filters.get("limit", MAX_RESULTS_PER_PLATFORM)), 50))
        page = max(1, int(filters.get("page", 1)))
        offset = max(0, int(filters.get("offset", 0)))
        params = {
            "all": keyword,
            "ft": "music",
            "itemset": "web_2013",
            "client": "kt",
            "pn": offset if offset else (page - 1) * limit,
            "rn": limit,
            "rformat": "json",
            "encoding": "utf8",
        }
        headers = self.ctx.request_headers()
        headers["Referer"] = "https://www.kuwo.cn/"
        try:
            try:
                resp = await net.get(SEARCH_API, params=params, timeout=self.ctx.timeout, headers=headers)
            except Exception:
                resp = await net.get(SEARCH_API_FALLBACK, params=params, timeout=self.ctx.timeout, headers=headers)
            data = _parse_payload(resp.text)
        except AdapterError:
            raise
        except Exception as exc:
            raise AdapterError(f"酷我音乐请求失败: {exc}") from exc

        items = data.get("abslist") or []
        # 先收集曲目与对应 rid，再并发解析试听地址（实测 20 首约 0.2 秒）
        entries: list[tuple[dict[str, Any], str]] = []
        for item in items:
            rid = str(item.get("DC_TARGETID") or "").strip()
            if not rid:
                music_rid = str(item.get("MUSICRID") or "")
                rid = music_rid.replace("MUSIC_", "").strip()
            if not rid:
                continue
            entries.append((item, rid))
        if not entries:
            return []

        preview_urls = await self._resolve_previews([rid for _item, rid in entries])

        tracks: list[dict[str, Any]] = []
        for item, rid in entries:
            pic = item.get("web_albumpic_short") or ""
            cover = pic if str(pic).startswith("http") else (COVER_BASE + str(pic) if pic else None)
            duration = item.get("DURATION")
            preview = preview_urls.get(rid)
            # 解析不到真实地址就不给 preview：宁可让该曲显示"不可试听"，也不伪造
            if not preview:
                continue
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=rid,
                    title=_clean_text(item.get("SONGNAME")),
                    artist=_clean_text(item.get("ARTIST")),
                    cover=cover,
                    duration=float(duration) if duration else None,
                    preview_url=preview,
                    source_url=f"https://www.kuwo.cn/play_detail/{rid}",
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": _clean_text(item.get("ALBUM")),
                        "rid": rid,
                        "musicRid": item.get("MUSICRID"),
                        "formats": item.get("FORMATS"),
                        "pay": item.get("PAY"),
                        "copyright": item.get("COPYRIGHT"),
                    },
                )
            )

        return tracks[:limit]

    async def _resolve_previews(self, rids: list[str]) -> dict[str, str]:
        """按 rid 并发解析真实试听地址，返回 {rid: url}；失败的不入字典。"""
        headers = self.ctx.request_headers()
        headers["Referer"] = "https://www.kuwo.cn/"

        async def one(rid: str) -> tuple[str, str | None]:
            try:
                resp = await net.get(
                    PREVIEW_API,
                    params={
                        "type": "convert_url", "format": "mp3",
                        "response": "url", "rid": f"MUSIC_{rid}",
                    },
                    timeout=min(self.ctx.timeout, 8.0), headers=headers,
                )
                url = resp.text.strip()
                if url.startswith("https://") and "kuwo.cn" in url:
                    return rid, url
            except Exception:
                pass
            return rid, None

        results = await asyncio.gather(*(one(r) for r in dict.fromkeys(rids)))
        return {rid: url for rid, url in results if url}
