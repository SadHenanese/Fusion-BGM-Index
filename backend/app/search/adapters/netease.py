"""网易云音乐 Adapter — 真实公开搜索接口 + 真实公开试听地址。"""
from __future__ import annotations

import json
from typing import Any

from ... import net
from ...config import MAX_RESULTS_PER_PLATFORM
from .base import AdapterContext, AdapterError, BaseAdapter, normalize_track

# 注意：不要用 /api/search/get/web。该变体对同一 IP 很快就会返回
# HTTP 200 + {"code":405,"msg":"操作频繁，请稍候再试"}，解析后等于"0 条结果"，
# 会让整个平台静默消失。老接口 /api/search/get 稳定可用（单曲/歌单均支持）。
API = "https://music.163.com/api/search/get"
PLAYLIST_SEARCH = API  # 同一接口，type=1000 搜歌单
PLAYLIST_DETAIL = "https://music.163.com/api/playlist/detail"
SONG_DETAIL = "https://music.163.com/api/song/detail"
PREVIEW = "https://music.163.com/song/media/outer/url?id={id}.mp3"

# 配乐类关键词：命中时从真实配乐歌单补充曲目（都是可试听的纯音乐/配乐）
SCORE_KEYWORDS = (
    "配乐", "bgm", "纯音乐", "背景音乐", "轻音乐", "ost", "原声",
    "电影音乐", "插曲", "钢琴曲", "古风", "氛围", "instrumental",
)


def _is_score_query(keyword: str) -> bool:
    k = keyword.lower()
    return any(w in k for w in SCORE_KEYWORDS)


