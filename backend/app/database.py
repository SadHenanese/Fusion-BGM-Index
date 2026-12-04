"""SQLite 持久化层：搜索缓存、收藏夹、收藏、搜索历史、结果快照。"""
from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

import aiosqlite

from .config import DB_PATH

SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    platform TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    cover TEXT,
    duration REAL,
    bpm REAL,
    musical_key TEXT,
    preview_url TEXT,
    preview_supported INTEGER NOT NULL DEFAULT 0,
    source_url TEXT NOT NULL,
    risk TEXT NOT NULL,
    extra TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS search_cache (
    cache_key TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'candidate',
    created_at INTEGER NOT NULL,
    UNIQUE(track_id)
);

CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    keyword TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

-- 索引：这些列在每次搜索/收藏操作时被 WHERE 扫描，旧库补建不影响数据
CREATE INDEX IF NOT EXISTS idx_history_keyword ON history(keyword);
CREATE INDEX IF NOT EXISTS idx_cache_created ON search_cache(created_at);
CREATE INDEX IF NOT EXISTS idx_favorites_folder ON favorites(folder_id);
CREATE INDEX IF NOT EXISTS idx_tracks_updated ON tracks(updated_at);
"""

_conn: aiosqlite.Connection | None = None
# 单连接被所有请求共享；aiosqlite 虽把 SQL 串行投递到专用线程，但
# 多步骤写事务（如导入备份的 DELETE+INSERT+commit）之间会让出事件循环，
# 并发时另一请求的事务会插进来，导致半截状态或重复数据。
# 用一把锁把整个 db() 会话串行化，确保每个函数的读-改-写-提交是原子的。
_db_lock = asyncio.Lock()


async def init_db() -> None:
    global _conn
    _conn = await aiosqlite.connect(str(DB_PATH))
    _conn.row_factory = aiosqlite.Row
    await _conn.executescript(SCHEMA)
    # 兼容旧库：为已存在的 favorites 表补上项目状态与备注列
    await _ensure_column(_conn, "favorites", "note", "TEXT NOT NULL DEFAULT ''")
    await _ensure_column(_conn, "favorites", "status", "TEXT NOT NULL DEFAULT 'candidate'")
    await _conn.commit()
    # 默认收藏夹
    await _conn.execute(
        "INSERT OR IGNORE INTO folders (name, created_at) VALUES (?, ?)",
        ("我的收藏", int(time.time())),
    )
    await _conn.commit()


async def _ensure_column(conn: aiosqlite.Connection, table: str, column: str, ddl: str) -> None:
    """SQLite 没有 ADD COLUMN IF NOT EXISTS，用 PRAGMA 判断后迁移。"""
    cur = await conn.execute(f"PRAGMA table_info({table})")
    columns = {row["name"] for row in await cur.fetchall()}
    if column not in columns:
        await conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


async def close_db() -> None:
    global _conn
    if _conn is not None:
        await _conn.close()
        _conn = None


@asynccontextmanager
async def db() -> AsyncIterator[aiosqlite.Connection]:
    # 串行化：拿到锁之前不会让出连接，多步事务之间不会被其它请求插入
    async with _db_lock:
        if _conn is None:
            await init_db()
        assert _conn is not None
        yield _conn


# ---------- 搜索缓存 ----------
async def cache_get(key: str, ttl: int) -> list[dict[str, Any]] | None:
    async with db() as conn:
        cur = await conn.execute(
            "SELECT payload, created_at FROM search_cache WHERE cache_key=?", (key,)
        )
        row = await cur.fetchone()
    if not row:
        return None
    if time.time() - row["created_at"] > ttl:
        await cache_delete(key)
        return None
    try:
        return json.loads(row["payload"])
    except Exception:
        return None


async def cache_set(key: str, payload: list[dict[str, Any]]) -> None:
    async with db() as conn:
        await conn.execute(
            "INSERT OR REPLACE INTO search_cache (cache_key, payload, created_at) VALUES (?,?,?)",
            (key, json.dumps(payload, ensure_ascii=False), int(time.time())),
        )
        await conn.commit()


async def cache_delete(key: str) -> None:
    async with db() as conn:
        await conn.execute("DELETE FROM search_cache WHERE cache_key=?", (key,))
        await conn.commit()


async def cache_clear_expired(ttl: int) -> None:
    async with db() as conn:
        await conn.execute("DELETE FROM search_cache WHERE created_at < ?", (int(time.time()) - ttl,))
        await conn.commit()


# ---------- 结果快照（供收藏使用） ----------
# tracks 表只被收藏列表 JOIN 读取；搜索写入的未收藏快照是孤儿数据，
# 长时间使用会持续膨胀（实测一次搜索 176 行、日积月累上万行）。定期清理。
_last_orphan_cleanup = 0.0
_ORPHAN_CLEANUP_INTERVAL = 600.0


async def upsert_tracks(tracks: list[dict[str, Any]]) -> None:
    if not tracks:
        return
    now = int(time.time())
    rows = [
        (
            t.get("id"), t.get("platform"), t.get("title", ""), t.get("artist", ""),
            t.get("cover"), t.get("duration"), t.get("bpm"), t.get("key"),
            t.get("previewUrl"), 1 if t.get("previewSupported") else 0,
            t.get("sourceUrl", ""), t.get("risk", "high"),
            json.dumps(t.get("extra", {}), ensure_ascii=False), now,
        )
        for t in tracks
    ]
    async with db() as conn:
        # 一次 executemany，避免逐条往返（一次搜索可能写入上百条快照）
        await conn.executemany(
            """INSERT INTO tracks
            (id, platform, title, artist, cover, duration, bpm, musical_key,
             preview_url, preview_supported, source_url, risk, extra, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
             platform=excluded.platform, title=excluded.title, artist=excluded.artist,
             cover=excluded.cover, duration=excluded.duration, bpm=excluded.bpm,
             musical_key=excluded.musical_key, preview_url=excluded.preview_url,
             preview_supported=excluded.preview_supported, source_url=excluded.source_url,
             risk=excluded.risk, extra=excluded.extra, updated_at=excluded.updated_at""",
            rows,
        )
        # 每 10 分钟清理一次孤儿快照：只删未被收藏且超过 1 小时的，
        # 保留最近搜索结果以免用户还没点收藏就被删掉。
        global _last_orphan_cleanup
        if now - _last_orphan_cleanup >= _ORPHAN_CLEANUP_INTERVAL:
            await conn.execute(
                """DELETE FROM tracks
                WHERE updated_at < ?
                  AND id NOT IN (SELECT track_id FROM favorites)""",
                (now - 3600,),
            )
            _last_orphan_cleanup = now
        await conn.commit()


def _row_to_track(row: Any) -> dict[str, Any]:
    try:
        extra = json.loads(row["extra"] or "{}")
    except Exception:
        extra = {}
    key_value = row["musical_key"]
    if isinstance(key_value, str) and key_value.strip().lower() in {"none", "null", "n/a", "na", "-", "--", ""}:
        key_value = None
    track = {
        "id": row["id"],
        "platform": row["platform"],
        "title": row["title"],
        "artist": row["artist"],
        "cover": row["cover"],
        "duration": row["duration"],
        "bpm": row["bpm"],
        "key": key_value,
        "previewUrl": row["preview_url"],
        "previewSupported": bool(row["preview_supported"]),
        "sourceUrl": row["source_url"],
        "risk": row["risk"],
        "extra": extra,
    }
    # 收藏列表会额外带出项目字段，搜索结果快照则没有
    keys = row.keys() if hasattr(row, "keys") else []
    if "favorite_status" in keys:
        track["favoriteStatus"] = row["favorite_status"] or "candidate"
    if "favorite_note" in keys:
        track["favoriteNote"] = row["favorite_note"] or ""
    if "favorited_at" in keys:
        track["favoritedAt"] = row["favorited_at"]
    return track


# ---------- 收藏夹 / 收藏 ----------
async def list_folders() -> list[dict[str, Any]]:
    async with db() as conn:
        cur = await conn.execute(
            """SELECT f.id, f.name, f.created_at, COUNT(fa.id) AS count
               FROM folders f LEFT JOIN favorites fa ON fa.folder_id=f.id
               GROUP BY f.id ORDER BY f.id"""
        )
        rows = await cur.fetchall()
    return [{"id": r["id"], "name": r["name"], "count": r["count"]} for r in rows]


async def create_folder(name: str) -> dict[str, Any]:
    async with db() as conn:
        cur = await conn.execute(
            "INSERT INTO folders (name, created_at) VALUES (?,?)", (name, int(time.time()))
        )
        await conn.commit()
        fid = cur.lastrowid
    return {"id": fid, "name": name, "count": 0}


async def rename_folder(folder_id: int, name: str) -> dict[str, Any]:
    async with db() as conn:
        cur = await conn.execute("SELECT id FROM folders WHERE id=?", (folder_id,))
        if not await cur.fetchone():
            return {"error": "收藏夹不存在"}
        cur = await conn.execute(
            "SELECT id FROM folders WHERE name=? AND id<>?", (name, folder_id)
        )
        if await cur.fetchone():
            return {"error": "已有同名收藏夹"}
        await conn.execute("UPDATE folders SET name=? WHERE id=?", (name, folder_id))
        await conn.commit()
    return {"id": folder_id, "name": name}


async def update_favorite_meta(
    track_id: str,
    status: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    allowed = {"candidate", "selected", "used", "archived"}
    async with db() as conn:
        cur = await conn.execute("SELECT id FROM favorites WHERE track_id=?", (track_id,))
        if not await cur.fetchone():
            return {"error": "该曲目不在收藏中"}
        updates: list[str] = []
        params: list[Any] = []
        if status is not None:
            if status not in allowed:
                return {"error": "无效的收藏状态"}
            updates.append("status=?")
            params.append(status)
        if note is not None:
            updates.append("note=?")
            params.append(str(note)[:2000])
        if not updates:
            return {"ok": True}
        params.append(track_id)
        await conn.execute(
            f"UPDATE favorites SET {', '.join(updates)} WHERE track_id=?", params
        )
        await conn.commit()
    return {"ok": True}


async def bulk_update_favorite_status(track_ids: list[str], status: str) -> dict[str, Any]:
    allowed = {"candidate", "selected", "used", "archived"}
    if status not in allowed:
        return {"error": "无效的收藏状态"}
    ids = [str(x) for x in track_ids if str(x).strip()][:500]
    if not ids:
        return {"error": "没有选中曲目"}
    placeholders = ",".join("?" for _ in ids)
    async with db() as conn:
        cur = await conn.execute(
            f"UPDATE favorites SET status=? WHERE track_id IN ({placeholders})",
            [status, *ids],
        )
        await conn.commit()
        updated = cur.rowcount or 0
    return {"ok": True, "updated": updated}


async def delete_folder(folder_id: int) -> None:
    async with db() as conn:
        await conn.execute("DELETE FROM folders WHERE id=?", (folder_id,))
        await conn.commit()


async def add_favorite(track: dict[str, Any], folder_id: int | None = None) -> None:
    await upsert_tracks([track])
    async with db() as conn:
        if folder_id is None:
            cur = await conn.execute("SELECT id FROM folders ORDER BY id LIMIT 1")
            row = await cur.fetchone()
            folder_id = row["id"] if row else None
        await conn.execute(
            """INSERT INTO favorites (track_id, folder_id, note, status, created_at)
               VALUES (?,?,'','candidate',?)
               ON CONFLICT(track_id) DO UPDATE SET folder_id=excluded.folder_id""",
            (track["id"], folder_id, int(time.time())),
        )
        await conn.commit()


async def remove_favorites(track_ids: list[str]) -> int:
    """批量删除收藏；单条删除仍走 remove_favorite。"""
    ids = [str(x) for x in track_ids if x]
    if not ids:
        return 0
    async with db() as conn:
        cur = await conn.executemany(
            "DELETE FROM favorites WHERE track_id=?",
            [(track_id,) for track_id in ids],
        )
        await conn.commit()
        # 只统计真正删掉的条目；不能把不存在的 ID 也算进去
        return cur.rowcount or 0


async def remove_favorite(track_id: str) -> None:
    async with db() as conn:
        await conn.execute("DELETE FROM favorites WHERE track_id=?", (track_id,))
        await conn.commit()


async def list_favorite_ids() -> list[str]:
    """全部收藏的曲目 ID（跨收藏夹），用于搜索结果里的收藏心形状态。"""
    async with db() as conn:
        cur = await conn.execute("SELECT track_id FROM favorites")
        rows = await cur.fetchall()
    return [r["track_id"] for r in rows]


async def list_favorites(folder_id: int | None = None, keyword: str = "") -> list[dict[str, Any]]:
    sql = """SELECT t.*, fa.note AS favorite_note, fa.status AS favorite_status,
                    fa.created_at AS favorited_at
             FROM tracks t JOIN favorites fa ON fa.track_id=t.id"""
    params: list[Any] = []
    if folder_id is not None:
        sql += " WHERE fa.folder_id=?"
        params.append(folder_id)
    if keyword:
        sql += " AND" if "WHERE" in sql else " WHERE"
        sql += " (t.title LIKE ? OR t.artist LIKE ?)"
        params.extend([f"%{keyword}%", f"%{keyword}%"])
    sql += " ORDER BY fa.created_at DESC"
    async with db() as conn:
        cur = await conn.execute(sql, params)
        rows = await cur.fetchall()
    return [_row_to_track(r) for r in rows]


# ---------- 搜索历史 ----------
async def add_history(keyword: str) -> None:
    if not keyword.strip():
        return
    async with db() as conn:
        # 同一检索词只保留最近一次，避免场景预设反复点击把历史刷成重复列表
        await conn.execute(
            "DELETE FROM history WHERE keyword=?",
            (keyword,),
        )
        await conn.execute(
            "INSERT INTO history (keyword, created_at) VALUES (?,?)", (keyword, int(time.time()))
        )
        # 保留最近 200 条
        await conn.execute(
            "DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY id DESC LIMIT 200)"
        )
        await conn.commit()


async def list_history(limit: int = 30) -> list[dict[str, Any]]:
    async with db() as conn:
        cur = await conn.execute(
            "SELECT keyword, MAX(created_at) AS created_at, MAX(id) AS last_id "
            "FROM history GROUP BY keyword ORDER BY last_id DESC LIMIT ?", (limit,)
        )
        rows = await cur.fetchall()
    return [{"keyword": r["keyword"], "createdAt": r["created_at"]} for r in rows]


async def clear_history() -> None:
    async with db() as conn:
        await conn.execute("DELETE FROM history")
        await conn.commit()


# ---------- 歌单备份 / 恢复 ----------
async def backup_snapshot() -> dict[str, Any]:
    """导出收藏夹、收藏曲目、状态与备注的完整快照（JSON 可移植）。"""
    async with db() as conn:
        cur = await conn.execute("SELECT id, name FROM folders ORDER BY id")
        folders = [{"id": r["id"], "name": r["name"]} for r in await cur.fetchall()]
        cur = await conn.execute(
            """SELECT t.*, fa.note AS favorite_note, fa.status AS favorite_status,
                      fa.created_at AS favorited_at, fa.folder_id AS folder_id,
                      f.name AS folder_name
               FROM favorites fa JOIN tracks t ON t.id=fa.track_id
               LEFT JOIN folders f ON f.id=fa.folder_id
               ORDER BY fa.created_at DESC"""
        )
        rows = await cur.fetchall()
    items = []
    for row in rows:
        track = _row_to_track(row)
        items.append({
            **track,
            "folderName": row["folder_name"] or "我的收藏",
            "folderId": row["folder_id"],
        })
    return {"version": 1, "exportedAt": int(time.time()), "folders": folders, "favorites": items}


async def import_backup(data: dict[str, Any], mode: str = "merge") -> dict[str, Any]:
    """从 JSON 快照恢复歌单。merge 保留现有内容，replace 先清空再导入。"""
    raw_folders = data.get("folders")
    raw_items = data.get("favorites")
    if not isinstance(raw_folders, list) or not isinstance(raw_items, list):
        return {"error": "备份文件格式不正确"}

    now = int(time.time())
    async with db() as conn:
        if mode == "replace":
            await conn.execute("DELETE FROM favorites")
            await conn.execute("DELETE FROM folders")
            await conn.execute(
                "INSERT INTO folders (id, name, created_at) VALUES (1, '我的收藏', ?)", (now,)
            )
            await conn.commit()

        name_to_id: dict[str, int] = {}
        for folder in raw_folders:
            if not isinstance(folder, dict):
                continue
            name = str(folder.get("name") or "").strip()[:40]
            if not name:
                continue
            cur = await conn.execute("SELECT id FROM folders WHERE name=?", (name,))
            row = await cur.fetchone()
            if row:
                name_to_id[name] = int(row["id"])
            else:
                cur = await conn.execute(
                    "INSERT INTO folders (name, created_at) VALUES (?,?)", (name, now)
                )
                await conn.commit()
                name_to_id[name] = int(cur.lastrowid)

        cur = await conn.execute("SELECT id FROM folders ORDER BY id LIMIT 1")
        default = await cur.fetchone()
        default_id = int(default["id"]) if default else None

    allowed = {"candidate", "selected", "used", "archived"}
    tracks: list[dict[str, Any]] = []
    entries: list[tuple[str, str | None, str, str, int]] = []
    skipped = 0
    for item in raw_items:
        if not isinstance(item, dict):
            skipped += 1
            continue
        track = item.get("track") if isinstance(item.get("track"), dict) else item
        track_id = str(track.get("id") or "").strip()
        if not track_id:
            skipped += 1
            continue
        clean = {k: v for k, v in track.items() if k not in ("folderName", "folderId")}
        tracks.append(clean)
        folder_name = str(item.get("folderName") or "").strip()
        folder_id = name_to_id.get(folder_name, default_id)
        status = str(item.get("favoriteStatus") or "candidate")
        if status not in allowed:
            status = "candidate"
        note = str(item.get("favoriteNote") or "")[:2000]
        created = item.get("favoritedAt")
        try:
            created_at = int(created) if created else now
        except (TypeError, ValueError):
            created_at = now
        entries.append((track_id, folder_id, note, status, created_at))

    await upsert_tracks(tracks)
    async with db() as conn:
        await conn.executemany(
            """INSERT INTO favorites (track_id, folder_id, note, status, created_at)
               VALUES (?,?,?,?,?)
               ON CONFLICT(track_id) DO UPDATE SET
                 folder_id=excluded.folder_id, note=excluded.note,
                 status=excluded.status, created_at=excluded.created_at""",
            entries,
        )
        await conn.commit()
    return {"ok": True, "folders": len(name_to_id), "favorites": len(entries), "skipped": skipped}
