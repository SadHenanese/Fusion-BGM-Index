"""搜索与平台相关 API。"""
from __future__ import annotations

import json
import math
import os
import time
from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

from .. import net
from ..config import DEFAULT_TIMEOUT, load_platforms
from ..search.orchestrator import (
    check_connections,
    normalize_scope,
    search_retry,
    search_stream,
)

router = APIRouter(prefix="/api")


def _safe_filters(value: Any) -> dict[str, Any]:
    """filters 必须是字典：非字典会让每个适配器 .get 抛 AttributeError，导致全平台失败。"""
    return value if isinstance(value, dict) else {}


def _safe_timeout(value: Any) -> float:
    """timeout 非法（null/字符串/NaN/inf/负数）时回落到默认值，避免 float() 抛 500。"""
    try:
        seconds = float(value)
    except (TypeError, ValueError):
        return DEFAULT_TIMEOUT
    if not math.isfinite(seconds) or seconds <= 0:
        return DEFAULT_TIMEOUT
    return min(seconds, 120.0)


@router.get("/platforms")
async def platforms() -> dict[str, Any]:
    items = load_platforms()
    return {
        "platforms": items,
        "domesticIds": [p["id"] for p in items if p.get("scope") in ("domestic", "both")],
        "overseasIds": [p["id"] for p in items if p.get("scope") in ("overseas", "both")],
    }


@router.get("/platforms/connections")
async def platform_connections(scope: str = Query("all")) -> dict[str, Any]:
    """检测当前搜索档位涉及的海外平台可达性（直连或代理均可，不修改系统代理/VPN）。"""
    scope = normalize_scope(scope)
    if scope == "domestic":
        return {"results": [], "checked": 0, "scope": scope}
    target = [p for p in load_platforms() if p.get("scope") == "overseas"]
    results = await check_connections(target) if target else []
    return {"results": results, "checked": len(results), "scope": scope}


