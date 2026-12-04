"""中英双向翻译模块 — 用于双语搜索融合。

设计原则：
- 主用 Google 公开翻译端点（无需密钥，翻译质量明显优于通用免费接口）；
  失败时降级到 MyMemory，再失败才使用内置音乐术语词典。
- 结果缓存在进程内，避免重复请求与额度消耗。
- 翻译失败绝不阻塞搜索：返回空表示"无需翻译/翻译失败"，搜索照常用原词进行。
- 不绕过任何登录或付费限制。
"""
from __future__ import annotations

import asyncio
import html
import re
import time
import urllib.parse
from functools import lru_cache
from typing import Any

from . import net

GOOGLE_API = "https://translate.googleapis.com/translate_a/single"
MYMEMORY_API = "https://api.mymemory.translated.net/get"

# 音乐场景常用词兜底词典（翻译接口失败时使用）
ZH_EN = {
    "轻音乐": "light music", "治愈": "healing", "治愈系": "healing",
    "伴奏": "instrumental", "beat": "beat", "说唱": "rap", "嘻哈": "hip hop",
    "电子": "electronic", "古典": "classical", "爵士": "jazz", "摇滚": "rock",
    "民谣": "folk", "钢琴": "piano", "吉他": "guitar", "弦乐": "strings",
    "鼓点": "drum beat", "氛围": "ambient", "史诗": "epic", "悲伤": "sad",
    "欢快": "upbeat", "放松": "relaxing", "专注": "focus", "睡眠": "sleep",
    "背景音乐": "background music", "音效": "sound effect", "卡点": "beat drop",
    "影视配乐": "cinematic score", "电影配乐": "film score", "配乐": "score",
    "预告片": "trailer music", "片头": "opening title", "片尾": "end credits",
    "悬疑": "suspense", "紧张": "tension", "追逐": "chase",
    "大场面": "epic cinematic", "温情": "emotional warm", "回忆": "nostalgic",
    "雨夜": "rainy night ambient", "留白": "spacious ambient",
    "恐怖": "horror", "惊悚": "thriller tension", "纪录片": "documentary underscore",
    "旁白": "narration underscore", "铺底": "underscore",
    "赛博": "cyberpunk synth", "科幻": "sci-fi cinematic",
    "管弦": "orchestral", "大提琴": "cello", "合成器": "synth", "打击乐": "percussion",
    "动作": "action", "喜剧": "comedy", "爱情": "romantic",
}

