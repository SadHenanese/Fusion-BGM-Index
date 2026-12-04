"""网络工具：按域名智能选择代理/直连，并在失败时自动切换。

背景：BeatStars/Algolia 等域名在部分网络环境下走系统代理反而更慢或超时，
而 content.beatstars.com 这类 CDN 走代理更快。固定用一种方式都不可靠。

策略：
1. 每个域名记住上次成功的方式（进程内缓存，TTL 有效）。
2. 请求失败/超时时，自动用另一种方式重试一次。
3. 绝不修改系统代理设置：只读取 Windows「Internet 选项」代理并显式传给 httpx。
   注意 httpx 的 trust_env 在 Windows 上并不会读取 IE/系统代理，必须显式 proxy=。
4. 支持用户自定义代理（BGM_PROXY）与直连域名白名单（BGM_DIRECT_HOSTS）。
"""
from __future__ import annotations

import asyncio
import os
import time
from typing import Any
from urllib.parse import urlparse

import httpx

from .config import USER_AGENT

# host -> {"mode": bool trust_env, "until": float}
_route_cache: dict[str, dict[str, Any]] = {}
_route_lock = asyncio.Lock()
_clients: dict[tuple[int, bool, str], httpx.AsyncClient] = {}
# 连接池连续传输失败的计数：连坏多次就整池换新，避免半死连接被反复复用
_clients_failures: dict[tuple[int, bool, str], int] = {}
# 正在延迟关闭的旧连接池（避免立刻 aclose 打断同一池里的其它在途请求）
_retiring: set[httpx.AsyncClient] = set()
# create_task 只被事件循环弱引用，延迟关闭任务若被 GC，client.aclose() 永不执行，
# 连接池会永久滞留 _retiring。这里保存强引用直到任务结束。
_retire_tasks: set[asyncio.Task[Any]] = set()
_DISCARD_AFTER_FAILURES = 3
# 这条路"几乎是瞬间失败"的判定阈值：只有这么快才算路由本身不可用，
# 慢（读超时）只能说明对方响应慢，换路重试会把并发量翻倍。
_FAST_FAIL_SECONDS = 0.8
# 建立连接（经系统代理开隧道 + TLS）在冷启动时要 2–6 秒。若它和「等对方返回」
# 共用同一个 2–4 秒预算，用户重启后的第一次搜索必然 ConnectTimeout，表现为
# "刚打开怎么搜都超时、重试一下又好了"。连接阶段单独放宽，读预算保持不变。
CONNECT_TIMEOUT = 5.0
# 旧连接池延迟关闭的宽限期：给同池里的在途请求留出收尾时间。
_RETIRE_GRACE = 2.0

# 默认直连域名：国内可达，走代理常被拖慢或超时或与海外请求竞争通道
DEFAULT_DIRECT_HOSTS = {
    "music.163.com",
    "qq.com",           # QQ音乐搜索/试听：c.y.qq.com、u.y.qq.com、ws.stream.qqmusic.qq.com
    "kugou.com",        # 酷狗搜索/试听：songsearch.kugou.com、m.kugou.com、sharefs.kugou.com
    "kuwo.cn",          # 酷我搜索/试听/封面：search.kuwo.cn、antiserver.kuwo.cn、img1.kuwo.cn
    "algolia.net",      # 覆盖 xxx-dsn.algolia.net（BeatStars 搜索索引）
    "beatstars.com",    # 覆盖 www./content./api. 等子域
    "douyin.com",
}
# 用户可通过环境变量覆盖，逗号分隔
_direct_hosts_config = {
    h.strip().lower()
    for h in os.environ.get("BGM_DIRECT_HOSTS", "").split(",")
    if h.strip()
}
DIRECT_HOSTS = _direct_hosts_config or DEFAULT_DIRECT_HOSTS

ROUTE_TTL = 300  # 5 分钟内复用上次成功方式

_sys_proxy_cache: tuple[str | None, float] = (None, 0.0)
_SYS_PROXY_TTL = 30