@router.get("/diagnostics")
async def diagnostics() -> dict[str, Any]:
    """自检：报告代理环境、智能路由缓存和各平台可达性。供排查网络/返回问题。"""
    proxy_env = {
        key: os.environ.get(key, "")
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "BGM_PROXY")
        if os.environ.get(key)
    }
    route_cache = [
        {"host": host, "mode": "proxy" if info["mode"] else "direct",
         "expiresIn": max(0, int(info["until"] - time.time()))}
        for host, info in net._route_cache.items()
    ]
    # 用真实 API 端点探测（根路径常返回 403/404 造成误报）
    # expect: 该端点在"网络可达"时预期的状态码集合
    targets = [
        {"name": "BeatStars 搜索", "url": "https://NMMGZJQ6QI-dsn.algolia.net/1/indexes/", "scope": "domestic", "expect": [200, 400, 403, 404]},
        {"name": "BeatStars CDN", "url": "https://content.beatstars.com/prod/track/artwork/TK18507551/avatar.jpg", "scope": "domestic", "expect": [200, 206, 403, 404]},
        {"name": "网易云音乐", "url": "https://music.163.com/api/search/get?s=test&type=1&limit=1", "scope": "domestic", "expect": [200, 400, 403]},
        {"name": "QQ音乐", "url": "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=test&format=json&n=1", "scope": "domestic", "expect": [200]},
        {"name": "酷狗音乐", "url": "https://songsearch.kugou.com/song_search_v2?keyword=test&page=1&pagesize=1", "scope": "domestic", "expect": [200]},
        {"name": "酷我音乐", "url": "https://search.kuwo.cn/r.s?all=test&ft=music&itemset=web_2013&client=kt&pn=0&rn=1&rformat=json&encoding=utf8", "scope": "domestic", "expect": [200]},
        {"name": "Pixabay API", "url": "https://pixabay.com/api/?key=invalid&q=test", "scope": "overseas", "expect": [200, 400, 401, 403]},
        {"name": "Spotify API", "url": "https://api.spotify.com/v1/search?q=test&type=track", "scope": "overseas", "expect": [200, 401, 403]},
        {"name": "SoundCloud API", "url": "https://api-v2.soundcloud.com/search/tracks?q=test&client_id=invalid&limit=1", "scope": "overseas", "expect": [200, 400, 401, 403]},
        {"name": "Openverse API", "url": "https://api.openverse.org/v1/audio/?q=test&page_size=1", "scope": "overseas", "expect": [200, 400, 401, 403]},
        {"name": "Audius API", "url": "https://api.audius.co/v1/tracks/search?query=test&app_name=BGMFinder&limit=1", "scope": "overseas", "expect": [200, 400, 403]},
        {"name": "Free Music Archive", "url": "https://freemusicarchive.org/search/?quicksearch=test", "scope": "overseas", "expect": [200, 403]},
        {"name": "Jamendo API", "url": "https://api.jamendo.com/v3.0/tracks/?format=json&limit=1&search=test", "scope": "overseas", "expect": [200, 400, 401, 403]},
        {"name": "Deezer API", "url": "https://api.deezer.com/search?q=test&limit=1", "scope": "overseas", "expect": [200, 400, 401, 403]},
        {"name": "iTunes Search", "url": "https://itunes.apple.com/search?term=test&media=music&entity=song&limit=1", "scope": "overseas", "expect": [200, 400, 403]},
        {"name": "Audio Network", "url": "https://www.audionetwork.com/search?q=music", "scope": "overseas", "expect": [200, 403]},
    ]

    async def probe(t: dict[str, Any]) -> dict[str, Any]:
        try:
            resp = await net.get(t["url"], timeout=8, headers={"User-Agent": "Mozilla/5.0"})
            status = resp.status_code
            expect = t.get("expect", [])
            # 收到 HTTP 响应即网络可达；预期状态码内为"正常/需配置"，否则标记需关注
            reachable = status in expect if expect else status < 500
            return {
                "name": t["name"], "reachable": reachable, "status": status,
                "scope": t["scope"],
                "note": "需配置密钥" if status in (400, 401, 403) and t["scope"] == "overseas" else None,
            }
        except Exception as exc:
            return {"name": t["name"], "reachable": False, "error": type(exc).__name__, "scope": t["scope"]}

    # 串行探测，避免瞬时并发过高拖慢正在进行的搜索
    probes = []
    for t in targets:
        probes.append(await probe(t))
    return {
        "proxyEnv": proxy_env,
        "systemProxy": net.system_proxy(),
        "directHosts": sorted(net.DIRECT_HOSTS),
        "routeCache": route_cache,
        "probes": probes,
    }


@router.post("/search/stream")
async def stream_search(request: Request) -> StreamingResponse:
    body = await request.json()
    keyword = str(body.get("keyword", "")).strip()
    # 关键词长度兜底：超长输入会被原样拼进各平台请求，既容易被拒也拖慢响应
    keyword = keyword[:120].strip()
    scope = body.get("scope") or ("all" if body.get("overseas") else "domestic")
    filters = _safe_filters(body.get("filters"))
    timeout = _safe_timeout(body.get("timeout", DEFAULT_TIMEOUT))
    force = bool(body.get("force", False))
    bilingual = bool(body.get("bilingual", True))
    profile = str(body.get("profile", "score"))
    score_keyword = body.get("scoreKeyword")

    async def generate():
        if not keyword:
            yield json.dumps({"type": "done", "total": 0, "hint": "请输入搜索关键词"}, ensure_ascii=False) + "\n"
            return
        async for event in search_stream(
            keyword, scope, filters, timeout, force,
            bilingual=bilingual, profile=profile, score_keyword=score_keyword,
        ):
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(
        generate(),
        media_type="application/x-ndjson; charset=utf-8",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/search/retry")
async def retry(request: Request) -> dict[str, Any]:
    body = await request.json()
    scope = body.get("scope") or ("all" if body.get("overseas") else "domestic")
    return await search_retry(
        str(body.get("keyword", "")).strip(),
        str(body.get("platform", "")),
        scope,
        _safe_filters(body.get("filters")),
        _safe_timeout(body.get("timeout", DEFAULT_TIMEOUT)),
        bilingual=bool(body.get("bilingual", True)),
        profile=str(body.get("profile", "score")),
        score_keyword=body.get("scoreKeyword"),
    )