# 影视配乐场景词 → 制作曲库常见英文检索词
# 用于中文创作描述（如“雨夜 悬疑 钢琴”）在英文平台上的定向检索。
SCORE_TERMS: tuple[tuple[str, str], ...] = (
    # 类型 / 片种
    ("影视配乐", "cinematic score"), ("电影配乐", "film score"), ("预告片", "trailer"),
    ("预告", "trailer"), ("片花", "trailer"), ("纪录片", "documentary underscore"),
    ("旁白", "narration underscore"),
    ("叙事片", "narrative film"), ("剧情片", "drama film"), ("文艺片", "arthouse film"),
    ("商业片", "blockbuster"), ("短片", "short film"), ("广告片", "commercial"),
    ("宣传片", "promo video"), ("动画", "animation"), ("游戏", "game"),
    ("开场", "intro"), ("片头", "intro"), ("片尾", "credits"), ("转场", "transition"),
    ("蒙太奇", "montage"), ("慢镜头", "slow motion"), ("特写", "close-up"),
    ("远景", "wide shot"), ("航拍", "aerial"),
    ("独白", "monologue underscore"), ("对话", "dialogue underscore"),
    # 情绪 / 氛围
    ("大场面", "epic cinematic"), ("史诗感", "epic cinematic"), ("史诗", "epic"),
    ("雨夜", "rainy night ambient"), ("雨声", "rain ambient"),
    ("悬疑", "suspense"), ("悬疑感", "suspense"), ("紧张感", "tension"),
    ("紧张", "tension"), ("压迫感", "dark tension"), ("压抑", "dark tension"),
    ("追逐", "chase"), ("追击", "chase"), ("打斗", "action percussion"),
    ("战斗", "battle"), ("战争", "war epic"), ("战场", "battlefield"),
    ("恐怖", "horror"), ("惊悚", "thriller"), ("反转", "dramatic reveal"),
    ("温情", "emotional"), ("温柔", "tender emotional"), ("温暖", "warm emotional"),
    ("感动", "emotional"), ("催泪", "emotional tearjerker"), ("治愈", "healing"),
    ("回忆", "nostalgic"), ("怀旧", "nostalgic"), ("思念", "longing emotional"),
    ("孤独", "lonely ambient"), ("忧郁", "melancholic"), ("悲伤", "sad emotional"),
    ("悲壮", "tragic epic"), ("绝望", "despair"), ("喜悦", "joyful"),
    ("欢快", "upbeat"), ("轻松", "lighthearted"), ("幽默", "quirky comedy"),
    ("热血", "heroic epic"), ("希望", "hopeful"),
    ("愤怒", "angry"), ("恐惧", "fear"), ("庄严", "majestic"),
    ("神圣", "sacred choir"), ("空灵", "ethereal ambient"), ("梦幻", "dreamy"),
    ("神秘", "mysterious"), ("怪诞", "quirky"), ("荒诞", "absurd"),
    ("冷峻", "cold tension"), ("唯美", "beautiful cinematic"),
    ("留白", "spacious ambient"), ("铺底", "underscore"),
    ("赛博", "cyberpunk"), ("赛博朋克", "cyberpunk"), ("科幻", "sci-fi"),
    ("末日", "post-apocalyptic"), ("太空", "space ambient"),
    ("城市", "urban"), ("夜景", "night city"), ("夜晚", "night"),
    ("清晨", "morning"), ("黄昏", "sunset"), ("森林", "forest ambient"),
    ("海边", "ocean"), ("海浪", "ocean waves"), ("沙漠", "desert"),
    ("雪山", "snow mountain"), ("风声", "wind ambient"),
    # 乐器 / 音色
    ("钢琴", "piano"), ("小提琴", "violin"), ("中提琴", "viola"),
    ("大提琴", "cello"), ("低音提琴", "double bass"), ("弦乐", "strings"),
    ("管弦", "orchestral"), ("管乐", "winds"), ("铜管", "brass"),
    ("木管", "woodwinds"), ("吉他", "guitar"), ("电吉他", "electric guitar"),
    ("贝斯", "bass"), ("打击乐", "percussion"),
    ("合成器", "synth"), ("电子琴", "keyboard"), ("手风琴", "accordion"),
    ("竖琴", "harp"), ("长笛", "flute"), ("单簧管", "clarinet"),
    ("萨克斯", "saxophone"), ("小号", "trumpet"), ("长号", "trombone"),
    ("定音鼓", "timpani"), ("钟琴", "glockenspiel"), ("马林巴", "marimba"),
    ("口琴", "harmonica"), ("尤克里里", "ukulele"), ("班卓琴", "banjo"),
    ("古筝", "guzheng"), ("二胡", "erhu"), ("琵琶", "pipa"),
    ("笛子", "dizi flute"), ("箫", "xiao flute"), ("尺八", "shakuhachi"),
    ("三味线", "shamisen"), ("西塔琴", "sitar"), ("太鼓", "taiko"),
    ("手碟", "handpan"), ("合唱", "choir"), ("童声", "children choir"),
    ("口哨", "whistling"), ("低频", "sub bass"), ("心跳", "heartbeat percussion"),
    ("钟表", "clock tick tension"),
    # 风格 / 节奏
    ("电子", "electronic"), ("氛围", "ambient"), ("极简", "minimal"),
    ("后摇", "post-rock"), ("爵士", "jazz"), ("古典", "classical"),
    ("民谣", "folk"), ("摇滚", "rock"), ("嘻哈", "hip hop"), ("说唱", "rap"),
    ("放克", "funk"), ("灵魂", "soul"), ("蓝调", "blues"), ("乡村", "country"),
    ("拉丁", "latin"), ("世界音乐", "world music"), ("中国风", "chinese style"),
    ("古风", "guofeng"), ("国风", "chinese traditional"), ("日式", "japanese"),
    ("韩式", "korean"), ("中东", "middle eastern"), ("印度", "indian"),
    ("非洲", "african"), ("慢速", "slow"), ("中速", "mid-tempo"),
    ("快速", "fast"), ("渐强", "build-up"), ("渐弱", "fade out"),
    ("循环", "loop"), ("高潮", "climax"), ("铺垫", "build"),
    ("电影感", "cinematic"), ("史诗感", "epic cinematic"),
    # 通用
    ("配乐", "score"), ("电影", "cinematic"), ("影视", "cinematic"),
    ("轻音乐", "light music"), ("背景音乐", "background music"),
    ("纯音乐", "instrumental"), ("原声", "soundtrack"), ("主题曲", "theme"),
)

