"""收藏夹、收藏与搜索历史 API。"""
from __future__ import annotations

import csv
import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Request

from .. import database

router = APIRouter(prefix="/api/library")

STATUS_LABELS = {
    "candidate": "候选",
    "selected": "已选",
    "used": "已用",
    "archived": "弃用",
}


def _export_dir() -> Path:
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    return home / "Documents" / "BGM Finder" / "Exports"


def _license_label(track: dict[str, Any]) -> str:
    extra = track.get("extra") or {}
    license_value = extra.get("license")
    if isinstance(license_value, str) and license_value:
        return license_value.upper()
    if extra.get("previewNote"):
        return "试听 · 需授权"
    return "需确认授权"


def _fmt_duration(seconds: float | None) -> str:
    if not seconds:
        return ""
    m = int(seconds // 60)
    s = int(seconds % 60)
    return f"{m}:{s:02d}"


@router.get("/folders")
async def folders() -> dict[str, Any]:
    return {"folders": await database.list_folders()}


@router.post("/folders")
async def create_folder(request: Request) -> dict[str, Any]:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    if not name:
        return {"error": "收藏夹名称不能为空"}
    try:
        return {"folder": await database.create_folder(name)}
    except Exception as exc:
        return {"error": f"创建失败: {exc}"}


@router.delete("/folders/{folder_id}")
async def delete_folder(folder_id: int) -> dict[str, Any]:
    await database.delete_folder(folder_id)
    return {"ok": True}


@router.patch("/folders/{folder_id}")
async def rename_folder(folder_id: int, request: Request) -> dict[str, Any]:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    if not name:
        return {"error": "收藏夹名称不能为空"}
    return await database.rename_folder(folder_id, name)


@router.get("/favorites")
async def favorites(folderId: int | None = None, keyword: str = "") -> dict[str, Any]:
    items = await database.list_favorites(folderId, keyword)
    # 指定收藏夹时额外返回全量收藏 ID：否则前端会把“当前文件夹的收藏”
    # 当成“全部收藏”，导致搜索页里其他文件夹已收藏的曲目心形显示为空。
    all_ids = await database.list_favorite_ids() if folderId is not None else None
    return {"items": items, "allIds": all_ids}


@router.post("/export")
async def export_favorites(request: Request) -> dict[str, Any]:
    """把当前收藏夹导出为 CSV，直接写入用户文档目录，避免依赖浏览器下载权限。"""
    body = await request.json()
    folder_id = body.get("folderId")
    items = await database.list_favorites(folder_id)
    track_ids = body.get("trackIds")
    if isinstance(track_ids, list) and track_ids:
        allowed = {str(x) for x in track_ids}
        items = [t for t in items if str(t.get("id")) in allowed]
    if not items:
        return {"error": "当前列表为空，没有可导出的曲目"}

    folder_name = "全部收藏"
    if folder_id is not None:
        folders = await database.list_folders()
        folder_name = next((f["name"] for f in folders if f["id"] == folder_id), "收藏夹")

    safe_name = re.sub(r'[\\/:*?"<>|]', "_", folder_name)[:40] or "收藏夹"
    out_dir = _export_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"{safe_name}-选曲单-{stamp}.csv"

    def cell(value: Any) -> str:
        text = str(value if value is not None else "")
        if text[:1] in ("=", "+", "-", "@", "\t", "\r"):
            text = "'" + text
        return text

    header = ["状态", "曲名", "作者", "平台", "BPM", "调性", "时长", "备注", "授权", "来源"]
    with path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(header)
        for t in items:
            writer.writerow([
                STATUS_LABELS.get(t.get("favoriteStatus", "candidate"), "候选"),
                cell(t.get("title")),
                cell(t.get("artist")),
                cell(t.get("platformName") or t.get("platform")),
                round(t["bpm"]) if t.get("bpm") is not None else "",
                t.get("key") or "",
                _fmt_duration(t.get("duration")),
                cell(t.get("favoriteNote")),
                cell(_license_label(t)),
                cell(t.get("sourceUrl")),
            ])

    return {"path": str(path), "name": path.name, "count": len(items)}


@router.post("/favorites")
async def add_favorite(request: Request) -> dict[str, Any]:
    body = await request.json()
    track = body.get("track")
    if not isinstance(track, dict) or not track.get("id"):
        return {"error": "无效的收藏数据"}
    await database.add_favorite(track, body.get("folderId"))
    return {"ok": True}


@router.patch("/favorites/bulk")
async def bulk_update_favorites(request: Request) -> dict[str, Any]:
    """批量设置选曲状态，用于收藏页的多选工作流。"""
    body = await request.json()
    track_ids = body.get("trackIds")
    status = body.get("status")
    if not isinstance(track_ids, list):
        return {"error": "无效的曲目列表"}
    if not isinstance(status, str):
        return {"error": "无效的收藏状态"}
    return await database.bulk_update_favorite_status(track_ids, status)


@router.post("/favorites/bulk-remove")
async def bulk_remove_favorites(request: Request) -> dict[str, Any]:
    """一次删除多首收藏，供收藏页“清空当前列表”使用，避免逐条请求与多次刷新。"""
    body = await request.json()
    track_ids = body.get("trackIds")
    if not isinstance(track_ids, list):
        return {"error": "无效的曲目列表"}
    ids = [str(x) for x in track_ids if x]
    if not ids:
        return {"ok": True, "removed": 0}
    return {"ok": True, "removed": await database.remove_favorites(ids)}


@router.delete("/favorites/{track_id}")
async def remove_favorite(track_id: str) -> dict[str, Any]:
    await database.remove_favorite(track_id)
    return {"ok": True}


@router.patch("/favorites/{track_id}")
async def update_favorite(track_id: str, request: Request) -> dict[str, Any]:
    body = await request.json()
    status = body.get("status")
    note = body.get("note")
    if status is not None and not isinstance(status, str):
        return {"error": "无效的收藏状态"}
    if note is not None and not isinstance(note, str):
        return {"error": "备注必须是文本"}
    return await database.update_favorite_meta(track_id, status, note)


@router.post("/backup/export")
async def export_backup() -> dict[str, Any]:
    """把收藏夹、状态与备注导出为 JSON 快照，便于换机或团队共享。"""
    data = await database.backup_snapshot()
    if not data["favorites"]:
        return {"error": "没有可备份的收藏曲目"}
    out_dir = _export_dir()
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    path = out_dir / f"歌单备份-{stamp}.json"
    try:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as exc:
        return {"error": f"备份写入失败：{exc}"}
    return {
        "path": str(path), "name": path.name,
        "folders": len(data["folders"]), "favorites": len(data["favorites"]),
    }


@router.post("/backup/import")
async def import_backup(request: Request) -> dict[str, Any]:
    """从 JSON 快照恢复歌单：merge 合并，replace 覆盖当前收藏。"""
    try:
        body = await request.json()
    except Exception:
        return {"error": "无效请求"}
    path = str(body.get("path") or "").strip()
    mode = "replace" if body.get("mode") == "replace" else "merge"
    if not path or not os.path.isfile(path):
        return {"error": "备份文件不存在或无法访问"}
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception as exc:
        return {"error": f"读取备份失败：{exc}"}
    if not isinstance(data, dict) or data.get("version") != 1:
        return {"error": "不是受支持的备份格式（需要 version=1）"}
    return await database.import_backup(data, mode)


@router.get("/history")
async def history(limit: int = 30) -> dict[str, Any]:
    return {"items": await database.list_history(limit)}


@router.delete("/history")
async def clear_history() -> dict[str, Any]:
    await database.clear_history()
    return {"ok": True}
