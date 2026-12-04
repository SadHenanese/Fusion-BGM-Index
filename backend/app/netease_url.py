"""网易云音乐真实试听地址解析（零第三方依赖）。

用途：网易云的公开试听地址 ``song/media/outer/url?id=xxx.mp3`` 对 VIP / 无版权
曲目只返回 HTML 跳转页，导致"搜得到但播不了、下不了"。这里用网易云客户端
eapi 接口（参数用 AES-128-ECB 签名）实时解析出真实音频地址。

设计要点：
- AES 用纯 Python 实现，不新增 cryptography/pycryptodome 依赖，离线可用。
- 无 Cookie 即可解析标准音质：普通曲目给完整音频，VIP 曲目给 30 秒试听片段。
- 真实地址有时效（约 20 分钟），所以每次播放/下载前调用本模块现解析，天然续期。
- 全部走 app.net 的请求通道（代理回退），与其余平台一致。

代码逻辑参考 MIT 开源项目 Suxiaoqinx/Netease_url 的 eapi 签名方案，
在此做了零依赖与异步化改写。
"""
from __future__ import annotations

import hashlib
import json
import random
import re
import time
from typing import Any

from . import net

# eapi 固定密钥与接口（与网易云 PC 客户端一致）
_AES_KEY = b"e82ckenh8dichen8"
_SONG_URL = "https://interface3.music.163.com/eapi/song/enhance/player/url/v1"
_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154"
)
_OUTER_RE = re.compile(r"music\.163\.com/song/media/outer/url\?.*?\bid=(\d+)", re.I)

# 解析结果短缓存（网易云地址约 20 分钟有效，缓存 5 分钟即可，避免每次拖动进度都请求）
_CACHE_TTL = 300.0
_cache: dict[str, tuple[float, str | None]] = {}


# --------------------------- 纯 Python AES-128-ECB ---------------------------

# AES S-box（256 字节），标准表
_SBOX = bytes.fromhex(
    "637c777bf26b6fc53001672bfed7ab76"
    "ca82c97dfa5947f0add4a2af9ca472c0"
    "b7fd9326363ff7cc34a5e5f171d83115"
    "04c723c31896059a071280e2eb27b275"
    "09832c1a1b6e5aa0523bd6b329e32f84"
    "53d100ed20fcb15b6acbbe394a4c58cf"
    "d0efaafb434d338545f9027f503c9fa8"
    "51a3408f929d38f5bcb6da2110fff3d2"
    "cd0c13ec5f974417c4a77e3d645d1973"
    "60814fdc222a908846eeb814de5e0bdb"
    "e0323a0a4906245cc2d3ac629195e479"
    "e7c8376d8dd54ea96c56f4ea657aae08"
    "ba78252e1ca6b4c6e8dd741f4bbd8b8a"
    "703eb5664803f60e613557b986c11d9e"
    "e1f8981169d98e949b1e87e9ce5528df"
    "8ca1890dbfe6426841992d0fb054bb16"
)


def _xtime(a: int) -> int:
    """GF(2^8) 乘 2。"""
    return ((a << 1) ^ 0x1B) & 0xFF if a & 0x80 else (a << 1) & 0xFF


def _expand_key(key: bytes) -> list[bytes]:
    """AES-128 密钥扩展：生成 11 个 16 字节轮密钥。"""
    words = [list(key[i * 4:i * 4 + 4]) for i in range(4)]
    rcon = 1
    for i in range(4, 44):
        temp = words[i - 1][:]
        if i % 4 == 0:
            temp = temp[1:] + temp[:1]
            temp = [_SBOX[b] for b in temp]
            temp[0] ^= rcon
            rcon = _xtime(rcon)
        words.append([words[i - 4][j] ^ temp[j] for j in range(4)])
    return [bytes(b for w in words[r * 4:r * 4 + 4] for b in w) for r in range(11)]