# 把 SCORE_TERMS 并入兜底词典，保证在线翻译失败时场景词也能翻出来
for _zh, _en in SCORE_TERMS:
    ZH_EN.setdefault(_zh, _en)

_SCORE_SUFFIX = ("cinematic", "score", "trailer", "underscore", "ambient")


def score_query_for(text: str) -> str | None:
    """把中文画面/情绪描述扩展成适合制作曲库的英文检索词。

    仅作用于英文平台；中文平台仍保留用户原词，避免国内曲库召回变差。
    没有识别到影视/情绪场景词时返回 None，交回普通翻译流程。
    """
    raw = (text or "").strip()
    if not raw:
        return None
    remaining = raw
    terms: list[str] = []
    matched_scene = False
    for zh, en in sorted(SCORE_TERMS, key=lambda item: len(item[0]), reverse=True):
        if zh in remaining:
            remaining = remaining.replace(zh, " ")
            matched_scene = True
            if en not in terms:
                terms.append(en)
    if not matched_scene:
        return None
    # 保留用户输入的英文/数字线索（例如 lofi、80s、30s）
    for token in re.findall(r"[A-Za-z][A-Za-z0-9\-]{1,24}", raw):
        low = token.lower()
        if low not in {t.lower() for t in terms}:
            terms.append(low)
    if not terms:
        return None
    # 按单词级去重，避免“史诗 + 大场面”生成 epic cinematic epic 这类重复词
    tokens = list(dict.fromkeys(
        token.lower()
        for term in terms
        for token in term.split()
        if token.strip()
    ))
    if not any(word in tokens for word in _SCORE_SUFFIX):
        tokens.append("cinematic")
        tokens.append("score")
    out: list[str] = []
    for token in tokens:
        if not out or len(" ".join(out + [token])) <= 96:
            out.append(token)
    return " ".join(out)


# 制作曲库对多词查询普遍按"全部命中"处理，长查询会急剧降低召回。
# 在完整配乐检索词之外，再派生「情绪+乐器」和「场景/氛围前三词」两个短查询。
_SCORE_EMOTIONS = {
    "suspense", "tension", "dramatic", "emotional", "epic", "horror", "thriller",
    "action", "comedy", "romantic", "sad", "dark", "uplifting", "joyful",
    "quirky", "lighthearted", "heroic", "lonely", "longing", "nostalgic",
    "cinematic", "investigation", "chase", "intense", "mysterious", "dreamy",
}
_SCORE_INSTRUMENTS = {
    "piano", "strings", "cello", "synth", "synthesizer", "percussion", "guitar",
    "violin", "orchestral", "heartbeat", "electronic", "brass", "drums",
}
_SCORE_GENERIC = {"cinematic", "score", "trailer", "underscore", "music", "soundtrack"}
_QUERY_NOISE = {
    "a", "an", "the", "and", "with", "of", "for", "to", "in", "on", "at",
    "from", "by", "or", "scene", "scenes", "second", "seconds", "sec", "secs",
    "minute", "minutes", "min", "mins", "bpm",
}


