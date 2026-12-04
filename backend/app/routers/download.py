"""下载 API — 抓取软件内正在播放的同一份音频流。

原则：只要这条结果带可访问的试听/播放地址（软件内用它播放），
就直接把这份文件保存下来，不再跳转到原网页。

两种用法：
- GET /file：浏览器另存为（列表右侧的下载按钮）
- POST /prepare：把同一份音频落到本地缓存并返回绝对路径，
  供列表把歌曲直接拖到桌面 / 文件夹 / 剪辑软件时间线。
  已抓取的文件会保留（剪辑工程可能直接引用该路径），不做自动清理。

- 不绕过登录、付费墙或 DRM：仅下载已经能公开播放的那一份流。
- 若某条结果没有播放地址（如抖音需登录），则如实告知无文件可抓取。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

from ..config import USER_AGENT
from ..media import find_ffmpeg
from ..netease_url import refresh_outer_url

router = APIRouter(prefix="/api/download")
logger = logging.getLogger("bgm.download")

BROWSER_ACCEPT = "audio/mpeg,audio/*;q=0.9,*/*;q=0.8"
BROWSER_ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en;q=0.8"

# 拖拽缓存的索引：按曲目 ID 复用文件，拖到剪辑软件后这个路径会长期有效
CACHE_INDEX_NAME = ".cache-index.json"
MAX_AUDIO_BYTES = 80 * 1024 * 1024  # 单条音频上限 80 MB，防止异常地址拖垮磁盘
AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".flac", ".webm", ".wma"}

SUFFIX_BY_TYPE = {
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/aacp": ".aac",
    "audio/ogg": ".ogg",
    "audio/opus": ".opus",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/flac": ".flac",
    "audio/x-flac": ".flac",
    "audio/webm": ".webm",
    "audio/x-ms-wma": ".wma",
}

_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *{f"COM{i}" for i in range(1, 10)},
    *{f"LPT{i}" for i in range(1, 10)},
}

# 同一首曲目并发触发（悬停预取 + 拖拽）时只下载一次
_DOWNLOAD_LOCKS: dict[str, asyncio.Lock] = {}
_DOWNLOAD_LOCKS_MAX = 500
# 波形预热的后台任务需要强引用，否则可能在完成前被 GC 而丢失
_PREWARM_TASKS: set[asyncio.Task[Any]] = set()


def _track_lock(key: str) -> asyncio.Lock:
    """取曲目锁；超过上限时清理未持有的旧锁，防止长期运行内存线性增长。"""
    if len(_DOWNLOAD_LOCKS) >= _DOWNLOAD_LOCKS_MAX:
        for old in list(_DOWNLOAD_LOCKS)[:-_DOWNLOAD_LOCKS_MAX // 2]:
            if not _DOWNLOAD_LOCKS[old].locked():
                _DOWNLOAD_LOCKS.pop(old, None)
    return _DOWNLOAD_LOCKS.setdefault(key, asyncio.Lock())
# 缓存索引读写的串行锁
_INDEX_LOCK = asyncio.Lock()
# 同时抓取的任务数上限，避免一次拖多首把平台打爆
_DOWNLOAD_SEMAPHORE = asyncio.Semaphore(3)
# 单连接很慢的 CDN（常见于海外试听源）用分段并发抓取，实测可快 3 倍左右
PARALLEL_MIN_BYTES = 256 * 1024
PARALLEL_PARTS = 4
PART_CHUNK_BYTES = 256 * 1024
# 复用 HTTP 连接：连续抓同一 CDN 时省掉每次 TLS 握手，预取多首更快
_HTTP_CLIENT: httpx.AsyncClient | None = None
_last_prune_at = 0.0


def _http_client() -> httpx.AsyncClient:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None:
        _HTTP_CLIENT = httpx.AsyncClient(
            timeout=httpx.Timeout(30.0, connect=10.0),
            follow_redirects=True,
            limits=httpx.Limits(max_connections=24, max_keepalive_connections=24),
            trust_env=True,
        )
    return _HTTP_CLIENT


class DownloadError(Exception):
    """可展示给用户的抓取失败原因。"""


class _HlsFallback(Exception):
    """MP3 直链被 403 拒绝，转用同一首歌的公开 HLS 试听。"""


def _cache_dir() -> Path:
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    return home / "Documents" / "BGM Finder" / "Cache"


def _safe_stem(value: str) -> str:
    text = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", value)
    text = re.sub(r"\s+", " ", text).strip(" .")
    text = text[:96].strip(" .") or "audio"
    if text.upper() in _RESERVED_NAMES:
        text = f"{text} audio"
    return text


def _guess_suffix(url: str, content_type: str = "") -> str:
    path_lower = urlparse(url).path.lower()
    for ext in (".m4a", ".mp3", ".ogg", ".oga", ".opus", ".wav", ".flac", ".aac", ".webm", ".wma"):
        if path_lower.endswith(ext):
            return ext
    base_type = content_type.split(";")[0].strip().lower()
    return SUFFIX_BY_TYPE.get(base_type, ".mp3")


def _normalize_referer(value: str | None) -> str | None:
    """只接受正常的网页地址作为 Referer，避免把本地路径或坏值传给源站。"""
    text = (value or "").strip()
    if not text:
        return None
    parsed = urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    return text


def _request_headers(url: str, referer: str | None = None) -> dict[str, str]:
    parsed = urlparse(url)
    # 优先带结果详情页作为 Referer：部分 CDN 会校验防盗链，只给 CDN 自己的域名会被 403
    ref = _normalize_referer(referer) or f"{parsed.scheme}://{parsed.netloc}/"
    return {
        "User-Agent": USER_AGENT,
        "Referer": ref,
        "Accept": BROWSER_ACCEPT,
        "Accept-Language": BROWSER_ACCEPT_LANGUAGE,
        # 避免源站对 mp3 再做压缩传输，保证 Content-Length / Range 分片按原始字节对齐
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
    }


def _log_blocked(
    url: str, status: int, response_headers: httpx.Headers, referer: str, body: bytes | None = None,
) -> None:
    parsed = urlparse(url)
    snippet = ""
    if body:
        snippet = re.sub(r"\s+", " ", body[:160].decode("utf-8", "ignore")).strip()
    logger.warning(
        "download blocked status=%s host=%s path=%s referer=%s ctype=%s body=%s",
        status, parsed.netloc, parsed.path, referer,
        response_headers.get("content-type", "-"), snippet or "-",
    )


def _is_hls_url(url: str) -> bool:
    return urlparse(url).path.lower().endswith(".m3u8")


def _ffmpeg_headers(headers: dict[str, str]) -> str:
    allowed = ("Referer", "User-Agent", "Accept", "Accept-Language", "Origin")
    return "".join(f"{k}: {v}\r\n" for k, v in headers.items() if k in allowed)


def _decode_ts_to_wav(ts_path: Path, out_path: Path) -> None:
    """HLS 的 TS 分片直接拼接后解码成 WAV（只解码、不重新压缩）。

    WAV 在 Cubase / REAPER / FL Studio / Audition 里都能直接拖进时间线；
    相比重新编码 MP3 快一个数量级，代价是文件更大（约 36 MB / 3.5 分钟）。
    """
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise DownloadError("缺少转码组件 ffmpeg，无法处理该平台的 HLS 试听")
    proc = subprocess.run(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(ts_path), "-vn", "-acodec", "pcm_s16le", "-f", "wav", str(out_path),
        ],
        capture_output=True, timeout=180,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not out_path.exists() or out_path.stat().st_size <= 0:
        err = proc.stderr.decode("utf-8", "ignore")[-200:]
        raise DownloadError(f"HLS 解码失败: {err or 'ffmpeg 返回空文件'}")


def _transcode_hls_to_wav(url: str, headers: dict[str, str], out_path: Path) -> None:
    """加密或非 TS 分片无法直接拼接时，整段解码成 WAV（较慢，作为兜底）。"""
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise DownloadError("缺少转码组件 ffmpeg，无法处理该平台的 HLS 试听")
    proc = subprocess.run(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
            "-headers", _ffmpeg_headers(headers),
            "-i", url, "-vn", "-acodec", "pcm_s16le", "-f", "wav", str(out_path),
        ],
        capture_output=True, timeout=240,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not out_path.exists() or out_path.stat().st_size <= 0:
        err = proc.stderr.decode("utf-8", "ignore")[-200:]
        raise DownloadError(f"HLS 转码失败: {err or 'ffmpeg 返回空文件'}")



def _load_index(cache: Path) -> dict[str, str]:
    try:
        data = json.loads((cache / CACHE_INDEX_NAME).read_text("utf-8"))
        if isinstance(data, dict):
            return {str(k): str(v) for k, v in data.items()}
    except Exception:
        pass
    return {}


def _save_index(cache: Path, index: dict[str, str]) -> None:
    try:
        tmp = cache / (CACHE_INDEX_NAME + ".tmp")
        tmp.write_text(json.dumps(index, ensure_ascii=False, indent=1), "utf-8")
        tmp.replace(cache / CACHE_INDEX_NAME)
    except Exception:
        tmp = cache / (CACHE_INDEX_NAME + ".tmp")
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


def _existing_cached(cache: Path, index: dict[str, str], key: str) -> Path | None:
    name = index.get(key)
    if not name:
        return None
    path = cache / name
    try:
        if path.is_file() and path.stat().st_size > 0:
            return path
    except OSError:
        return None
    return None


def cached_file_for_track(track_id: str) -> Path | None:
    """试听缓存里是否已有这首歌：波形生成优先复用它，避免再次联网下载。"""
    if not track_id:
        return None
    cache = _cache_dir()
    key = hashlib.sha1(track_id.encode("utf-8")).hexdigest()[:12]
    return _existing_cached(cache, _load_index(cache), key)


async def _prewarm_waveform(track_id: str, path: Path) -> None:
    """下载完成后立刻从本地文件算波形，用户打开详情时通常已经就绪。"""
    try:
        from . import audio  # 延迟导入，避免路由模块初始化时相互依赖
        await audio.prewarm_from_file(track_id, path)
    except Exception:
        pass


def _reserve_name(cache: Path, stem: str, suffix: str) -> Path:
    """选定一个不与已有缓存冲突的文件名，并立刻占位，避免并发重名。"""
    for i in range(1, 80):
        candidate = f"{stem}{suffix}" if i == 1 else f"{stem} ({i}){suffix}"
        path = cache / candidate
        if path.exists():
            continue
        try:
            path.touch()
            return path
        except OSError:
            continue
    raise DownloadError("缓存目录里同名文件过多，请先清理 Documents/BGM Finder/Cache")


def _prune_cache(cache: Path) -> None:
    """只清理未完成的临时文件和异常退出留下的空占位。

    已经抓取成功的音频一律保留：剪辑软件可能直接引用这个路径，
    后台按时间/容量清理会让工程里的音频变成离线媒体。
    需要释放空间时由用户自行清理「文档 / BGM Finder / Cache」。
    """
    now = time.time()
    for path in cache.iterdir():
        if path.name == CACHE_INDEX_NAME or path.name.endswith(".tmp"):
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        is_part = path.name.startswith(".") and path.suffix == ".part"
        is_empty_audio = path.suffix.lower() in AUDIO_EXTS and stat.st_size <= 0
        if (is_part or is_empty_audio) and now - stat.st_mtime > 3600:
            path.unlink(missing_ok=True)

    index = _load_index(cache)
    changed = False
    for key, name in list(index.items()):
        if not (cache / name).exists():
            index.pop(key, None)
            changed = True
    if changed:
        _save_index(cache, index)


async def _download_parallel(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    cache: Path,
    key: str,
    tmp: Path,
    total: int,
) -> bool:
    """按 Range 分段并发抓取到临时分片，再合并成 tmp。

    返回 False 表示该地址不适合分段（不支持 Range / 分片长度不符），
    调用方可以退回单连接流式下载。
    """
    parts = min(PARALLEL_PARTS, max(2, (total + 131071) // 131072))
    step = total // parts
    ranges = [
        (i * step, total - 1 if i == parts - 1 else (i + 1) * step - 1)
        for i in range(parts)
    ]
    part_paths = [cache / f".{key}.part{i}" for i in range(parts)]

    async def fetch(index: int, start: int, end: int) -> bool:
        path = part_paths[index]
        # 错开几十毫秒发起，避免同一个 IP 在同一瞬间打出多个 Range 请求被风控
        if index:
            await asyncio.sleep(index * 0.12)
        request = client.build_request(
            "GET", url, headers={**headers, "Range": f"bytes={start}-{end}"},
        )
        response = await client.send(request, stream=True)
        try:
            if response.status_code != 206:
                return False
            content_range = response.headers.get("content-range", "").lower()
            if not content_range.startswith(f"bytes {start}-{end}/"):
                return False
            got = 0
            with path.open("wb") as fh:
                async for chunk in response.aiter_raw(PART_CHUNK_BYTES):
                    if not chunk:
                        continue
                    got += len(chunk)
                    fh.write(chunk)
            return got == end - start + 1
        finally:
            await response.aclose()

    try:
        results = await asyncio.gather(
            *[fetch(i, start, end) for i, (start, end) in enumerate(ranges)],
            return_exceptions=True,
        )
        if not all(result is True for result in results):
            return False

        with tmp.open("wb") as out:
            for path in part_paths:
                with path.open("rb") as fh:
                    shutil.copyfileobj(fh, out)
        return tmp.stat().st_size == total
    finally:
        for path in part_paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


async def _download_hls_audio(
    url: str, key: str, stem: str, cache: Path, referer: str | None = None,
) -> Path:
    """BeatStars 等平台的公开 HLS 试听：分片并发下载后解码成 WAV。

    普通 MP3 直链失效（S3 403）时走这里；分片并发比 ffmpeg 顺序转码快很多。
    WAV 兼容 Cubase / REAPER / FL Studio / Audition，拖进时间线即可用。
    加密、fMP4 或非 TS 分片退回 ffmpeg 整段解码。
    """
    tmp = cache / f".{key}.part"
    concat = cache / f".{key}.hls.part"
    # 预分配：分片并发下载，完成顺序不等于清单顺序，必须按 index 落位再拼接，
    # 否则音频段落会按"谁先下完谁在前"错乱重排。
    seg_paths: list[Path | None] = []
    reserved: Path | None = None
    try:
        async with _DOWNLOAD_SEMAPHORE:
            client = _http_client()
            headers = _request_headers(url, referer)
            hls_headers = {
                **headers,
                "Accept": "application/vnd.apple.mpegurl,application/x-mpegURL,*/*",
            }
            try:
                manifest = await client.get(url, headers=hls_headers)
            except Exception as exc:
                raise DownloadError(f"HLS 请求失败: {type(exc).__name__}: {exc}") from exc
            if manifest.status_code >= 400:
                status = manifest.status_code
                if status == 403:
                    raise DownloadError(
                        "平台拒绝访问（403）：该曲的 HLS 试听也被限制，换一首或到原平台试听"
                    )
                raise DownloadError(f"平台返回 {status}（HLS 试听）")

            lines = [
                ln.strip() for ln in manifest.text.splitlines()
                if ln.strip() and not ln.strip().startswith("#")
            ]
            if not lines:
                raise DownloadError("HLS 清单为空，无法抓取")
            seg_urls = [urljoin(url, ln) for ln in lines]
            seg_paths = [None] * len(seg_urls)
            fast_path = (
                "#EXT-X-KEY" not in manifest.text
                and "#EXT-X-MAP" not in manifest.text
                and len(seg_urls) <= 400
                and all(urlparse(su).path.lower().endswith(".ts") for su in seg_urls)
            )

            if fast_path:
                reserved = _reserve_name(cache, stem, ".wav")
                sem = asyncio.Semaphore(6)
                total = 0

                async def fetch(index: int, seg_url: str) -> None:
                    nonlocal total
                    async with sem:
                        r = await client.get(seg_url, headers=headers)
                        if r.status_code not in (200, 206):
                            raise DownloadError(f"HLS 分片返回 {r.status_code}")
                        data = r.content
                        if not data:
                            raise DownloadError("HLS 分片为空")
                        total += len(data)
                        if total > MAX_AUDIO_BYTES:
                            raise DownloadError("音频文件超过 80 MB，已停止抓取")
                        path = cache / f".{key}.seg{index}.part"
                        path.write_bytes(data)
                        seg_paths[index] = path

                results = await asyncio.gather(
                    *(fetch(i, su) for i, su in enumerate(seg_urls)),
                    return_exceptions=True,
                )
                for result in results:
                    if isinstance(result, Exception):
                        raise result if isinstance(result, DownloadError) else DownloadError(str(result))

                with concat.open("wb") as out:
                    for path in seg_paths:
                        if path is None:
                            raise DownloadError("HLS 分片缺失，无法按清单顺序拼接")
                        with path.open("rb") as fh:
                            shutil.copyfileobj(fh, out)
                await asyncio.to_thread(_decode_ts_to_wav, concat, tmp)
            else:
                reserved = _reserve_name(cache, stem, ".wav")
                await asyncio.to_thread(_transcode_hls_to_wav, url, headers, tmp)

            size = tmp.stat().st_size if tmp.exists() else 0
            if size <= 0:
                raise DownloadError("HLS 抓取结果为空，可能已失效")
            if size > MAX_AUDIO_BYTES:
                raise DownloadError("音频文件超过 80 MB，已停止抓取")

        tmp.replace(reserved)
        return reserved
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        _cleanup_reserved(reserved)
        raise
    finally:
        for path in seg_paths:
            if path is None:
                continue
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        try:
            concat.unlink(missing_ok=True)
        except OSError:
            pass


async def _download_audio(
    url: str, key: str, stem: str, cache: Path,
    referer: str | None = None, hls_url: str | None = None,
) -> Path:
    if _is_hls_url(url):
        return await _download_hls_audio(url, key, stem, cache, referer)

    parsed = urlparse(url)
    origin_referer = f"{parsed.scheme}://{parsed.netloc}/"
    headers = _request_headers(url, referer)
    tmp = cache / f".{key}.part"
    reserved: Path | None = None
    try:
        async with _DOWNLOAD_SEMAPHORE:
            client = _http_client()

            async def open_upstream(req_headers: dict[str, str]) -> httpx.Response:
                try:
                    return await client.send(
                        client.build_request("GET", url, headers=req_headers), stream=True,
                    )
                except Exception as exc:
                    raise DownloadError(f"下载失败: {type(exc).__name__}: {exc}") from exc

            upstream = await open_upstream(headers)

            # 403 常见于防盗链/签名过期/风控。先换回 CDN 根地址作为 Referer 重试一次：
            # 有的平台只认官网页面，有的平台只认 CDN 自己的来源，两种情况都覆盖。
            if upstream.status_code == 403:
                body = (await upstream.aread())[:600]
                _log_blocked(url, 403, upstream.headers, headers["Referer"], body)
                await upstream.aclose()
                alt_headers = {**headers, "Referer": origin_referer}
                await asyncio.sleep(0.9)
                upstream = await open_upstream(alt_headers)
                if upstream.status_code == 403:
                    body = (await upstream.aread())[:600]
                    _log_blocked(url, 403, upstream.headers, alt_headers["Referer"], body)
                    await upstream.aclose()
                    raise _HlsFallback
                headers = alt_headers

            try:
                if upstream.status_code >= 400:
                    status = upstream.status_code
                    if status == 401:
                        raise DownloadError("平台要求登录（401），这条试听无法直接抓取")
                    if status == 404:
                        raise DownloadError("试听地址已失效（404），请重新搜索")
                    if status == 429:
                        raise DownloadError("平台限流（429），等几秒再拖，不要连续试同一首")
                    ctype = upstream.headers.get("content-type", "")
                    if "text/html" in ctype:
                        raise DownloadError("该播放地址返回的不是音频文件（可能已失效或需登录）")
                    raise DownloadError(f"平台返回 {status}")

                content_type = upstream.headers.get("content-type", "")
                base_type = content_type.split(";")[0].strip().lower()
                if base_type.startswith("text/") or base_type in (
                    "application/json", "application/xml",
                ):
                    raise DownloadError("该播放地址返回的不是音频文件（可能已失效或需登录）")

                length = upstream.headers.get("content-length")
                total = 0
                if length:
                    try:
                        total = int(length)
                        if total > MAX_AUDIO_BYTES:
                            raise DownloadError("音频文件超过 80 MB，已停止抓取")
                    except ValueError:
                        total = 0

                suffix = _guess_suffix(url, content_type)
                reserved = _reserve_name(cache, stem, suffix)
                size = 0
                parallel_done = False
                # 只有源站明确支持 Range 才分段；否则单连接直取，避免被当成异常请求
                supports_ranges = "bytes" in upstream.headers.get("accept-ranges", "").lower()
                if total >= PARALLEL_MIN_BYTES and supports_ranges:
                    try:
                        parallel_done = await _download_parallel(
                            client, url, headers, cache, key, tmp, total,
                        )
                    except Exception:
                        parallel_done = False

                if parallel_done:
                    size = tmp.stat().st_size
                else:
                    with tmp.open("wb") as fh:
                        async for chunk in upstream.aiter_raw(256 * 1024):
                            if not chunk:
                                continue
                            size += len(chunk)
                            if size > MAX_AUDIO_BYTES:
                                raise DownloadError("音频文件超过 80 MB，已停止抓取")
                            fh.write(chunk)
                if size <= 0:
                    raise DownloadError("抓到的文件为空，可能已失效")
            finally:
                await upstream.aclose()

        tmp.replace(reserved)
        return reserved
    except _HlsFallback:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        _cleanup_reserved(reserved)
        if hls_url and _is_hls_url(hls_url) and urlparse(hls_url).scheme in ("http", "https"):
            logger.info("mp3 403, fallback to hls: %s", urlparse(hls_url).netloc)
            return await _download_hls_audio(hls_url, key, stem, cache, referer)
        raise DownloadError(
            "平台拒绝访问（403）：这条试听地址可能已过期或平台有防盗链，"
            "请重新搜索后再拖（不是本地缓存故障）"
        ) from None
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        _cleanup_reserved(reserved)
        raise


def _cleanup_reserved(path: Path | None) -> None:
    if path is None:
        return
    try:
        if path.exists() and path.stat().st_size == 0:
            path.unlink(missing_ok=True)
    except OSError:
        pass


def _ok(path: Path, cached: bool) -> dict[str, Any]:
    return {
        "status": "ok",
        "path": str(path),
        "name": path.name,
        "size": path.stat().st_size,
        "cached": cached,
    }


def _error(reason: str) -> dict[str, Any]:
    return {"status": "error", "reason": reason}


@router.post("/prepare")
async def prepare_file(request: Request) -> dict[str, Any]:
    """把试听音频落到本地缓存，返回可直接拖拽的绝对路径。

    缓存位于「文档 / BGM Finder / Cache」，按曲目 ID 复用：
    同一首歌第二次拖拽不会再走网络。
    """
    body = await request.json()
    url = str(body.get("url") or "").strip()
    if not url:
        return _error("该结果没有可播放的音频地址，无法拖出文件")

    # 网易云 outer 地址对 VIP 曲目只返回 HTML；按歌曲 ID 现解析真实地址再抓
    url = await refresh_outer_url(url)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return _error("无效的音频地址")

    filename = str(body.get("filename") or "audio")
    track_id = str(body.get("trackId") or url)
    referer = _normalize_referer(str(body.get("referer") or "") or None)
    hls_url = str(body.get("hlsUrl") or "").strip() or None
    key = hashlib.sha1(track_id.encode("utf-8")).hexdigest()[:12]
    stem = _safe_stem(filename)
    cache = _cache_dir()
    cache.mkdir(parents=True, exist_ok=True)

    lock = _track_lock(key)

    async with lock:
        async with _INDEX_LOCK:
            index = _load_index(cache)
            existing = _existing_cached(cache, index, key)
            if existing is not None:
                return _ok(existing, True)

        try:
            path = await _download_audio(url, key, stem, cache, referer, hls_url)
        except DownloadError as exc:
            return _error(str(exc))
        except Exception as exc:  # 兜底，避免把堆栈抛给前端
            return _error(f"下载失败: {type(exc).__name__}: {exc}")

        async with _INDEX_LOCK:
            index = _load_index(cache)
            index[key] = path.name
            _save_index(cache, index)

        global _last_prune_at
        if time.time() - _last_prune_at > 600:
            _last_prune_at = time.time()
            _prune_cache(cache)

        # 音频已经落到本地，顺手生成波形缓存：此时解码是纯本地操作，几乎不耗时
        if track_id:
            task = asyncio.create_task(_prewarm_waveform(track_id, path))
            _PREWARM_TASKS.add(task)
            task.add_done_callback(_PREWARM_TASKS.discard)

        return _ok(path, False)


@router.get("/file")
async def download_file(url: str, platform: str = "", filename: str = "audio", referer: str = ""):
    """流式抓取正在播放的音频文件（带 Content-Disposition 触发浏览器保存）。"""
    url = await refresh_outer_url(url)
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return JSONResponse({"status": "unsupported", "reason": "无效地址"}, status_code=400)

    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", filename).strip()[:100] or "audio"
    # 从 URL 猜后缀，交由 content-type 兜底
    suffix = _guess_suffix(url)

    # HLS 试听先转成 mp3 再作为附件返回，避免浏览器下载到一个 .m3u8 文本
    if _is_hls_url(url):
        return RedirectResponse(
            f"/api/audio/hls?url={quote(url, safe='')}"
            f"&download=1&filename={quote(safe + '.mp3', safe='')}"
        )

    headers = _request_headers(url, referer)
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(30.0, read=None), follow_redirects=True, headers=headers,
        trust_env=True,
    )
    try:
        upstream = await client.send(client.build_request("GET", url), stream=True)
    except Exception as exc:
        await client.aclose()
        return JSONResponse({"status": "error", "reason": f"下载失败: {type(exc).__name__}: {exc}"}, status_code=502)

    if upstream.status_code >= 400:
        status = upstream.status_code
        ctype = upstream.headers.get("content-type", "")
        await upstream.aclose()
        await client.aclose()
        # 音频接口返回 HTML 说明该地址实际不可下载
        if "text/html" in ctype:
            return JSONResponse({"status": "error", "reason": "该播放地址返回的不是音频文件（可能已失效或需登录）"}, status_code=502)
        return JSONResponse({"status": "error", "reason": f"平台返回 {status}"}, status_code=502)

    async def stream():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=64 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    content_type = upstream.headers.get("content-type", "application/octet-stream")
    # 若上游给的是通用类型，用猜测的后缀对应的类型
    if content_type.startswith("text/"):
        content_type = "application/octet-stream"
    disposition = f"attachment; filename*=UTF-8''{quote(safe + suffix)}"

    return StreamingResponse(
        stream(),
        media_type=content_type,
        headers={
            "Content-Disposition": disposition,
            "Cache-Control": "no-store",
        },
    )


# ---------------------------------------------------------------- 缓存管理
@router.get("/cache/info")
async def cache_info() -> dict[str, Any]:
    """统计可拖拽音频缓存的体积与文件数，供应用内清理入口展示。"""
    cache = _cache_dir()
    files = 0
    total = 0
    if cache.exists():
        for path in cache.iterdir():
            if not path.is_file() or path.name == CACHE_INDEX_NAME or path.name.endswith(".tmp"):
                continue
            try:
                total += path.stat().st_size
                files += 1
            except OSError:
                continue
    return {"path": str(cache), "files": files, "bytes": total}


@router.post("/cache/clear")
async def cache_clear() -> dict[str, Any]:
    """清空音频缓存；索引一并重建，下次拖拽会重新抓取。"""
    cache = _cache_dir()
    removed = 0
    freed = 0
    if cache.exists():
        async with _INDEX_LOCK:
            for path in cache.iterdir():
                if not path.is_file():
                    continue
                try:
                    freed += path.stat().st_size
                    path.unlink()
                    removed += 1
                except OSError:
                    continue
            _save_index(cache, {})
    return {"removed": removed, "freedBytes": freed}
