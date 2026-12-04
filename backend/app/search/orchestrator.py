"""搜索调度系统：并行、超时隔离、流式返回、去重、单平台重试。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
from typing import Any, AsyncIterator

from .. import database, net
from ..config import (
    CACHE_TTL,
    CREDENTIAL_ENV,
    DEFAULT_TIMEOUT,
    credentials_ready,
    load_platforms,
)
from ..translator import (
    clean_search_query,
    score_query_for,
    score_query_variants,
    translate_for_search,
)
from .adapters.base import AdapterError, UnsupportedError
from .registry import build_adapter

_STATUS_OK = {
    "active": "ok",
    "needs_config": "needs_config",
    "development": "development",
    "unavailable": "unavailable",
}

# 搜索范围三档：仅国内 / 仅海外 / 全部
SCOPE_DOMESTIC = "domestic"
SCOPE_OVERSEAS = "overseas"
SCOPE_ALL = "all"
VALID_SCOPES = (SCOPE_DOMESTIC, SCOPE_OVERSEAS, SCOPE_ALL)
# 单次聚合搜索的整体等待上限：避免某个慢平台用重试拖住全部结果。
# 首屏优先：制作曲库一返回就先推送，剩余来源继续补齐。
SEARCH_DEADLINE = 8.0
EARLY_RESULT_GATE = 1.8
EARLY_RESULT_FALLBACK = 2.6
# 首屏只等制作曲库主来源；其余制作/参考来源不能拖住第一批结果。
PRIMARY_PRODUCTION_IDS = {"audionetwork"}
PLATFORM_TIMEOUT_CAP = 6.0
VARIANT_TIMEOUT = 2.2
# 单平台重试（用户点了某条来源的「重试」）不受首屏预算约束，给足时间
RETRY_TIMEOUT_CAP = 12.0
# 翻译预算：翻译只是为了给海外平台一个英文词，不能吃掉整次搜索的时间窗。
TRANSLATION_BUDGET = 2.0

logger = logging.getLogger("uvicorn.error")


class _SearchSession:
    """一次聚合搜索的会话。

    客户端断开（用户改关键词、点停止、窗口重载）时 Starlette 不一定马上回收
    生成器，旧会话的请求会继续在后台跑；几轮之后共享连接池被全部占满，
    表现就是"怎么搜都超时、必须重启后端"。所以新搜索开始前，
    先把上一个会话的任务取消掉。
    """

    def __init__(self) -> None:
        self.tasks: set[asyncio.Task[Any]] = set()
        self.cancelled = False

    def register(self, task: asyncio.Task[Any]) -> None:
        self.tasks.add(task)
        # 完成后立即移出集合，长时间会话里不会积累已结束的任务
        task.add_done_callback(self.tasks.discard)

    def cancel(self) -> None:
        self.cancelled = True
        for task in list(self.tasks):
            task.cancel()


_active_session: _SearchSession | None = None


def normalize_scope(scope: Any = None, overseas: bool | None = None) -> str:
    """归一化搜索范围。兼容旧的 overseas:boolean 参数。

    - scope in (domestic, overseas, all) -> 原值
    - overseas=True -> all（旧语义：在基础上扩展海外）
    - overseas=False / 未提供 -> domestic
    """
    if scope in VALID_SCOPES:
        return scope
    if isinstance(scope, str) and scope in ("cn", "inland", "国内", "仅国内"):
        return SCOPE_DOMESTIC
    if isinstance(scope, str) and scope in ("global", "foreign", "海外", "仅海外"):
        return SCOPE_OVERSEAS
    return SCOPE_ALL if overseas else SCOPE_DOMESTIC


def _scope_matches(platform_scope: str, scope: str) -> bool:
    """平台范围与搜索档位是否匹配。both 平台在仅国内/仅海外/全部中都会命中。"""
    if scope == SCOPE_ALL:
        return True
    if platform_scope == "both":
        return True
    return platform_scope == scope


def resolve_platforms(
    scope: str = SCOPE_DOMESTIC,
    only: str | None = None,
    overseas: bool | None = None,
) -> list[dict[str, Any]]:
    """按搜索档位解析平台清单；重复平台（scope=both）只保留一次。"""
    scope = normalize_scope(scope, overseas)
    selected: list[dict[str, Any]] = []
    seen: set[str] = set()
    for p in load_platforms():
        pid = p.get("id")
        if not pid or pid in seen or not p.get("enabled", True):
            continue
        if only and pid != only:
            continue
        if not _scope_matches(p.get("scope", "domestic"), scope):
            continue
        seen.add(pid)
        selected.append(p)
    return selected


def _norm_title(value: str) -> str:
    return re.sub(r"[\s\W_]+", "", (value or "").lower())


# 默认搜索偏向：纯音乐 / 影视配乐 / Vlog BGM
# 正向词（命中加分），负向词（人声歌曲特征，命中减分）
_BGM_POSITIVE = (
    "instrumental", "cinematic", "soundtrack", "score", "orchestral", "ambient",
    "lofi", "lo-fi", "chill", "bgm", "background music", "theme", "ost",
    "type beat", "beat", "instrument", "piano", "strings", "epic", "dramatic",
    "纯音乐", "配乐", "轻音乐", "背景音乐", "原声", "影视", "插曲", "片头", "片尾",
    "钢琴曲", "古风", "氛围", "史诗", "无损", "伴奏",
)
_BGM_NEGATIVE = (
    "feat.", "feat ", " ft.", "vocal", "lyrics", "cover", "翻唱", "原唱",
    "演唱会", "live", "remix", "dj版", "铃声",
)
# 影视配乐模式的强正向线索：制作曲库/预告片常用描述
_SCORE_POSITIVE = (
    "cinematic", "score", "soundtrack", "trailer", "underscore", "orchestral",
    "suspense", "tension", "dramatic", "emotional", "ambient", "atmos",
    "documentary", "theme", "ost", "strings", "piano", "percussion",
    "科幻", "影视", "配乐", "原声", "预告", "片头", "片尾", "氛围", "叙事",
)
# 搜索结果来源层级：制作曲库 > Beat 素材 > 曲库 > 流媒体参考 > UGC
_ROLE_PRIORITY = {
    "production": 0,
    "beat": 1,
    "catalog": 2,
    "reference": 3,
    "ugc": 4,
}


def bgm_preference_score(track: dict[str, Any], profile: str = "score") -> float:
    """给曲目打"配乐适配分"：纯音乐/影视/Vlog 向得分高，人声歌曲得分低。

    profile=score 时强化影视配乐线索；profile=all 时保留通用 BGM 偏向。
    用于默认搜索的偏向排序，不改变关键词匹配本身。
    """
    text = " ".join(
        str(track.get(k) or "")
        for k in ("title", "artist")
    ).lower()
    extra = track.get("extra") or {}
    for key in ("genres", "tags", "album", "fromPlaylist"):
        v = extra.get(key)
        if isinstance(v, list):
            text += " " + " ".join(str(x) for x in v).lower()
        elif v:
            text += " " + str(v).lower()

    score = 0.0
    for w in _BGM_POSITIVE:
        if w in text:
            score += 2.0 if w in ("纯音乐", "配乐", "cinematic", "soundtrack", "instrumental", "bgm", "type beat") else 1.0
    for w in _BGM_NEGATIVE:
        if w in text:
            score -= 2.5
    if profile == "score":
        for w in _SCORE_POSITIVE:
            if w in text:
                score += 2.2 if w in ("cinematic", "score", "soundtrack", "trailer", "underscore", "影视", "配乐") else 1.1

    # 来自配乐歌单的曲目明显偏向配乐
    if extra.get("fromPlaylist"):
        score += 3.0
    # 有 BPM/调性信息的 Beat 天然适合 Vlog 卡点
    if track.get("bpm") and track.get("key"):
        score += 1.0
    # 时长适中（30s-5min）更适合 Vlog/影视片段配乐
    dur = track.get("duration")
    if dur and 30 <= dur <= 300:
        score += 0.5
    return score


def _apply_bgm_bias(
    items: list[dict[str, Any]],
    profile: str = "score",
    roles: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """按"来源角色 →（配乐模式下）配乐适配分"稳定排序。

    制作曲库始终优先，Beat 素材次之，曲库/流媒体参考再次，UGC 最后。
    profile=score 时同角色内再按影视配乐线索排序；all 模式保留平台原始顺序。
    """
    if len(items) <= 1:
        return items
    role_map = roles or {}

    def rank(track: dict[str, Any]) -> tuple[int, float]:
        role = role_map.get(track.get("platform"), "reference")
        score = -bgm_preference_score(track, profile) if profile == "score" else 0.0
        return (_ROLE_PRIORITY.get(role, _ROLE_PRIORITY["reference"]), score)

    return sorted(items, key=rank)


def dedupe_tracks(tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """去重：全局按 id 去重；近似去重仅在同平台内进行。

    不同平台即使标题/作者相同也是不同的来源与授权（例如同一首 "Lofi"
    在网易云是歌曲、在 BeatStars 是可购买的 Beat），不能跨平台丢弃。
    """
    seen_ids: set[str] = set()
    seen_names_per_platform: dict[str, set[str]] = {}
    out: list[dict[str, Any]] = []
    for t in tracks:
        tid = t.get("id")
        if not tid or tid in seen_ids:
            continue
        platform = t.get("platform", "")
        key = f"{_norm_title(t.get('title', ''))}|{_norm_title(t.get('artist', ''))}"
        names = seen_names_per_platform.setdefault(platform, set())
        if key in names:
            continue
        seen_ids.add(tid)
        names.add(key)
        out.append(t)
    return out


async def _run_platform(
    platform: dict[str, Any],
    keyword: str,
    filters: dict[str, Any],
    timeout: float,
    search_keyword: str | None = None,
    fusion_keyword: str | None = None,
    profile: str = "score",
    extra_keywords: list[str] | None = None,
    cap: float | None = None,
) -> dict[str, Any]:
    """搜索单个平台，捕获所有异常，保证不影响其他平台。

    search_keyword 为该平台实际使用的关键词（可能经翻译）；keyword 为用户原词。
    fusion_keyword 为融合检索的补充关键词（另一种语言），与主关键词结果合并去重。
    extra_keywords 为配乐模式下派生的高召回短查询，仅用于制作曲库/Beat 平台补量。
    """
    pid = platform.get("id", "unknown")
    name = platform.get("name", pid)
    status = platform.get("status", "unavailable")
    actual_keyword = search_keyword or keyword
    translated = actual_keyword != keyword
    extras = [k for k in (extra_keywords or []) if k and k != actual_keyword]
    keywords = [actual_keyword] + extras
    if fusion_keyword and fusion_keyword not in keywords:
        keywords.append(fusion_keyword)
    base = {
        "platform": pid, "name": name, "language": platform.get("language", "en"),
        "role": platform.get("role", "reference"),
        "status": _STATUS_OK.get(status, "unavailable"), "count": 0, "items": [],
        "keyword": keyword, "searchKeyword": actual_keyword, "translated": translated,
        "fusionKeyword": fusion_keyword,
    }

    effective_status = status
    if status == "needs_config" and credentials_ready(pid):
        effective_status = "active"  # 凭证已配置，实际调用适配器获取真实数据

    if effective_status != "active":
        reason_map = {
            "needs_config": f"需在后端配置 {', '.join(CREDENTIAL_ENV.get(pid, ('API 密钥',)))} 后即可返回真实数据",
            "development": "该平台适配器开发中，暂未接入真实数据",
            "unavailable": "该平台暂无可用公开接口或需登录/订阅，暂不可用",
        }
        base["reason"] = reason_map.get(effective_status, "暂不可用")
        return base

    # 不同角色给不同预算，两条硬约束：
    # 1) Beat 索引本身要 3–5 秒（Algolia 查询 + 试听探活），给 3 秒会次次超时，重试也治不好；
    # 2) 海外平台首次连接要经系统代理建隧道，冷启动可占 2–6 秒（见 net.CONNECT_TIMEOUT），
    #    预算过紧就会把"能返回"变成"第一次必超时、点重试才好"。
    # 中文平台走直连，通常 0.1–1.5 秒，3.2 秒足够；海外非 beat 统一放宽到 4.5 秒。
    role = platform.get("role")
    lang = platform.get("language", "en")
    if role == "beat":
        role_cap = 7.0
    elif lang == "zh":
        role_cap = 3.2
    elif role in ("catalog", "reference"):
        role_cap = 4.5
    else:
        role_cap = PLATFORM_TIMEOUT_CAP
    if cap is not None:
        role_cap = max(role_cap, cap)
    platform_timeout = min(timeout, role_cap)
    adapter = build_adapter(platform, platform_timeout)
    # 同一平台的多个检索词并发请求：主词失败重试一次，派生短词只试一次，避免串行放大延迟。
    async def run_keyword(kw: str) -> tuple[str, list[dict[str, Any]], str, str | None]:
        attempts = 2 if kw == actual_keyword else 1
        # 派生短查询只是补量：给它更短的预算，避免一个慢变体拖住整批结果。
        kw_timeout = platform_timeout if kw == actual_keyword else min(platform_timeout, VARIANT_TIMEOUT)
        last_status, last_reason = "error", None
        for attempt in range(attempts):
            try:
                items = await asyncio.wait_for(
                    adapter.search(kw, filters), timeout=kw_timeout
                )
                kw_items = items or []
                for it in kw_items:
                    it["searchKeyword"] = kw
                    it["translatedQuery"] = (kw != keyword) and (kw not in extras)
                    it["searchVariant"] = kw in extras
                return kw, kw_items, "ok", None
            except asyncio.TimeoutError:
                last_status, last_reason = "timeout", f"超过 {kw_timeout:.1f} 秒未响应，可单独重试"
                break  # 超时不重试：重试只会把失败等待翻倍
            except UnsupportedError as exc:
                return kw, [], "unsupported", str(exc)
            except AdapterError as exc:
                last_status, last_reason = "error", str(exc)
            except Exception as exc:
                last_status, last_reason = "error", f"未知错误: {type(exc).__name__}: {exc}"
            if attempt + 1 < attempts:
                await asyncio.sleep(0.2)  # 短暂退避后重试
        return kw, [], last_status, last_reason

    results = await asyncio.gather(*(run_keyword(kw) for kw in keywords))
    all_items: list[dict[str, Any]] = []
    seen: set[str] = set()
    ok_items = 0
    for _kw, kw_items, kw_status, _kw_reason in results:
        if kw_status == "ok":
            ok_items += len(kw_items)
        for it in kw_items:
            if it.get("id") not in seen:
                seen.add(it.get("id"))
                all_items.append(it)
    timeouts = [r for _kw, _i, s, r in results if s == "timeout"]
    errors = [r for _kw, _i, s, r in results if s == "error"]
    unsupported = [r for _kw, _i, s, r in results if s == "unsupported"]
    # 没有拿到任何结果时，以「主查询」的状态为准：派生短查询只是补量，
    # 它超时不能说明平台不可用，主查询超时也不能被它"成功返回 0 条"掩盖。
    main_status = results[0][2] if results else "ok"
    main_reason = results[0][3] if results else None
    if ok_items:
        base["status"], base["reason"] = "ok", None
    elif main_status == "timeout":
        base["status"] = "timeout"
        base["reason"] = main_reason or (timeouts[0] if timeouts else None) \
            or f"超过 {platform_timeout:.1f} 秒未响应，可单独重试"
    elif main_status == "unsupported":
        base["status"] = "unsupported"
        base["reason"] = main_reason or (unsupported[0] if unsupported else "该平台不支持当前检索")
    elif main_status == "error":
        base["status"] = "error"
        base["reason"] = main_reason or (errors[0] if errors else "请求失败")
    else:
        # 主查询正常返回、但确实没有匹配结果
        base["status"], base["reason"] = "ok", None
    base["count"] = len(all_items)
    # 默认搜索偏向：纯音乐/影视/Vlog 优先（在平台内排序，流式批次即有序）
    base["items"] = _apply_bgm_bias(all_items, profile=profile)
    return base


def _search_cache_key(
    keyword: str,
    scope: str,
    filters: dict[str, Any],
    profile: str = "score",
    score_keyword: str | None = None,
    platform_ids: list[str] | None = None,
) -> str:
    # 需凭证平台（Jamendo/Pixabay 等）在未配置时返回 0 条且不算失败平台，
    # 若只按平台 ID 做 key，配好密钥后 10 分钟内仍会命中"无结果"的旧缓存。
    # 把各平台的凭证就绪布尔状态纳入指纹（只放 true/false，不放密钥值本身），
    # 凭证状态一变，旧缓存自然失效。
    cred_ready = {
        pid: bool(credentials_ready(pid)) for pid in CREDENTIAL_ENV
    }
    raw = json.dumps(
        {"v": 13, "q": keyword, "s": scope, "f": filters,
         "p": profile, "sq": score_keyword or "",
         # 平台启用状态变化（例如新配置了 Jamendo）后，旧缓存不应继续命中
         "pl": sorted(platform_ids or []),
         "cr": cred_ready},
        ensure_ascii=False, sort_keys=True,
    )
    return "search:" + hashlib.sha1(raw.encode("utf-8")).hexdigest()


async def search_stream(
    keyword: str,
    scope: str = SCOPE_DOMESTIC,
    filters: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    force: bool = False,
    overseas: bool | None = None,
    bilingual: bool = True,
    profile: str = "score",
    score_keyword: str | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """流式搜索：每个平台独立任务，先返回先推送。

    bilingual=True 时，按平台语言把关键词翻译成对应语言：
    中文平台（网易云/抖音）用中文词，英文平台（BeatStars 等）用英文词，实现中英融合检索。
    profile=score 时用影视配乐偏向排序，并允许 score_keyword 指定制作曲库的英文检索词。
    """
    filters = filters or {}
    scope = normalize_scope(scope, overseas)
    profile = profile if profile in ("score", "all") else "score"
    score_keyword = (score_keyword or "").strip() or None
    if profile == "score" and not score_keyword:
        score_keyword = score_query_for(keyword)
    score_variants: list[str] = []
    if profile == "score":
        source = score_keyword or (keyword if re.fullmatch(r"[A-Za-z0-9 '\-]+", keyword) else None)
        score_variants = score_query_variants(source)
    requested_at = time.time()   # 端到端计时（含翻译），用于界面上的"用时"
    platforms = resolve_platforms(scope)

    # 新搜索一进来就取消上一个会话：客户端断开后旧请求可能还在网里跑，
    # 不取消的话共享连接池会被旧任务占满，新的搜索只能排队到全平台超时。
    global _active_session
    if _active_session is not None:
        _active_session.cancel()
    session = _SearchSession()
    _active_session = session

    # 双语翻译：一次搜索只翻译一次（模块内已做并发去重与缓存）。
    # 配乐模式已有本地词典产出的英文检索词（或本身就是英文）时直接跳过在线翻译，
    # 避免为了一个 UI 提示额外等待 1–2 秒；只有确实需要跨语言时才请求。
    translation: dict[str, Any] = {"text": None, "source": None, "target": None,
                                   "method": "none", "provider": "none"}
    keyword_source = "zh" if re.search(r"[\u4e00-\u9fff]", keyword) else "en"
    fast_score_path = profile == "score" and (bool(score_keyword) or keyword_source == "en")
    if fast_score_path:
        translation = {
            "text": None, "source": keyword_source, "target": None,
            "method": "dictionary" if score_keyword else "none",
            "provider": "dictionary" if score_keyword else "none",
            "keepOriginal": False,
        }
    elif bilingual and platforms:
        try:
            # 翻译最多占 2 秒。它只是给海外平台一个英文检索词，
            # 绝不能把整次搜索的 8 秒窗口吃掉——否则翻译一慢，海外平台整片超时。
            translation = await asyncio.wait_for(
                translate_for_search(keyword), timeout=TRANSLATION_BUDGET
            )
        except Exception:
            pass  # 翻译失败/超时不影响搜索

    # 平台任务的预算从翻译之后开始计算：翻译慢不该记在平台头上。
    started = time.time()
    translated_text = translation.get("text")
    keep_original = translation.get("keepOriginal", False)
    # 中文平台：音乐术语场景保留英文原词（中文用户也用英文搜 lofi/beat）
    zh_kw = keyword if translation.get("source") == "zh" else (
        keyword if keep_original else
        (translated_text if translation.get("target") == "zh" else keyword)
    )
    en_kw = score_keyword if (profile == "score" and score_keyword) else (
        keyword if translation.get("source") == "en" else (
        translated_text if translation.get("target") == "en" else keyword
        )
    )
    if en_kw and not re.search(r"[\u4e00-\u9fff]", en_kw):
        en_kw = clean_search_query(en_kw)
    # 融合检索：英文输入时中文平台主用译文，补充英文原词再搜一次（中文平台也有大量英文曲名）
    fusion_zh_kw = None
    if (bilingual and translated_text and not keep_original
            and translation.get("source") == "en" and translation.get("target") == "zh"):
        fusion_zh_kw = keyword

    # 海外平台再补一条短查询：完整译句在目录型 API 上召回通常低于关键词组合，
    # 例如 “Intense chase scene with electronic soundtrack” → “intense soundtrack”。
    # 只在主查询之外加一条，避免同一平台被多条变体拖慢。
    recall_variants = score_variants
    if not recall_variants and en_kw:
        recall_variants = score_query_variants(en_kw)

    yield {
        "type": "start", "keyword": keyword, "scope": scope,
        "bilingual": bilingual, "profile": profile,
        "scoreQuery": score_keyword if profile == "score" else None,
        "translation": {
            "source": translation.get("source"),
            "target": translation.get("target"),
            "text": translated_text,
            "method": translation.get("method"),
            "provider": translation.get("provider"),
            "keepOriginal": keep_original,
            "fusionKeyword": fusion_zh_kw,
        },
        "platforms": [
            {"id": p["id"], "name": p.get("name", p["id"]),
             "status": p.get("status"), "language": p.get("language", "en"),
             "role": p.get("role", "reference")}
            for p in platforms
        ],
    }

    if not platforms:
        if _active_session is session:
            _active_session = None
        yield {"type": "done", "total": 0, "tookMs": int((time.time() - started) * 1000),
               "hint": "当前搜索范围内没有可用来源：可切换搜索范围。"}
        return

    cache_key = _search_cache_key(keyword, scope, {**filters, "_bilingual": bilingual},
                                   profile=profile, score_keyword=score_keyword,
                                   platform_ids=[p["id"] for p in platforms])
    if not force:
        cached = await database.cache_get(cache_key, CACHE_TTL)
        if cached is not None:
            # 缓存命中也要更新搜索历史：否则重新搜索一个旧关键词时，它不会回到历史顶部
            await database.add_history(keyword)
            if _active_session is session:
                _active_session = None
            yield {"type": "cache", "platform": "cache", "name": "本地缓存", "count": len(cached),
                   "status": "ok", "items": cached}
            yield {"type": "done", "total": len(cached), "tookMs": int((time.time() - started) * 1000)}
            return
        await database.cache_clear_expired(CACHE_TTL)

    tasks: list[asyncio.Task] = []
    task_meta: dict[asyncio.Task, dict[str, Any]] = {}
    for p in platforms:
        plat_lang = p.get("language", "en")
        sk = zh_kw if plat_lang == "zh" else en_kw
        extra_kw = fusion_zh_kw if plat_lang == "zh" else None
        recall_queries = []
        if plat_lang != "zh" and sk:
            # 目录型/参考型 API 对长句的召回几乎为零：实测 "rainy night ambient suspense piano"
            # 在 deezer/openverse/audius/fma 全是 0 条，而 "rainy piano"/"suspense piano" 有 5–40 条。
            # 4 个词以上改用最短变体做主查询，长句只留给制作曲库做精确补充。
            primary = sk
            if len(sk.split()) >= 4:
                shorts = [v for v in recall_variants if v and len(v.split()) <= 3]
                if shorts:
                    primary = shorts[-1]
            if primary != sk:
                # 制作曲库（Audio Network）保留长句做精确补充，其余平台只发短查询，减少并发。
                recall_queries = [sk] if p.get("role") == "production" else []
            elif p.get("role") == "beat":
                # Beat 索引同样对长句零召回，补一条最短变体；与主查询并发，不额外占时间。
                recall_queries = recall_variants[-1:]
            else:
                # 海外平台主查询之外补一条派生短查询提升召回；中文平台仍走 fusion 原词。
                # 并发多条变体会让同一平台被最慢请求拖住，直接推高首屏时间，因此只补一条。
                recall_queries = recall_variants[1:2]
            sk = primary
        task = asyncio.create_task(
            _run_platform(p, keyword, filters, timeout, sk, extra_kw,
                          profile=profile, extra_keywords=recall_queries)
        )
        tasks.append(task)
        session.register(task)
        task_meta[task] = p

    # 制作曲库一返回就推送首屏；其余来源继续补齐，最终再按完整排序校对一次。
    # 这样用户先看到可用配乐，而不是等最慢的参考平台一起返回。
    role_map = {p["id"]: p.get("role", "reference") for p in platforms}
    completed: list[dict[str, Any]] = []
    early_items: list[dict[str, Any]] = []
    early_sent = False
    had_timeout = False

    def task_result(task: asyncio.Task) -> dict[str, Any]:
        try:
            return task.result()
        except asyncio.CancelledError:
            # 上一个会话被新搜索取消：安静收尾，不当作错误上报
            p = task_meta[task]
            return {
                "platform": p["id"], "name": p.get("name", p["id"]),
                "language": p.get("language", "en"),
                "role": p.get("role", "reference"), "status": "cancelled",
                "reason": "已被新的搜索取代", "count": 0, "items": [],
            }
        except Exception as exc:
            p = task_meta[task]
            return {
                "platform": p["id"], "name": p.get("name", p["id"]),
                "language": p.get("language", "en"),
                "role": p.get("role", "reference"), "status": "error",
                "reason": f"未知错误: {type(exc).__name__}: {exc}", "count": 0, "items": [],
            }

    def take_early(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
        items = dedupe_tracks([
            item
            for result in results
            for item in result.get("items", [])
        ])
        return _apply_bgm_bias(items, profile=profile, roles=role_map) if items else []

    pending = set(tasks)
    primary_tasks = [
        task for task in tasks
        if task_meta[task].get("role") == "production"
        and task_meta[task].get("id") in PRIMARY_PRODUCTION_IDS
    ]

    def early_batch() -> list[dict[str, Any]] | None:
        """判断是否可以推送首屏批次；不等待所有制作来源。

        只要制作曲库主来源（Audio Network）已返回，就立即推送；
        主来源无结果或不在当前范围时，等 gate 后再用现有结果兜底；
        一直没有制作结果时，最多等到 fallback，避免首屏空白。
        """
        nonlocal early_items, early_sent
        if early_sent:
            return None
        elapsed = time.time() - started
        has_production = any(
            r.get("role") == "production" and r.get("items") for r in completed
        )
        if primary_tasks:
            primary_ready = not any(not task.done() for task in primary_tasks)
        else:
            primary_ready = not any(
                task_meta[t].get("role") == "production" for t in pending
            )
        ready = False
        if has_production:
            # 主制作来源还在检索时，宁可多等一会儿，也不要用零散参考结果
            # 抢先占住首屏；到 fallback 仍无主来源时再兜底。
            ready = primary_ready or elapsed >= EARLY_RESULT_FALLBACK
        elif primary_ready:
            ready = elapsed >= EARLY_RESULT_GATE
        else:
            ready = elapsed >= EARLY_RESULT_FALLBACK
        if not ready:
            return None
        batch = take_early(completed)
        if not batch:
            return None
        early_items = batch
        early_sent = True
        return batch

    try:
        while pending:
            remaining = SEARCH_DEADLINE - (time.time() - started)
            if remaining <= 0:
                break
            # 不能只等“下一个平台完成”：慢来源会让 gate 一直无法触发。
            # 每 0.25 秒醒来检查一次，确保首屏按时推送。
            finished, _ = await asyncio.wait(
                pending, timeout=min(remaining, 0.25), return_when=asyncio.FIRST_COMPLETED
            )
            if not finished:
                batch = early_batch()
                if batch:
                    yield {"type": "results", "early": True, "items": batch}
                continue
            for task in finished:
                pending.discard(task)
                result = task_result(task)
                completed.append(result)
                yield {"type": "platform", **{k: v for k, v in result.items() if k != "items"}}

            batch = early_batch()
            if batch:
                yield {"type": "results", "early": True, "items": batch}

        for task in pending:
            p = task_meta[task]
            if task.done() and not task.cancelled():
                result = task_result(task)
                completed.append(result)
                yield {"type": "platform", **{k: v for k, v in result.items() if k != "items"}}
                continue
            had_timeout = True
            task.cancel()
            yield {
                "type": "platform", "platform": p["id"], "name": p.get("name", p["id"]),
                "language": p.get("language", "en"),
                "role": p.get("role", "reference"), "status": "timeout",
                "reason": f"整体搜索超过 {SEARCH_DEADLINE:.0f} 秒已跳过，可单独重试",
                "count": 0,
            }
    finally:
        # 客户端中断（用户改关键词/取消搜索）时取消尚未完成的平台任务。
        # 否则这些任务会继续在后台请求网络，连续多次搜索后残留任务会占满代理通道，
        # 表现为搜索越来越慢、播放也抢不到带宽。
        leftovers = [t for t in tasks if not t.done()]
        for t in leftovers:
            t.cancel()
        if leftovers:
            await asyncio.gather(*leftovers, return_exceptions=True)
        if _active_session is session:
            _active_session = None

    # 本次会话已被新搜索取消：任务已在 finally 中清理完毕，不能再写历史、
    # 去重发结果。但绝不能裸 return——流式响应必须在关闭前发出 done 帧，
    # 否则 Starlette 报 "ASGI callable returned without completing response"，
    # 前端会看到不完整的流并提示"搜索服务中断"（来回切换范围时尤其明显）。
    # 发一个带取消标记的 done：前端用 epoch 校验丢弃它，不会污染新搜索。
    if session.cancelled:
        yield {
            "type": "done", "total": 0,
            "tookMs": int((time.time() - requested_at) * 1000),
            "partial": False, "cancelled": True,
            "hint": "本次搜索已被更新的搜索取代。",
        }
        return

    collected: list[dict[str, Any]] = []
    for result in completed:
        items = result.get("items", [])
        if items:
            await database.upsert_tracks(items)
            collected.extend(items)

    # 先去重，再按"来源角色 → 配乐偏向"全局排序；制作曲库始终进入首屏。
    final = dedupe_tracks(collected)
    final = _apply_bgm_bias(final, profile=profile, roles=role_map)

    if early_sent:
        prefix = [t.get("id") for t in early_items]
        if [t.get("id") for t in final[:len(prefix)]] == prefix:
            rest = final[len(prefix):]
            if rest:
                yield {"type": "results", "items": rest}
        else:
            # 补入的新制作曲库改变了首屏顺序：整表替换，避免旧顺序误导。
            yield {"type": "results", "replace": True, "items": final}
    else:
        yield {"type": "results", "items": final}

    # 只有"所有平台都正常返回"才写缓存。任一平台超时/失败都说明这是半截结果，
    # 写进去会让同一个关键词在 10 分钟内一直缺平台、少结果，用户还以为真的没有。
    failed_platforms = [
        r.get("platform") for r in completed
        if r.get("status") in ("timeout", "error")
    ]
    cacheable = not had_timeout and not failed_platforms and not session.cancelled
    if cacheable:
        await database.cache_set(cache_key, final)
    await database.add_history(keyword)
    took = int((time.time() - requested_at) * 1000)
    timed_out = [r.get("platform") for r in completed if r.get("status") == "timeout" and r.get("platform")]
    logger.info(
        "搜索完成 keyword=%s scope=%s total=%d 用时=%dms 超时=%s 失败=%s%s",
        keyword, scope, len(final), took, ",".join(timed_out) or "-",
        ",".join(p for p in failed_platforms if p) or "-",
        "" if cacheable else "（结果不完整，未写缓存）",
    )
    if session.cancelled:
        hint = "本次搜索已被更新的搜索取代（同一时间只保留一路搜索）。"
    elif had_timeout:
        hint = "部分来源超过整体等待上限，已在来源条标记超时，可单独重试。"
    elif not final and failed_platforms:
        hint = (f"{len(failed_platforms)} 个来源请求失败或超时（网络原因），"
                "不是没有匹配结果；可在来源条点击对应来源的刷新按钮重试。")
    else:
        hint = ""
    yield {
        "type": "done", "total": len(final), "tookMs": took,
        "partial": bool(had_timeout or failed_platforms),
        "hint": hint,
    }


async def search_retry(
    keyword: str,
    platform_id: str,
    scope: str = SCOPE_DOMESTIC,
    filters: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    overseas: bool | None = None,
    bilingual: bool = True,
    profile: str = "score",
    score_keyword: str | None = None,
) -> dict[str, Any]:
    """单平台单独重试。"""
    platforms = resolve_platforms(scope, only=platform_id, overseas=overseas)
    if not platforms:
        return {"platform": platform_id, "status": "skipped",
                "reason": "当前模式/范围内未启用该平台", "items": []}
    profile = profile if profile in ("score", "all") else "score"
    score_keyword = (score_keyword or "").strip() or None
    if profile == "score" and not score_keyword:
        score_keyword = score_query_for(keyword)
    recall_queries: list[str] = []
    source = score_keyword or (keyword if re.fullmatch(r"[A-Za-z0-9 '\-]+", keyword) else None)
    variants = score_query_variants(source)
    if variants and platforms[0].get("language", "en") != "zh":
        recall_queries = variants[1:2]
    sk = keyword
    plat_lang = platforms[0].get("language", "en")
    if profile == "score" and score_keyword and plat_lang != "zh":
        sk = score_keyword
    elif bilingual:
        try:
            tr = await translate_for_search(keyword)
            if tr.get("text") and tr.get("source") != plat_lang:
                sk = tr["text"]
        except Exception:
            pass
    if plat_lang != "zh" and sk and not re.search(r"[\u4e00-\u9fff]", sk):
        sk = clean_search_query(sk)
        variants = score_query_variants(sk)
        # 与主搜索保持一致：长句在目录型 API 上几乎零召回，改用最短变体重试，
        # 否则会出现"主搜索有结果、点重试反而 0 条"。
        if len(sk.split()) >= 4:
            shorts = [v for v in variants if v and len(v.split()) <= 3]
            if shorts:
                sk = shorts[-1]
                recall_queries = []
        elif not recall_queries:
            recall_queries = variants[1:2]
    result = await _run_platform(platforms[0], keyword, filters or {}, timeout, sk,
                                 profile=profile, extra_keywords=recall_queries,
                                 cap=min(timeout, RETRY_TIMEOUT_CAP))
    items = result.pop("items", [])
    if items:
        await database.upsert_tracks(items)
    result["items"] = items
    return result


async def check_connections(platforms: list[dict[str, Any]], timeout: float = 4.0) -> list[dict[str, Any]]:
    """检测平台域名可达性（海外档位开启时调用），直连或代理均可，不修改系统代理。"""
    async def check(p: dict[str, Any]) -> dict[str, Any]:
        # 优先用专用 API 端点探测（首页常不通但 API 可达，如 Spotify）
        url = p.get("probeUrl") or p.get("homeUrl", "")
        if not url:
            return {"id": p["id"], "reachable": False, "status": "no-url"}
        try:
            resp = await net.get(url, timeout=timeout, headers={"User-Agent": "Mozilla/5.0"})
            # 收到 HTTP 响应即视为网络可达（含 4xx，说明服务器有响应）
            return {"id": p["id"], "reachable": resp.status_code < 500,
                    "httpStatus": resp.status_code}
        except Exception as exc:
            return {"id": p["id"], "reachable": False, "error": type(exc).__name__}

    return await asyncio.gather(*(check(p) for p in platforms))