def clean_search_query(text: str) -> str:
    """清理英文检索句：去掉时长词和虚词，避免海外平台按整句匹配导致 0 结果。"""
    raw = (text or "").strip()
    if not raw:
        return raw
    out = re.sub(r"\b\d+\s*(?:seconds?|secs?|minutes?|mins?)\b", " ", raw, flags=re.I)
    # 1–59s 视为时长；80s/90s 这类年代词保留
    out = re.sub(r"\b(?:[1-9]|[1-5]\d)\s*s\b", " ", out, flags=re.I)
    tokens = [t for t in re.split(r"\s+", out) if t]
    cleaned = [t for t in tokens if t.lower() not in _QUERY_NOISE and not t.isdigit()]
    result = " ".join(cleaned).strip()
    return result or raw


def score_query_variants(text: str | None) -> list[str]:
    """从完整配乐检索词派生高召回短查询，供制作曲库/Beat 平台补充检索。

    返回顺序：完整词、两词紧凑词、情绪+乐器。最多 3 条，去重。
    紧凑词用于 Audio Network 这类“长句召回低、短词召回高”的曲库：
    例如 quirky lighthearted comedy score -> quirky comedy（20 条，约 1.2 秒）。
    """
    raw = clean_search_query(text or "").lower()
    if not raw:
        return []
    tokens = [t for t in re.split(r"[^a-z0-9\-]+", raw) if t]
    if len(tokens) < 3:
        return []
    variants = [" ".join(tokens)]

    content = [
        t for t in tokens
        if t not in _SCORE_GENERIC and t not in _QUERY_NOISE and not t.isdigit()
    ]
    if len(content) >= 2:
        compact = f"{content[0]} {content[-1]}" if len(content) >= 3 else " ".join(content[:2])
        if compact not in variants:
            variants.append(compact)

    emotion = next((t for t in tokens if t in _SCORE_EMOTIONS), None)
    instrument = next((t for t in tokens if t in _SCORE_INSTRUMENTS), None)
    if emotion and instrument and emotion != instrument:
        pair = f"{emotion} {instrument}"
        if pair not in variants:
            variants.append(pair)

    return variants[:3]


# 音乐领域常见英文术语：中文用户也习惯用英文原词搜索，翻译反而降低召回
MUSIC_TERMS = {
    "lofi", "lo-fi", "beat", "beats", "hip", "hop", "hiphop", "hip-hop",
    "rap", "trap", "edm", "ambient", "chill", "jazz", "rock", "metal",
    "piano", "guitar", "bass", "drum", "drums", "synth", "house", "techno",
    "dubstep", "phonk", "rnb", "r&b", "pop", "funk", "soul", "classical",
    "orchestral", "cinematic", "epic", "remix", "cover", "instrumental",
    "acoustic", "mellow", "bpm", "type", "freestyle", "boom", "bap",
    "score", "soundtrack", "trailer", "underscore", "suspense", "tension",
    "strings", "percussion", "sci-fi", "cyberpunk", "documentary", "ost",
    "theme",
}

_cache: dict[str, dict[str, Any]] = {}
_inflight: dict[str, asyncio.Task] = {}


def music_term_ratio(text: str) -> float:
    """文本中音乐术语占比。用于判断是否应保留英文原词。"""
    words = [w.strip(".,!?()[]|/-").lower() for w in re.split(r"[\s,，、/|]+", text) if w.strip()]
    if not words:
        return 0.0
    hits = sum(1 for w in words if w in MUSIC_TERMS)
    return hits / len(words)


def should_keep_original(text: str, target_lang: str) -> bool:
    """英文搜索词含较多音乐术语时，中文平台应保留原词，不翻译。"""
    return target_lang == "zh" and detect_lang(text) == "en" and music_term_ratio(text) >= 0.34


