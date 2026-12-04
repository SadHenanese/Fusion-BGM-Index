"""音频播放代理、HLS 转码与波形峰值提取。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import struct
import subprocess
from pathlib import Path
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse

from ..config import DATA_DIR, USER_AGENT
from ..media import find_ffmpeg
from .download import cached_file_for_track
from ..netease_url import refresh_outer_url

router = APIRouter(prefix="/api/audio")

_ALLOWED_SCHEMES = {"http", "https"}
_WAVE_DIR = DATA_DIR / "waveform-cache"
_WAVE_POINTS = 240
_WAVE_SAMPLE_RATE = 1000
# 同一首歌同时被详情与播放器请求时只解码一次
_WAVE_LOCKS: dict[str, asyncio.Lock] = {}
_WAVE_LOCKS_MAX = 500


def _wave_lock(key: str) -> asyncio.Lock:
    """取曲目锁；超过上限时清理未持有的旧锁，防止长期运行内存线性增长。"""
    if len(_WAVE_LOCKS) >= _WAVE_LOCKS_MAX:
        for old in list(_WAVE_LOCKS)[:-_WAVE_LOCKS_MAX // 2]:
            if not _WAVE_LOCKS[old].locked():
                _WAVE_LOCKS.pop(old, None)
    return _WAVE_LOCKS.setdefault(key, asyncio.Lock())
_LOCAL_AUDIO_EXTS = {
    ".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".oga",
    ".opus", ".wma", ".webm", ".aiff", ".aif",
}


@router.get("/hls")
async def audio_hls(url: str, download: bool = False, filename: str = ""):
    """把 HLS(m3u8) 流用 ffmpeg 转成 mp3 输出，供原生 <audio> 播放/下载。

    仅转码来源本身公开可访问的流，不绕过任何鉴权。
    download=true 时作为附件返回，供「下载」按钮保存为 mp3。
    """
    parsed = urlparse(url)
    if parsed.scheme not in _ALLOWED_SCHEMES or not parsed.netloc:
        return JSONResponse({"status": "unsupported", "reason": "无效地址"}, status_code=400)
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return JSONResponse({"status": "unsupported", "reason": "缺少转码组件 ffmpeg"}, status_code=501)

    referer = f"{parsed.scheme}://{parsed.netloc}/"
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error",
        "-headers", f"Referer: {referer}\r\nUser-Agent: {USER_AGENT}\r\n",
        "-i", url,
        "-vn", "-acodec", "libmp3lame", "-q:a", "5",
        "-f", "mp3", "pipe:1",
    ]

    # stderr 不能接 PIPE 却不读取：ffmpeg 出错时刷满管道缓冲区会死锁；
    # 也不需要它的错误文本（失败时按空响应用户提示即可），直接丢弃。
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )

    def generate():
        try:
            while True:
                chunk = proc.stdout.read(64 * 1024) if proc.stdout else b""
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    # terminate 后必须 wait 回收，否则客户端频繁取消会残留僵尸进程
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
            except Exception:
                pass
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
            try:
                if proc.stderr:
                    proc.stderr.close()
            except Exception:
                pass

    disposition = "inline"
    if download:
        safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", filename).strip()[:100] or "audio.mp3"
        disposition = f"attachment; filename*=UTF-8''{quote(safe)}"

    return StreamingResponse(
        generate(), media_type="audio/mpeg",
        headers={"Content-Disposition": disposition, "Cache-Control": "no-store"},
    )


@router.get("/proxy")
async def audio_proxy(url: str, request: Request):
    """流式代理真实试听地址，支持 Range 以便播放器拖动进度。不伪造音频。"""
    # 网易云的公开 outer 地址对 VIP / 无版权曲目只返回 HTML 跳转页，
    # 这里按歌曲 ID 现解析真实地址（带短缓存），让原本播不了的曲目可播。
    url = await refresh_outer_url(url)
    parsed = urlparse(url)
    if parsed.scheme not in _ALLOWED_SCHEMES or not parsed.netloc:
        return JSONResponse({"status": "unsupported", "reason": "无效的音频地址"}, status_code=400)

    # HLS 流原生 <audio> 不支持，转交给转码端点
    if parsed.path.lower().endswith(".m3u8"):
        return RedirectResponse(f"/api/audio/hls?url={quote(url, safe='')}")

    referer = f"{parsed.scheme}://{parsed.netloc}/"
    headers = {"User-Agent": USER_AGENT, "Referer": referer}
    range_header = request.headers.get("range")
    if range_header:
        headers["Range"] = range_header

    client = httpx.AsyncClient(timeout=httpx.Timeout(20.0, read=None), follow_redirects=True, headers=headers)
    try:
        upstream = await client.send(client.build_request("GET", url, headers=headers), stream=True)
    except Exception as exc:
        await client.aclose()
        return JSONResponse(
            {"status": "error", "reason": f"音频请求失败: {type(exc).__name__}: {exc}"},
            status_code=502,
        )

    ctype = upstream.headers.get("content-type", "")
    # 上游返回 HTML 说明该地址实际不是音频（付费/版权限制跳转页），
    # 明确报 502 让播放器触发 error 事件，从而自动跳到下一首可播曲目
    if upstream.status_code >= 400 or "text/html" in ctype:
        status = upstream.status_code
        await upstream.aclose()
        await client.aclose()
        return JSONResponse(
            {"status": "error", "reason": "该音频地址不可用（可能需付费或已失效）", "contentType": ctype},
            status_code=502,
        )

    async def body_stream():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=64 * 1024):
                yield chunk
        finally:
            # 播放器切换曲目/拖动进度会中断响应，关闭要容错，避免残留连接占用通道
            try:
                await upstream.aclose()
            except Exception:
                pass
            try:
                await client.aclose()
            except Exception:
                pass

    response_headers: dict[str, str] = {}
    for key in ("content-type", "content-length", "accept-ranges", "content-range"):
        value = upstream.headers.get(key)
        if value:
            response_headers[key] = value
    response_headers["Cache-Control"] = "no-store"

    return StreamingResponse(
        body_stream(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "audio/mpeg"),
        headers=response_headers,
    )


# ---------------------------------------------------------------- 波形峰值
def _wave_cache_path(key: str) -> Path:
    return _WAVE_DIR / f"{key}.json"


def _read_wave_cache(key: str) -> dict[str, object] | None:
    try:
        data = json.loads(_wave_cache_path(key).read_text(encoding="utf-8"))
        peaks = data.get("peaks")
        if isinstance(peaks, list) and len(peaks) == _WAVE_POINTS:
            return data
    except Exception:
        pass
    return None


def _peaks_from_pcm(raw: bytes) -> list[float]:
    samples = struct.unpack(f"<{len(raw) // 2}h", raw[: len(raw) // 2 * 2])
    if not samples:
        return [0.0] * _WAVE_POINTS
    peaks: list[float] = []
    for i in range(_WAVE_POINTS):
        start = i * len(samples) // _WAVE_POINTS
        end = max(start + 1, (i + 1) * len(samples) // _WAVE_POINTS)
        peaks.append(min(1.0, max(abs(x) for x in samples[start:end]) / 32768.0))
    # 轻微增益，避免小音量素材的波形几乎看不见；不把静音段拉平
    gain = 1.0 / max(0.18, max(peaks))
    return [min(1.0, p * gain) for p in peaks]


def _decode_waveform(source: str, referer: str | None, is_local: bool) -> dict[str, object]:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("缺少转码组件 ffmpeg，无法生成波形")
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error",
    ]
    if referer and not is_local:
        cmd += ["-headers", f"Referer: {referer}\r\nUser-Agent: {USER_AGENT}\r\n"]
    cmd += [
        "-i", source, "-t", "600", "-vn", "-ac", "1", "-ar", str(_WAVE_SAMPLE_RATE),
        "-f", "s16le", "pipe:1",
    ]
    proc = subprocess.run(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0 or not proc.stdout:
        reason = proc.stderr.decode("utf-8", "ignore").strip().splitlines()
        raise RuntimeError((reason[-1] if reason else "音频解码失败")[:200])
    raw = proc.stdout
    return {
        "status": "ok",
        "peaks": _peaks_from_pcm(raw),
        "duration": round(len(raw) / 2 / _WAVE_SAMPLE_RATE, 2),
        "points": _WAVE_POINTS,
    }


def _write_wave_cache(key: str, data: dict[str, object]) -> None:
    _WAVE_DIR.mkdir(parents=True, exist_ok=True)
    _wave_cache_path(key).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def wave_key(track_id: str = "", url: str = "", path: str = "") -> str:
    """按曲目 ID 缓存：同一首歌换了签名地址仍能命中。"""
    raw = f"track:{track_id}" if track_id else (path or url)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


async def prewarm_from_file(track_id: str, source: str | Path) -> None:
    """试听文件落地后预生成波形；纯本地解码，不占用网络。"""
    key = wave_key(track_id=track_id)
    if await asyncio.to_thread(_read_wave_cache, key) is not None:
        return
    lock = _wave_lock(key)
    async with lock:
        if await asyncio.to_thread(_read_wave_cache, key) is not None:
            return
        try:
            result = await asyncio.to_thread(_decode_waveform, str(source), None, True)
        except Exception:
            return
        try:
            await asyncio.to_thread(_write_wave_cache, key, result)
        except Exception:
            pass


@router.post("/waveform")
async def audio_waveform(request: Request) -> dict[str, object]:
    """波形峰值（240 点）。优先复用试听下载缓存，避免在线音源重复下载。"""
    try:
        body = await request.json()
    except Exception:
        return {"status": "error", "reason": "无效请求"}
    track_id = str(body.get("trackId") or "").strip()
    url = str(body.get("url") or "").strip()
    path = str(body.get("path") or "").strip()
    # 非法 points（非数字/负数/0）不能让接口抛 500；合法值保留，越界夹到可用区间
    try:
        points = int(body.get("points") or _WAVE_POINTS)
    except (TypeError, ValueError, OverflowError):
        points = _WAVE_POINTS
    points = max(8, min(points, 2000))

    cached_audio = cached_file_for_track(track_id) if track_id else None
    referer: str | None = None
    if cached_audio is not None:
        source, is_local = str(cached_audio), True
    elif path:
        if not os.path.isabs(path) or Path(path).suffix.lower() not in _LOCAL_AUDIO_EXTS:
            return {"status": "error", "reason": "无效的本地音频路径"}
        if not os.path.isfile(path):
            return {"status": "error", "reason": "本地音频文件不存在"}
        source, is_local = path, True
    else:
        url = await refresh_outer_url(url)
        parsed = urlparse(url)
        if parsed.scheme not in _ALLOWED_SCHEMES or not parsed.netloc:
            return {"status": "error", "reason": "无效的音频地址"}
        if parsed.path.lower().endswith(".m3u8"):
            return {"status": "error", "reason": "该来源为流媒体，暂不支持波形"}
        source, is_local = url, False
        referer = f"{parsed.scheme}://{parsed.netloc}/"

    key = wave_key(track_id, url, path)
    cached = await asyncio.to_thread(_read_wave_cache, key)
    if cached is not None:
        return {**cached, "cached": True}

    lock = _wave_lock(key)
    async with lock:
        cached = await asyncio.to_thread(_read_wave_cache, key)
        if cached is not None:
            return {**cached, "cached": True}
        try:
            result = await asyncio.to_thread(_decode_waveform, source, referer, is_local)
        except subprocess.TimeoutExpired:
            return {"status": "error", "reason": "波形提取超时，请稍后重试"}
        except Exception as exc:
            return {"status": "error", "reason": str(exc)[:200]}

        if points != _WAVE_POINTS and 8 <= points <= 2000:
            peaks = result["peaks"]
            step = len(peaks) / points
            result["peaks"] = [max(peaks[int(i * step):max(int(i * step) + 1, int((i + 1) * step))]) for i in range(points)]
            result["points"] = points
        try:
            await asyncio.to_thread(_write_wave_cache, key, result)
        except Exception:
            pass
    return {**result, "cached": False}