def _encrypt_block(block: bytes, round_keys: list[bytes]) -> bytes:
    """加密单个 16 字节块（列优先排列）。"""
    s = [b ^ k for b, k in zip(block, round_keys[0])]
    for rnd in range(1, 11):
        s = [_SBOX[b] for b in s]
        # ShiftRows：第 r 行循环左移 r 列
        prev = s[:]
        for r in range(1, 4):
            for c in range(4):
                s[r + 4 * c] = prev[r + 4 * ((c + r) % 4)]
        # MixColumns（最后一轮跳过）
        if rnd != 10:
            for c in range(4):
                a = s[4 * c:4 * c + 4]
                s[4 * c + 0] = _xtime(a[0]) ^ (_xtime(a[1]) ^ a[1]) ^ a[2] ^ a[3]
                s[4 * c + 1] = a[0] ^ _xtime(a[1]) ^ (_xtime(a[2]) ^ a[2]) ^ a[3]
                s[4 * c + 2] = a[0] ^ a[1] ^ _xtime(a[2]) ^ (_xtime(a[3]) ^ a[3])
                s[4 * c + 3] = (_xtime(a[0]) ^ a[0]) ^ a[1] ^ a[2] ^ _xtime(a[3])
        s = [b ^ k for b, k in zip(s, round_keys[rnd])]
    return bytes(s)


def _aes_ecb_hex(plaintext: bytes) -> str:
    """AES-128-ECB + PKCS#7 填充，输出十六进制字符串。"""
    pad = 16 - len(plaintext) % 16
    data = plaintext + bytes([pad]) * pad
    keys = _expand_key(_AES_KEY)
    out = bytearray()
    for i in range(0, len(data), 16):
        out.extend(_encrypt_block(data[i:i + 16], keys))
    return out.hex()


def _encrypt_params(url: str, payload: dict[str, Any]) -> str:
    """构造 eapi 的 ``params``：路径参与 MD5 签名，整体 AES 加密。"""
    path = url.split("://", 1)[-1]
    path = "/" + path.split("/", 1)[1] if "/" in path else "/"
    path = path.replace("/eapi/", "/api/")
    path = path.split("?")[0]
    body = json.dumps(payload, separators=(",", ":"))
    digest = hashlib.md5(f"nobody{path}use{body}md5forencrypt".encode("utf-8")).hexdigest()
    plain = f"{path}-36cd479b6b5-{body}-36cd479b6b5-{digest}"
    return _aes_ecb_hex(plain.encode("utf-8"))


# ------------------------------- 对外接口 -----------------------------------

def song_id_from_outer_url(url: str) -> str | None:
    """从公开试听地址里提取歌曲 ID；不是网易云 outer 地址则返回 None。"""
    m = _OUTER_RE.search(url or "")
    return m.group(1) if m else None


def _remember(song_id: str, url: str | None) -> str | None:
    _cache[song_id] = (time.time(), url)
    return url


def _cached(song_id: str) -> tuple[bool, str | None]:
    item = _cache.get(song_id)
    if not item:
        return False, None
    ts, url = item
    if time.time() - ts > _CACHE_TTL:
        _cache.pop(song_id, None)
        return False, None
    return True, url


async def resolve_song_url(song_id: str, timeout: float = 8.0) -> str | None:
    """解析单首歌的真实音频地址；失败返回 None。带短缓存。"""
    sid = str(song_id).strip()
    if not sid.isdigit():
        return None
    hit, cached_url = _cached(sid)
    if hit:
        return cached_url

    config = {
        "os": "pc", "appver": "8.9.70", "osver": "", "deviceId": "pyncm!",
        "requestId": str(random.randint(20000000, 30000000)),
    }
    payload = {
        "ids": [int(sid)],
        "level": "standard",
        "encodeType": "flac",
        "header": json.dumps(config, separators=(",", ":")),
    }
    params = _encrypt_params(_SONG_URL, payload)
    try:
        resp = await net.post(
            _SONG_URL,
            form_data={"params": params},
            headers={
                "User-Agent": _USER_AGENT,
                "Referer": "https://music.163.com/",
                "Content-Type": "application/x-www-form-urlencoded",
                "Cookie": "os=pc; appver=8.9.70; osver=; deviceId=pyncm!",
            },
            timeout=timeout,
        )
        data = resp.json()
    except Exception:
        # 解析失败不写缓存，下次播放/下载可重试
        return None

    try:
        items = data.get("data") or []
        real = items[0].get("url") if items else None
    except Exception:
        real = None
    return _remember(sid, real if isinstance(real, str) and real.startswith("http") else None)


async def refresh_outer_url(url: str, timeout: float = 8.0) -> str | None:
    """若给定地址是网易云失效的 outer 地址，返回解析出的真实地址；否则原样返回。"""
    sid = song_id_from_outer_url(url)
    if not sid:
        return url
    real = await resolve_song_url(sid, timeout=timeout)
    # 解析失败时保留原地址：外层仍会按老逻辑失败并给出可展示错误，不掩盖问题
    return real or url