def _has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text))


def detect_lang(text: str) -> str:
    """简单语言检测：含中文字符视为 zh，否则 en。"""
    return "zh" if _has_cjk(text) else "en"


@lru_cache(maxsize=2)
def _phrase_table(target: str) -> dict[str, str]:
    """构造长词优先的兜底词典；包含 SCORE_TERMS 中的影视场景词。

    词表是进程内常量，按目标语言缓存，避免每次兜底翻译都重建整张表。
    """
    pairs = list(ZH_EN.items())
    if target == "en":
        return {zh: en for zh, en in pairs if zh and en}
    table: dict[str, str] = {}
    for zh, en in pairs:
        if en:
            table.setdefault(en.lower(), zh)
    # 英文短语的整句对应，避免 "rainy night ..." 被拆成 "rainy 夜晚 ..."
    for en, zh in {
        "rainy night": "雨夜",
        "rainy night piano": "雨夜钢琴",
        "film score": "电影配乐",
        "cinematic score": "影视配乐",
        "trailer music": "预告片配乐",
        "background music": "背景音乐",
        "light music": "轻音乐",
        "sound effect": "音效",
        "drum beat": "鼓点",
        "beat drop": "卡点",
        "end credits": "片尾",
        "opening title": "片头",
        "narration underscore": "旁白铺底",
        "documentary underscore": "纪录片配乐",
        "spacious ambient": "留白氛围",
        "emotional warm": "温情",
        "thriller tension": "惊悚紧张",
        "sci-fi cinematic": "科幻电影感",
        "cyberpunk synth": "赛博朋克合成器",
    }.items():
        table.setdefault(en, zh)
    return table


def _dictionary_fallback(text: str, target: str) -> str | None:
    """按长词优先做整句替换，支持无空格中文与英文短语。

    旧实现只按标点/空格分段，遇到“雨夜悬疑钢琴”这类连写中文会全部漏掉；
    这里先替换长词，再清理空白，保留未识别的专有名词。
    """
    table = _phrase_table(target)
    out = text
    changed = False
    if target == "en":
        for key in sorted(table, key=len, reverse=True):
            if key and key in out:
                out = out.replace(key, f" {table[key]} ")
                changed = True
    else:
        for key in sorted(table, key=len, reverse=True):
            pattern = re.compile(
                rf"(?<![A-Za-z]){re.escape(key)}(?![A-Za-z])", re.IGNORECASE
            )
            if pattern.search(out):
                out = pattern.sub(f" {table[key]} ", out)
                changed = True
    out = re.sub(r"[ \t]+", " ", out).strip()
    out = re.sub(r"\s+([，。！？；：、])", r"\1", out)
    if not changed or out == text:
        return None
    return out or None


def _clean_translation(value: Any, original: str, target: str) -> str | None:
    """清理并校验翻译结果，拒绝配额警告、HTML、空结果和明显错误语种。"""
    if not value:
        return None
    text = html.unescape(str(value)).strip()
    text = text.strip(" \t\r\n\"'“”‘’()（）【】[]")
    if not text or len(text) > 240:
        return None
    low = text.lower()
    if any(marker in low for marker in (
        "mymemory warning", "available free translations", "quota",
        "translated by", "translation api", "please visit",
    )):
        return None
    if re.search(r"<[^>]+>", text):
        return None
    if target == "en":
        if not re.search(r"[A-Za-z]", text):
            return None
        cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
        if cjk / max(1, len(text)) > 0.25:
            return None
    elif target == "zh":
        if not _has_cjk(text):
            return None
    # 翻译结果和原文完全一致时视为无效（专有名词除外，交给词典兜底）
    if re.sub(r"[\s\W_]+", "", text.lower()) == re.sub(r"[\s\W_]+", "", original.lower()):
        return None
    return text