class NetEaseAdapter(BaseAdapter):
    platform_id = "netease"

    def _headers(self) -> dict[str, str]:
        """带上 Referer：网易云对没有来源页的请求更容易判定为爬虫。"""
        h = self.ctx.request_headers()
        h.setdefault("Referer", "https://music.163.com/")
        return h

    @staticmethod
    def _payload(resp: Any, what: str) -> dict[str, Any]:
        """解析响应并把接口级错误码转成明确的失败，而不是"0 条结果"。"""
        try:
            data = resp.json()
        except Exception as exc:
            raise AdapterError(f"网易云音乐{what}返回非 JSON 内容（HTTP {resp.status_code}）: {exc}") from exc
        if not isinstance(data, dict):
            raise AdapterError(f"网易云音乐{what}返回格式异常（HTTP {resp.status_code}）")
        code = data.get("code")
        # code=200 为正常；该接口在无结果时也可能不带 code，按空结果处理
        if code not in (None, 200):
            detail = data.get("msg") or data.get("message") or f"code={code}"
            raise AdapterError(f"网易云音乐{what}被拒绝：{detail}（HTTP {resp.status_code}）")
        return data

    async def search(self, keyword: str, filters: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        limit = max(1, min(int((filters or {}).get("limit", MAX_RESULTS_PER_PLATFORM)), 60))
        offset = max(0, int((filters or {}).get("offset", 0)))
        # 多取一些再过滤付费曲目，保证最终返回数量
        fetch_limit = min(80, limit * 2)
        params = {
            "s": keyword,
            "type": 1,  # 单曲
            "offset": offset,
            "limit": fetch_limit,
        }
        try:
            resp = await net.get(API, params=params, timeout=self.ctx.timeout,
                                 headers=self._headers())
            data = self._payload(resp, "搜索")
        except AdapterError:
            raise
        except Exception as exc:
            raise AdapterError(f"网易云音乐请求失败（已尝试代理与直连）: {exc}") from exc

        songs = (data.get("result") or {}).get("songs") or []
        # 网易云会把 3 词以上的场景词当成整串短语匹配，"雨夜 悬疑 钢琴" 直接 0 条，
        # 而"雨夜 悬疑"/"悬疑 钢琴"各有 10 条。多词场景检索是本应用的核心用法，
        # 这里用 2 词兜底重查一次（接口很快，代价约 100ms）。
        if not songs:
            tokens = [t for t in keyword.replace("\u3000", " ").split() if t]
            for alt in (tokens[-2:], tokens[:2]):
                alt_kw = " ".join(alt)
                if len(alt) < 2 or alt_kw == keyword:
                    continue
                try:
                    r2 = await net.get(API, params={**params, "s": alt_kw},
                                       timeout=self.ctx.timeout, headers=self._headers())
                    d2 = self._payload(r2, "搜索")
                except Exception:
                    continue
                songs = (d2.get("result") or {}).get("songs") or []
                if songs:
                    break
        tracks: list[dict[str, Any]] = []
        for song in songs:
            # fee=1 为付费/VIP 曲目，其 outer 地址返回 HTML 而非音频，无法试听，直接跳过
            if song.get("fee") == 1:
                continue
            artists = song.get("artists") or song.get("ar") or []
            artist = ", ".join(a.get("name", "") for a in artists if a.get("name"))
            album = song.get("album") or song.get("al") or {}
            cover = album.get("picUrl") or song.get("picUrl")
            if cover:
                cover = f"{cover}?param=300y300"
            duration_ms = song.get("duration")
            song_id = song.get("id")
            if not song_id:
                continue
            tracks.append(
                normalize_track(
                    platform=self.platform_id,
                    raw_id=str(song_id),
                    title=song.get("name", ""),
                    artist=artist,
                    cover=cover,
                    duration=(duration_ms / 1000) if duration_ms else None,
                    preview_url=PREVIEW.format(id=song_id),
                    source_url=f"https://music.163.com/#/song?id={song_id}",
                    risk=self.config.get("risk", "high"),
                    extra={
                        "album": album.get("name", ""),
                        "fee": song.get("fee"),
                        "alias": song.get("alias") or [],
                        "songId": str(song_id),
                    },
                )
            )
        # 配乐类查询：从真实配乐歌单补充可试听单曲，丰富配乐结果
        if _is_score_query(keyword):
            try:
                extra = await self._search_score_playlists(keyword, limit)
                seen = {t["id"] for t in tracks}
                tracks.extend(t for t in extra if t["id"] not in seen)
            except Exception:
                pass  # 补充失败不影响主搜索结果
        await self._fill_covers(tracks)
        return tracks[:limit]

    async def _fill_covers(self, tracks: list[dict[str, Any]]) -> None:
        """搜索接口不返回 album.picUrl，用 song/detail 批量补齐封面（每批 10 个）。"""
        missing = [t for t in tracks if not t.get("cover") and (t.get("extra") or {}).get("songId")]
        ids = list(dict.fromkeys(str((t.get("extra") or {}).get("songId")) for t in missing))
        if not ids:
            return
        covers: dict[str, str] = {}
        for i in range(0, len(ids), 10):
            batch = ids[i:i + 10]
            try:
                resp = await net.get(
                    SONG_DETAIL,
                    params={"ids": json.dumps(batch, separators=(",", ":"))},
                    timeout=self.ctx.timeout,
                    headers=self._headers(),
                )
                data = self._payload(resp, "封面")
                for song in data.get("songs") or []:
                    album = song.get("album") or {}
                    pic = album.get("picUrl") or song.get("picUrl")
                    if pic:
                        covers[str(song.get("id"))] = f"{pic}?param=300y300"
            except Exception:
                continue
        if not covers:
            return
        for t in tracks:
            if t.get("cover"):
                continue
            sid = str((t.get("extra") or {}).get("songId") or "")
            if sid in covers:
                t["cover"] = covers[sid]

    async def _search_score_playlists(self, keyword: str, limit: int) -> list[dict[str, Any]]:
        """搜索相关配乐歌单，展开前 2 个歌单的曲目（均为真实可试听流）。"""
        try:
            r = await net.get(
                PLAYLIST_SEARCH, params={"s": keyword, "type": 1000, "limit": 3},
                timeout=self.ctx.timeout, headers=self._headers(),
            )
            data = self._payload(r, "歌单搜索")
            playlists = (data.get("result") or {}).get("playlists") or []
        except Exception:
            return []

        tracks: list[dict[str, Any]] = []
        for pl in playlists[:2]:
            pid = pl.get("id")
            if not pid:
                continue
            try:
                d = await net.get(
                    PLAYLIST_DETAIL, params={"id": pid},
                    timeout=self.ctx.timeout, headers=self._headers(),
                )
                data = self._payload(d, "歌单详情")
                songs = (data.get("result") or {}).get("tracks") or []
            except Exception:
                continue
            for song in songs[:max(1, limit // 2)]:
                sid = song.get("id")
                if not sid or song.get("fee") == 1:  # 过滤付费不可播曲目
                    continue
                artists = song.get("artists") or song.get("ar") or []
                artist = ", ".join(a.get("name", "") for a in artists if a.get("name"))
                album = song.get("album") or song.get("al") or {}
                cover = album.get("picUrl")
                if cover:
                    cover = f"{cover}?param=300y300"
                duration = song.get("duration")
                tracks.append(
                    normalize_track(
                        platform=self.platform_id,
                        raw_id=f"pl{pid}_{sid}",  # 与单曲搜索区分，避免 id 冲突
                        title=song.get("name", ""),
                        artist=artist,
                        cover=cover,
                        duration=(duration / 1000) if duration else None,
                        preview_url=PREVIEW.format(id=sid),
                        source_url=f"https://music.163.com/#/song?id={sid}",
                        risk=self.config.get("risk", "high"),
                        extra={
                            "album": album.get("name", ""),
                            "fromPlaylist": pl.get("name", ""),
                            "playlistId": pid,
                            "songId": str(sid),
                        },
                    )
                )
        return tracks
