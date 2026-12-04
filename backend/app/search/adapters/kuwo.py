"""酷我音乐 Adapter — 真实公开搜索接口；试听暂无可用的公开地址。

能力边界：
- 搜索：search.kuwo.cn 公开检索接口（旧版 web_2013 接口），无需登录。
- 试听：酷我 antiserver 的 convert_url 现在对多数曲目返回同一个默认片段，
  属于不可信数据，因此本适配器明确不提供 preview，绝不伪造试听地址。
"""
from __future__ import annotations

import ast
import json
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

SEARCH_API = "https://search.kuwo.cn/r.s"
SEARCH_API_FALLBACK = "http://search.kuwo.cn/r.s"
COVER_BASE = "https://img1.kuwo.cn/star/albumcover/"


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
        tracks: list[dict[str, Any]] = []
        for item in items:
            rid = str(item.get("DC_TARGETID") or "").strip()
            if not rid:
                music_rid = str(item.get("MUSICRID") or "")
                rid = music_rid.replace("MUSIC_", "").strip()
            if not rid:
                continue
            pic = item.get("web_albumpic_short") or ""
            cover = pic if str(pic).startswith("http") else (COVER_BASE + str(pic) if pic else None)
            duration = item.get("DURATION")
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=rid,
                    title=_clean_text(item.get("SONGNAME")),
                    artist=_clean_text(item.get("ARTIST")),
                    cover=cover,
                    duration=float(duration) if duration else None,
                    preview_url=None,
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