async def _call_google(text: str, sl: str, tl: str) -> str | None:
    """Google 公开 gtx 端点：无需密钥，返回分句数组。"""
    params = {
        "client": "gtx",
        "sl": "zh-CN" if sl == "zh" else "en",
        "tl": "zh-CN" if tl == "zh" else "en",
        "dt": "t",
        "q": text,
    }
    url = f"{GOOGLE_API}?{urllib.parse.urlencode(params)}"
    try:
        resp = await net.get(url, timeout=4.0, headers={"Accept": "application/json"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not isinstance(data, list) or not data or not isinstance(data[0], list):
            return None
        parts: list[str] = []
        for seg in data[0]:
            if isinstance(seg, list) and seg and isinstance(seg[0], str) and seg[0].strip():
                parts.append(seg[0])
        return _clean_translation("".join(parts), text, tl)
    except Exception:
        return None


async def _call_mymemory(text: str, sl: str, tl: str) -> str | None:
    """MyMemory 兜底：免费额度用尽时会返回警告文本，需要严格过滤。"""
    langpair = f"{'zh-CN' if sl == 'zh' else 'en'}|{'zh-CN' if tl == 'zh' else 'en'}"
    url = f"{MYMEMORY_API}?{urllib.parse.urlencode({'q': text, 'langpair': langpair})}"
    try:
        resp = await net.get(url, timeout=3.5, headers={"Accept": "application/json"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if int(data.get("responseStatus") or 0) != 200:
            return None
        translated = (data.get("responseData") or {}).get("translatedText")
        return _clean_translation(translated, text, tl)
    except Exception:
        return None


async def translate(text: str, target: str | None = None) -> dict[str, Any]:
    """把 text 翻译成目标语言。

    返回 {"text": 译文, "source": 语言, "target": 语言,
          "method": api|dictionary|none, "provider": google|mymemory|dictionary|none}
    若无需翻译或失败，text 为 None。
    """
    text = (text or "").strip()
    if not text or len(text) > 200:
        return {"text": None, "source": None, "target": target,
                "method": "none", "provider": "none"}
    source = detect_lang(text)
    target = target or ("en" if source == "zh" else "zh")
    if source == target:
        return {"text": None, "source": source, "target": target,
                "method": "none", "provider": "none"}

    cache_key = f"tr:{source}:{target}:{text}"
    cached = _cache.get(cache_key)
    if cached and cached["until"] > time.time():
        return cached["value"]

    # 并发去重
    task = _inflight.get(cache_key)
    if task is None:
        async def do() -> dict[str, Any]:
            translated = await _call_google(text, source, target)
            provider = "google" if translated else "none"
            method = "api" if translated else "none"
            if not translated:
                translated = await _call_mymemory(text, source, target)
                if translated:
                    provider, method = "mymemory", "api"
            if not translated:
                translated = _dictionary_fallback(text, target)
                if translated:
                    provider, method = "dictionary", "dictionary"
            value = {
                "text": translated,
                "source": source,
                "target": target,
                "method": method,
                "provider": provider,
            }
            _cache[cache_key] = {"value": value, "until": time.time() + 86400}
            return value

        task = asyncio.create_task(do())
        _inflight[cache_key] = task
    try:
        return await task
    finally:
        # 多个调用者共享同一个 task：只有最后一个仍持有当前登记的调用者才清理。
        # 否则 A 完成后 pop 掉，C 新建的 task 会被晚到的 B 误删，去重失效。
        if _inflight.get(cache_key) is task:
            _inflight.pop(cache_key, None)


async def translate_for_search(keyword: str, enabled: bool = True) -> dict[str, Any]:
    """搜索用翻译：返回原文语言与翻译结果。

    keepOriginal=True 表示该词含较多音乐术语，目标平台应保留英文原词。
    """
    source = detect_lang(keyword)
    if not enabled:
        return {"text": None, "source": source, "target": None, "method": "none",
                "provider": "none", "keepOriginal": False}
    result = await translate(keyword)
    result["keepOriginal"] = should_keep_original(keyword, result.get("target") or "")
    return result