def _read_windows_proxy() -> str | None:
    """读取 Windows 系统（Internet 选项）代理，返回 http://host:port 或 None。

    httpx 的 trust_env 只认 HTTP_PROXY/HTTPS_PROXY 环境变量，不读 IE 代理设置，
    因此必须从注册表读取后显式传给 proxy=。
    """
    global _sys_proxy_cache
    now = time.time()
    cached, until = _sys_proxy_cache
    if until > now:
        return cached
    if os.name != "nt":
        _sys_proxy_cache = (None, now + _SYS_PROXY_TTL)
        return None
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ) as key:
            enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
            if not enabled:
                _sys_proxy_cache = (None, now + _SYS_PROXY_TTL)
                return None
            server, _ = winreg.QueryValueEx(key, "ProxyServer")
    except Exception:
        _sys_proxy_cache = (None, now + _SYS_PROXY_TTL)
        return None

    server = str(server or "").strip()
    if not server:
        _sys_proxy_cache = (None, now + _SYS_PROXY_TTL)
        return None

    # 可能是 "host:port"、"http=host:port;https=host:port" 或 "socks=..."
    parts: dict[str, str] = {}
    for seg in server.split(";"):
        seg = seg.strip()
        if not seg:
            continue
        if "=" in seg:
            k, v = seg.split("=", 1)
            parts[k.strip().lower()] = v.strip()
        else:
            parts.setdefault("http", seg)
    entry = parts.get("https") or parts.get("http") or next(iter(parts.values()), "")
    if not entry:
        _sys_proxy_cache = (None, now + _SYS_PROXY_TTL)
        return None
    if "://" not in entry:
        entry = "http://" + entry
    _sys_proxy_cache = (entry, now + _SYS_PROXY_TTL)
    return entry


def system_proxy() -> str | None:
    """当前可用的系统代理地址（仅 Windows 注册表；不修改任何设置）。"""
    return _read_windows_proxy()


def _proxy_for(use_proxy: bool) -> str | None:
    """返回本次请求应显式使用的代理地址；None 表示不代理（直连）。"""
    if not use_proxy:
        return None
    custom_proxy = os.environ.get("BGM_PROXY", "").strip()
    if custom_proxy:
        return custom_proxy
    # 已设置标准代理环境变量时交给 httpx trust_env 处理
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        if os.environ.get(key):
            return None
    return system_proxy()



def _host_of(url: str) -> str:
    return (urlparse(url).hostname or "").lower()


def _is_direct_host(host: str) -> bool:
    for suffix in DIRECT_HOSTS:
        if host == suffix or host.endswith("." + suffix):
            return True
    return False


def _preferred_trust_env(host: str) -> bool:
    """返回该域名首选的 trust_env。True=走系统代理，False=强制直连。"""
    cached = _route_cache.get(host)
    if cached and cached["until"] > time.time():
        return cached["mode"]
    # 国内可达域名默认直连，其余走系统代理（墙外平台需要）
    return not _is_direct_host(host)


async def _remember(host: str, trust_env: bool) -> None:
    async with _route_lock:
        _route_cache[host] = {"mode": trust_env, "until": time.time() + ROUTE_TTL}


def _client_key(trust_env: bool) -> tuple[int, bool, str]:
    """连接池缓存键：事件循环 + 代理模式 + 代理地址。"""
    proxy = _proxy_for(trust_env)
    return (id(asyncio.get_running_loop()), bool(trust_env and proxy is None), proxy or "")


def _get_client(trust_env: bool) -> httpx.AsyncClient:
    """复用同一条网络路径上的连接池，避免每次搜索都重新握手。

    音源搜索会并发请求同一域名的多个关键词；若每个请求都新建
    AsyncClient，TLS/代理握手会占掉数百毫秒到数秒。这里按
    「事件循环 + 代理模式 + 代理地址」复用客户端，超时仍按单次请求覆盖。
    """
    key = _client_key(trust_env)
    client = _clients.get(key)
    if client is None or client.is_closed:
        proxy = _proxy_for(trust_env)
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(30.0),
            trust_env=bool(trust_env and proxy is None),
            follow_redirects=True,
            headers={"User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"},
            proxy=proxy,
            limits=httpx.Limits(max_connections=60, max_keepalive_connections=25, keepalive_expiry=45.0),
        )
        _clients[key] = client
        _clients_failures.pop(key, None)
    return client


def _timeout_for(budget: float) -> httpx.Timeout:
    """把调用方给的预算当作「等对方返回」的上限，连接阶段单独放宽。

    httpx 的 float 超时会对 connect/read/write/pool 每个阶段都生效，
    于是"平台预算 2.5 秒"实际等于"建连也只给 2.5 秒"，冷启动必然失败。
    """
    read = max(0.5, float(budget))
    return httpx.Timeout(
        connect=max(read, CONNECT_TIMEOUT),
        read=read, write=read, pool=read,
    )


async def _retire_client(client: httpx.AsyncClient) -> None:
    """延迟关闭旧连接池，避免把同一池里正在收尾的请求一起打断。"""
    await asyncio.sleep(_RETIRE_GRACE)
    _retiring.discard(client)
    try:
        await client.aclose()
    except Exception:
        pass


async def _discard_client(trust_env: bool) -> None:
    """丢弃当前网络路径的连接池。

    系统代理重启、VPN 切换、睡眠唤醒后，旧连接会变成"半死"状态：
    还能被复用来发请求，却永远收不到响应。此时必须整池换新，
    否则后续每个请求都会撞在坏连接上，表现为全平台超时。

    注意：这里是"摘牌 + 延迟关闭"，不是立刻 aclose——立刻关闭会打断
    同一连接池里其它平台的在途请求，把单点故障放大成全平台失败。
    """
    key = _client_key(trust_env)
    _clients_failures.pop(key, None)
    client = _clients.pop(key, None)
    if client is None:
        return
    _retiring.add(client)
    task = asyncio.create_task(_retire_client(client))
    _retire_tasks.add(task)
    task.add_done_callback(_retire_tasks.discard)


