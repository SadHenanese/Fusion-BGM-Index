"""本地媒体工具：转码组件的定位在音频代理与文件下载两处共用。"""
from __future__ import annotations

import os
import shutil


def find_ffmpeg() -> str | None:
    """优先使用 PATH 中的 ffmpeg，其次回落到底座的捆绑目录。"""
    path = shutil.which("ffmpeg")
    if path:
        return path
    home = os.environ.get("USERPROFILE", "")
    for rel in (
        r".workbuddy-ai\binaries\ffmpeg\bin\ffmpeg.exe",
        r".workbuddy-ai\binaries\ffmpeg\bin\ffmpeg",
    ):
        candidate = os.path.join(home, rel)
        if os.path.exists(candidate):
            return candidate
    return None


def find_ffprobe() -> str | None:
    """ffprobe 通常与 ffmpeg 捆绑在同一目录；用于读取本地素材元数据。"""
    path = shutil.which("ffprobe")
    if path:
        return path
    ffmpeg = find_ffmpeg()
    if ffmpeg:
        sibling = os.path.join(os.path.dirname(ffmpeg), "ffprobe.exe")
        if os.path.exists(sibling):
            return sibling
        sibling = os.path.join(os.path.dirname(ffmpeg), "ffprobe")
        if os.path.exists(sibling):
            return sibling
    return None