async def request(
    method: str,
    url: str,
    *,
    timeout: float = 12.0,
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    form_data: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
    auth: tuple[str, str] | None = None,
    auto_fallback: bool = True,
) -> httpx.Response:
    """发起请求，仅在「网络传输层失败」时自动切换代理/直连重试一次。

    重要：HTTP 4xx/5xx 是服务器已响应的正常结果（如 400=参数错误、401=需鉴权），
    说明网络是通的，绝不能因此切换代理/直连，否则会把可达的海外站点误判为不可达。
    这类响应原样返回，由适配器自行解析并给出准确提示。
    """
    host = _host_of(url)
    first = _preferred_trust_env(host)
    modes = [first, not first] if auto_fallback else [first]
    last_exc: Exception | None = None

    for index, trust_env in enumerate(modes):
        started = time.perf_counter()
        try:
            client = _get_client(trust_env)
            resp = await client.request(
                method, url,
                timeout=_timeout_for(timeout),
                headers=headers,
                json=json_body,
                data=form_data,
                params=params,
                auth=auth,
            )
            # 收到任何 HTTP 响应都视为网络可达，直接返回（含 4xx/5xx）
            _clients_failures.pop(_client_key(trust_env), None)
            await _remember(host, trust_env)
            return resp
        except httpx.TransportError as exc:
            last_exc = exc
            elapsed = time.perf_counter() - started
            key = _client_key(trust_env)
            # 只有"几乎瞬间失败"或连接类错误才说明这条连接已经废了。
            # 慢慢等到的读超时只代表对方响应慢（例如 BeatStars 本身要 5 秒），
            # 不能因此把共享连接池换掉——换池会打断其它平台的在途请求。
            pool_suspect = (
                not isinstance(exc, httpx.TimeoutException)
                or elapsed < _FAST_FAIL_SECONDS
            )
            if pool_suspect:
                failures = _clients_failures.get(key, 0) + 1
                _clients_failures[key] = failures
                if failures >= _DISCARD_AFTER_FAILURES:
                    await _discard_client(trust_env)
            else:
                _clients_failures[key] = 0
            # 换另一条路重试的条件：这条路几乎是瞬间失败的（路由/代理不可用），
            # 或者直接是连接类错误。读超时只代表"对方慢"，再换路重试会让
            # 同时在网的请求翻倍——正是它把连接池拖到全平台超时。
            retryable = (
                elapsed < _FAST_FAIL_SECONDS
                or isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout,
                                    httpx.ProxyError, httpx.RemoteProtocolError))
            )
            if index + 1 < len(modes) and retryable:
                continue
            raise exc
        except Exception as exc:
            # 其余异常（如参数错误）不切换，直接抛出
            raise exc

    assert last_exc is not None
    raise last_exc


async def get(url: str, **kwargs: Any) -> httpx.Response:
    return await request("GET", url, **kwargs)


async def post(url: str, **kwargs: Any) -> httpx.Response:
    return await request("POST", url, **kwargs)


async def warmup(urls: list[str], timeout: float = 6.0) -> dict[str, Any]:
    """后台预热连接：提前把代理隧道/TLS 建好。

    冷启动时经系统代理连一个从没访问过的域名要 2–6 秒，而平台预算是 3–4 秒；
    用户打开应用后的第一次搜索因此很容易整片超时。启动时先把各平台探测地址
    各打通一次，第一次搜索就用上热连接。
    """
    targets = [u for u in dict.fromkeys(urls) if u]

    async def one(url: str) -> dict[str, Any]:
        started = time.perf_counter()
        try:
            resp = await request(
                "GET", url, timeout=timeout,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json,*/*"},
                auto_fallback=False,
            )
            return {"url": url, "ok": resp.status_code < 500,
                    "status": resp.status_code,
                    "ms": int((time.perf_counter() - started) * 1000)}
        except Exception as exc:
            return {"url": url, "ok": False, "error": type(exc).__name__,
                    "ms": int((time.perf_counter() - started) * 1000)}

    results = await asyncio.gather(*(one(u) for u in targets)) if targets else []
    return {
        "hosts": len(results),
        "ok": sum(1 for r in results if r["ok"]),
        "results": results,
    }


async def close_clients() -> None:
    """应用退出时关闭复用连接池，避免测试/重启时进程悬挂。"""
    for client in list(_clients.values()) + list(_retiring):
        try:
            await client.aclose()
        except Exception:
            pass
    _clients.clear()
    _retiring.clear()
    _clients_failures.clear()
