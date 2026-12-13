from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlencode

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.middleware.cors import CORSMiddleware

from .comfy_deploy_routes import router as comfy_deploy_router
from .comfy_deploy_service import comfy_deploy_service
from .creation_routes import creation_router
from .copilot_history import (
    adapt_history_for_llm,
    build_assistant_content,
    build_error_content,
    build_user_content,
    snapshot_from_context,
)
from .copilot_service import CopilotError, generate_suggestion, user_visible_text
from .copilot_sessions import (
    SessionNotFound,
    append_message,
    create_session,
    delete_session,
    get_session_detail,
    list_sessions,
    patch_message_content,
    rename_session,
    resolve_or_create_session,
)
from .db import BASE_DIR, PROJECT_DIR, connect, init_db, upsert_category, upsert_character, upsert_recipe, upsert_tag, add_outfit
from .folder_ops import (
    FolderInventory,
    FolderOperationError,
    build_folder_inventory_map,
    delete_gallery_images,
    delete_managed_folder,
    list_folder_options,
    move_gallery_images,
    move_managed_folder,
    resolve_folder,
)
from .gallery import GALLERY_DIR, IMAGE_EXTENSIONS, export_gallery_zip, import_gallery_zip, ingest_saved_paths, save_gallery_bytes, scan_gallery
from .import_magic_book import import_magic_book
from .llm import chat_completion, chat_completion_messages, list_models
from .lora_routes import LORA_PREVIEW_DIR
from .lora_routes import router as lora_router
from .manga_routes import router as manga_router
from .manga_service import manga_service
from .tag_api import router as tag_api_router
from .update_routes import router as update_router
from .video_decrypt_routes import router as video_decrypt_router
from .video_decrypt_service import video_decrypt_service
from .workflows import (
    WORKFLOW_DIR,
    WORKFLOW_EXTENSIONS,
    WORKFLOW_UPLOAD_EXTENSIONS,
    export_workflows_zip,
    import_workflows_zip,
    save_workflow_bytes,
    scan_workflows,
)

DEV_MODE = os.environ.get("WARDROBE_DEV", "").lower() in ("1", "true", "yes")
_SERVER_STARTED_AT = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
_SERVER_STARTED_MONOTONIC = time.monotonic()

app = FastAPI(title="夜之主衣柜", version="1.28.0")
app.include_router(tag_api_router)
app.include_router(video_decrypt_router)
app.include_router(lora_router)
app.include_router(manga_router)
app.include_router(update_router)
app.include_router(comfy_deploy_router)
app.include_router(creation_router)
# 本地桌面 Sidecar（Origin: null / 127.0.0.1:* / localhost:*）通过统一 CORS 访问 /api/* 与 SSE
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))
templates.env.filters["urlpath"] = lambda value: "/".join(quote(part) for part in str(value).split("/"))
templates.env.globals["dev_mode"] = DEV_MODE
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
GALLERY_DIR.mkdir(exist_ok=True)
WORKFLOW_DIR.mkdir(exist_ok=True)
LORA_PREVIEW_DIR.mkdir(exist_ok=True)
app.mount("/gallery-files", StaticFiles(directory=str(GALLERY_DIR)), name="gallery_files")
app.mount("/workflow-files", StaticFiles(directory=str(WORKFLOW_DIR)), name="workflow_files")
app.mount("/lora-previews", StaticFiles(directory=str(LORA_PREVIEW_DIR)), name="lora_previews")


@app.on_event("startup")
def startup() -> None:
    init_db()
    scan_gallery(initialize_db=False)
    video_decrypt_service.startup()
    manga_service.startup()
    comfy_deploy_service.startup()


@app.on_event("shutdown")
def shutdown() -> None:
    video_decrypt_service.shutdown()
    manga_service.shutdown()
    comfy_deploy_service.shutdown()


def redirect(path: str) -> RedirectResponse:
    return RedirectResponse(path, status_code=303)


def _safe_local_next(value: str | None, default: str = "/llm") -> str:
    """只允许站内相对路径，拒绝协议相对与外链，避免开放跳转。"""
    if not value:
        return default
    path = str(value).strip()
    if not path.startswith("/") or path.startswith("//") or path.startswith("/\\"):
        return default
    if "\\" in path or "://" in path:
        return default
    if any(ord(ch) < 32 for ch in path):
        return default
    return path


def folder_url(base: str, folder: str = "", **params: str) -> str:
    query_params = {key: value for key, value in params.items() if value}
    folder = normalize_gallery_folder(folder)
    if folder:
        query_params["folder"] = folder
    query = urlencode(query_params)
    return f"{base}?{query}" if query else base


def workflows_redirect(message: str = "", folder: str = "") -> RedirectResponse:
    return redirect(folder_url("/workflows", folder, message=message))


def managed_folder_redirect(base: str, folder: str = "", message: str = "", message_type: str = "") -> RedirectResponse:
    return redirect(folder_url(base, folder, message=message, message_type=message_type))


def scan_gallery_with_feedback(folder: str, busy_message: str) -> RedirectResponse | None:
    try:
        scan_gallery(initialize_db=False)
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower():
            raise
        return managed_folder_redirect("/gallery", folder, busy_message, "warning")
    return None


def ingest_with_feedback(paths, folder: str, busy_message: str) -> RedirectResponse | None:
    """上传/导入后只入库本次新增文件；数据库被占用时降级提示手动扫描。"""
    try:
        ingest_saved_paths(paths, initialize_db=False)
    except sqlite3.OperationalError as exc:
        if "locked" not in str(exc).lower():
            raise
        return managed_folder_redirect("/gallery", folder, busy_message, "warning")
    return None


def tag_url(**updates: str) -> str:
    params = {key: value for key, value in updates.items() if value}
    query = urlencode(params)
    return f"/tags?{query}" if query else "/tags"


def normalize_gallery_folder(folder: str) -> str:
    folder = (folder or "").replace("\\", "/").strip("/")
    parts = [part for part in folder.split("/") if part]
    if any(part == ".." for part in parts):
        return ""
    return "/".join(parts)


def folder_breadcrumbs(folder: str, root_name: str, root_url: str) -> list[dict[str, str]]:
    crumbs = [{"name": root_name, "url": root_url, "folder": ""}]
    current: list[str] = []
    for part in normalize_gallery_folder(folder).split("/"):
        if not part:
            continue
        current.append(part)
        crumbs.append({"name": part, "url": root_url + "?" + urlencode({"folder": "/".join(current)}), "folder": "/".join(current)})
    return crumbs


def gallery_breadcrumbs(folder: str) -> list[dict[str, str]]:
    return folder_breadcrumbs(folder, "图库", "/gallery")


def workflow_breadcrumbs(folder: str) -> list[dict[str, str]]:
    return folder_breadcrumbs(folder, "工作流", "/workflows")


def is_direct_child_path(path: str, folder: str) -> bool:
    folder = normalize_gallery_folder(folder)
    if not folder:
        return "/" not in path
    prefix = folder + "/"
    if not path.startswith(prefix):
        return False
    return "/" not in path[len(prefix):]


def is_direct_child_image(path: str, folder: str) -> bool:
    return is_direct_child_path(path, folder)


def build_path_folders(paths: list[str], folder: str, cover: bool = True) -> list[dict[str, str | int]]:
    folder = normalize_gallery_folder(folder)
    prefix = folder + "/" if folder else ""
    folders: dict[str, dict[str, str | int]] = {}
    for path in paths:
        if not path.startswith(prefix):
            continue
        rest = path[len(prefix):]
        if "/" not in rest:
            continue
        name = rest.split("/", 1)[0]
        full_path = f"{prefix}{name}" if prefix else name
        item = folders.setdefault(name, {"name": name, "path": full_path, "count": 0, "cover": path if cover else ""})
        item["count"] = int(item["count"]) + 1
    return sorted(folders.values(), key=lambda item: str(item["name"]).lower())


def build_gallery_folders(paths: list[str], folder: str) -> list[dict[str, str | int]]:
    return build_path_folders(paths, folder)


def build_workflow_folders(paths: list[str], folder: str) -> list[dict[str, str | int]]:
    return build_path_folders(paths, folder, cover=False)


def safe_child_folder_name(name: str) -> str:
    name = (name or "").strip()
    if not name or name in (".", "..") or "/" in name or "\\" in name:
        raise ValueError("文件夹名称不合法")
    name = re.sub(r'[\\/:*?"<>|]+', "_", name).strip("._ ")
    if not name:
        raise ValueError("文件夹名称不合法")
    return name


def safe_folder_target(root: Path, folder: str) -> Path:
    root = root.resolve()
    folder = normalize_gallery_folder(folder)
    target = (root / folder).resolve() if folder else root
    if target != root and root not in target.parents:
        raise ValueError("文件夹路径不合法")
    return target


def merge_filesystem_folders(
    root: Path,
    folder: str,
    folders: list[dict[str, str | int]],
    inventory_map: dict[str, FolderInventory] | None = None,
) -> list[dict[str, str | int | bool]]:
    folder = normalize_gallery_folder(folder)
    prefix = folder + "/" if folder else ""
    merged = {str(item["name"]): dict(item) for item in folders}
    current = safe_folder_target(root, folder)
    if current.exists():
        for child in current.iterdir():
            if not child.is_dir():
                continue
            name = child.name
            merged.setdefault(name, {"name": name, "path": f"{prefix}{name}" if prefix else name, "count": 0, "cover": ""})
    inventory_map = inventory_map or build_folder_inventory_map(root, set())
    for item in merged.values():
        inventory = inventory_map.get(str(item["path"]), FolderInventory())
        item.update(inventory.as_dict())
        item["count"] = inventory.tracked_file_count
    return sorted(merged.values(), key=lambda item: str(item["name"]).lower())


def current_folder_info(folder: str, inventory_map: dict[str, FolderInventory]) -> dict[str, str | int | bool]:
    folder = normalize_gallery_folder(folder)
    inventory = inventory_map.get(folder, FolderInventory())
    parent = ""
    name = ""
    if folder:
        name = folder.rsplit("/", 1)[-1]
        parent = folder.rsplit("/", 1)[0] if "/" in folder else ""
    return {"path": folder, "name": name, "parent": parent, **inventory.as_dict()}


@app.get("/", response_class=HTMLResponse)
def index(request: Request, legacy: str = "", embed: str = ""):
    index_file = _app_dist_dir() / "index.html"
    if (
        index_file.is_file()
        and legacy != "1"
        and embed != "1"
        and request.query_params.get("legacy") != "1"
        and request.query_params.get("embed") != "1"
    ):
        return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
    with connect() as conn:
        stats = {
            "tags": conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0],
            "characters": conn.execute("SELECT COUNT(*) FROM characters").fetchone()[0],
            "recipes": conn.execute("SELECT COUNT(*) FROM recipes").fetchone()[0],
            "images": conn.execute("SELECT COUNT(*) FROM gallery_images").fetchone()[0],
            "workflows": conn.execute("SELECT COUNT(*) FROM workflows").fetchone()[0],
        }
        recent_images = conn.execute("SELECT * FROM gallery_images ORDER BY updated_at DESC LIMIT 8").fetchall()
        recent_recipes = conn.execute("SELECT * FROM recipes ORDER BY updated_at DESC LIMIT 8").fetchall()
        recent_characters = conn.execute("SELECT * FROM characters ORDER BY updated_at DESC LIMIT 8").fetchall()
    return templates.TemplateResponse(request, "index.html", {"stats": stats, "recent_images": recent_images, "recent_recipes": recent_recipes, "recent_characters": recent_characters})


@app.post("/import-magic-book")
def import_magic_book_route():
    import_magic_book()
    return redirect("/tags")


def get_tag_rows(q: str = "", category: str = "", subcategory: str = "", offset: int = 0, limit: int = 80):
    limit = max(20, min(limit, 200))
    offset = max(0, offset)
    query = "SELECT id, tag, zh, category, subcategory, notes, source, rating FROM tags WHERE 1=1"
    count_query = "SELECT COUNT(*) FROM tags WHERE 1=1"
    params: list[str | int] = []
    count_params: list[str] = []
    if q:
        query += " AND (tag LIKE ? OR zh LIKE ? OR notes LIKE ?)"
        count_query += " AND (tag LIKE ? OR zh LIKE ? OR notes LIKE ?)"
        like = f"%{q}%"
        params.extend([like, like, like])
        count_params.extend([like, like, like])
    if category:
        query += " AND category = ?"
        count_query += " AND category = ?"
        params.append(category)
        count_params.append(category)
    if subcategory:
        query += " AND subcategory = ?"
        count_query += " AND subcategory = ?"
        params.append(subcategory)
        count_params.append(subcategory)
    query += " ORDER BY rating DESC, category, subcategory, tag LIMIT ? OFFSET ?"
    params.extend([limit, offset])
    return query, count_query, params, count_params, offset, limit


def get_tags_page_data(conn, q: str, category: str, subcategory: str, offset: int, limit: int):
    """装配 Tag 页首屏数据，/tags 页面与 /api/tags/filter 接口共用同一数据路径。"""
    query, count_query, params, count_params, offset, limit = get_tag_rows(q, category, subcategory, offset, limit)
    rows = conn.execute(query, params).fetchall()
    shown_count = conn.execute(count_query, count_params).fetchone()[0]
    total_count = conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0]
    categories = conn.execute(
        """
        SELECT c.name AS category, COUNT(t.id) AS count
        FROM categories c
        LEFT JOIN tags t ON t.category = c.name
        WHERE c.kind IN ('tag', 'both')
        GROUP BY c.name, c.sort_order
        ORDER BY c.sort_order, c.name
        """
    ).fetchall()
    subcategories = conn.execute(
        """
        SELECT COALESCE(NULLIF(subcategory, ''), '未分类') AS subcategory, COUNT(*) AS count
        FROM tags
        WHERE (? = '' OR category = ?)
          AND (? = '' OR tag LIKE ? OR zh LIKE ? OR notes LIKE ?)
        GROUP BY COALESCE(NULLIF(subcategory, ''), '未分类')
        ORDER BY MIN(id)
        """,
        (category, category, q, f"%{q}%", f"%{q}%", f"%{q}%"),
    ).fetchall()
    return rows, shown_count, total_count, categories, subcategories


def get_category_subcategory_map(conn):
    """一级分类 → 该分类下全部二级分类（有序）的映射，供 Tag 编辑/新增表单级联。"""
    rows = conn.execute(
        """
        SELECT category, subcategory, MIN(id) AS first_id
        FROM tags
        WHERE category != '' AND subcategory != ''
        GROUP BY category, subcategory
        ORDER BY category, first_id
        """
    ).fetchall()
    mapping = {}
    for r in rows:
        mapping.setdefault(r["category"], []).append(r["subcategory"])
    return mapping


@app.get("/tags", response_class=HTMLResponse)
def tags(request: Request, q: str = "", category: str = "", subcategory: str = "", offset: int = 0, limit: int = 80):
    with connect() as conn:
        rows, shown_count, total_count, categories, subcategories = get_tags_page_data(
            conn, q, category, subcategory, offset, limit
        )
        category_sub_map = get_category_subcategory_map(conn)
    return templates.TemplateResponse(
        request,
        "tags.html",
        {
            "rows": rows,
            "q": q,
            "category": category,
            "subcategory": subcategory,
            "categories": categories,
            "subcategories": subcategories,
            "category_sub_map": category_sub_map,
            "shown_count": shown_count,
            "loaded_count": offset + len(rows),
            "next_offset": offset + len(rows),
            "page_limit": max(20, min(limit, 200)),
            "total_count": total_count,
            "tag_url": tag_url,
        },
    )


@app.post("/categories/add")
def add_category(name: str = Form(...), kind: str = Form("tag"), sort_order: int = Form(100), notes: str = Form("")):
    upsert_category(name=name, kind=kind, sort_order=sort_order, notes=notes)
    return redirect("/tags")


@app.post("/tags/add")
def add_tag(tag: str = Form(...), zh: str = Form(""), category: str = Form(""), subcategory: str = Form(""), notes: str = Form("")):
    upsert_tag(tag=tag, zh=zh, category=category, subcategory=subcategory, source="手工添加", notes=notes)
    return redirect("/tags")


@app.post("/tags/{tag_id}/update")
def update_tag(tag_id: int, tag: str = Form(...), zh: str = Form(""), category: str = Form(""), subcategory: str = Form(""), notes: str = Form("")):
    with connect() as conn:
        conn.execute(
            """
            UPDATE tags SET tag=?, zh=?, category=?, subcategory=?, notes=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
            """,
            (tag, zh, category, subcategory, notes, tag_id),
        )
    if category:
        upsert_category(category)
    return redirect("/tags")


@app.post("/tags/{tag_id}/delete")
def delete_tag(tag_id: int):
    with connect() as conn:
        conn.execute("DELETE FROM tags WHERE id=?", (tag_id,))
    return redirect("/tags")


@app.post("/categories/delete")
def delete_category(name: str = Form(...)):
    with connect() as conn:
        conn.execute("UPDATE tags SET category='' WHERE category=?", (name,))
        conn.execute("DELETE FROM categories WHERE name=?", (name,))
    return redirect("/tags")


@app.post("/subcategories/delete")
def delete_subcategory(category: str = Form(""), subcategory: str = Form("")):
    with connect() as conn:
        if category:
            conn.execute("UPDATE tags SET subcategory='' WHERE category=? AND subcategory=?", (category, subcategory))
        else:
            conn.execute("UPDATE tags SET subcategory='' WHERE subcategory=?", (subcategory,))
    return redirect("/tags")


TAG_LIBRARY_PATH = BASE_DIR / "tag_library.json"


@app.post("/export-tags")
def export_tags():
    with connect() as conn:
        categories = [dict(r) for r in conn.execute("SELECT name, kind, sort_order, notes FROM categories ORDER BY sort_order, name").fetchall()]
        tags = [dict(r) for r in conn.execute("SELECT tag, zh, category, subcategory, source, rating, notes FROM tags ORDER BY category, subcategory, tag").fetchall()]
    data = {"categories": categories, "tags": tags}
    content = json.dumps(data, ensure_ascii=False, indent=2)
    return Response(
        content=content,
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=tag_library.json"},
    )


@app.post("/import-tags")
async def import_tags(file: UploadFile = File(...)):
    content = await file.read()
    data = json.loads(content.decode("utf-8"))
    for cat in data.get("categories", []):
        upsert_category(name=cat["name"], kind=cat.get("kind", "tag"), sort_order=cat.get("sort_order", 0), notes=cat.get("notes", ""))
    for t in data.get("tags", []):
        upsert_tag(tag=t["tag"], zh=t.get("zh", ""), category=t.get("category", ""), subcategory=t.get("subcategory", ""), source=t.get("source", ""), notes=t.get("notes", ""))
    return redirect("/tags")


@app.get("/gallery", response_class=HTMLResponse)
def gallery(
    request: Request,
    q: str = "",
    category: str = "",
    checkpoint: str = "",
    folder: str = "",
    message: str = "",
    message_type: str = "",
):
    folder = normalize_gallery_folder(folder)
    inventory_map = build_folder_inventory_map(GALLERY_DIR, IMAGE_EXTENSIONS)
    query = "SELECT * FROM gallery_images WHERE 1=1"
    params: list[str] = []
    if q:
        query += " AND (title LIKE ? OR path LIKE ? OR category LIKE ? OR positive_prompt LIKE ? OR loras LIKE ? OR notes LIKE ?)"
        like = f"%{q}%"
        params.extend([like, like, like, like, like, like])
    if category:
        query += " AND category = ?"
        params.append(category)
    if checkpoint:
        query += " AND checkpoint LIKE ?"
        params.append(f"%{checkpoint}%")
    query += " ORDER BY updated_at DESC LIMIT 200"
    with connect() as conn:
        all_paths = [r["path"] for r in conn.execute("SELECT path FROM gallery_images ORDER BY path").fetchall()]
        if q:
            rows = conn.execute(query, params).fetchall()
            folders = []
        else:
            rows = [r for r in conn.execute(query, params).fetchall() if is_direct_child_image(r["path"], folder)]
            folders = merge_filesystem_folders(GALLERY_DIR, folder, build_gallery_folders(all_paths, folder), inventory_map)
        categories = conn.execute("SELECT DISTINCT category FROM gallery_images WHERE category != '' ORDER BY category").fetchall()
        checkpoints = conn.execute("SELECT DISTINCT checkpoint FROM gallery_images WHERE checkpoint != '' ORDER BY checkpoint").fetchall()
    return templates.TemplateResponse(
        request,
        "gallery.html",
        {
            "rows": rows,
            "folders": folders,
            "folder": folder,
            "breadcrumbs": gallery_breadcrumbs(folder),
            "q": q,
            "category": category,
            "checkpoint": checkpoint,
            "categories": categories,
            "checkpoints": checkpoints,
            "folder_options": list_folder_options(GALLERY_DIR, inventory_map=inventory_map),
            "current_folder_info": current_folder_info(folder, inventory_map),
            "message": message,
            "message_type": message_type,
        },
    )


@app.get("/api/gallery/{image_id}")
def api_gallery_image(image_id: int):
    """Lightbox 按需详情：单条图片的提示词/参数/metadata，不再随列表页内联下发。"""
    with connect() as conn:
        row = conn.execute("SELECT * FROM gallery_images WHERE id=?", (image_id,)).fetchone()
    if row is None:
        return JSONResponse({"error": "图片不存在"}, status_code=404)
    r = dict(row)
    return {
        "id": r["id"],
        "src": "/gallery-files/" + "/".join(quote(part) for part in str(r["path"]).split("/")),
        "title": r["title"],
        "positive": r["positive_prompt"],
        "negative": r["negative_prompt"],
        "checkpoint": r["checkpoint"],
        "loras": r["loras"],
        "parameters": r["generation_params"] or r["parameters"],
        "metadata": r["metadata_json"],
        "metadataSource": r["metadata_source"],
    }


@app.post("/scan-gallery")
def scan_gallery_route(folder: str = Form("")):
    folder = normalize_gallery_folder(folder)
    busy_response = scan_gallery_with_feedback(folder, "图库数据库正被其他任务占用，请稍后重试。")
    if busy_response:
        return busy_response
    return redirect(folder_url("/gallery", folder))


@app.post("/gallery/folders")
def gallery_create_folder(folder: str = Form(""), name: str = Form("")):
    folder = normalize_gallery_folder(folder)
    child = safe_child_folder_name(name)
    target_folder = f"{folder}/{child}" if folder else child
    safe_folder_target(GALLERY_DIR, target_folder).mkdir(parents=True, exist_ok=True)
    return redirect(folder_url("/gallery", target_folder))


@app.post("/gallery/folders/move")
def gallery_move_folder(source: str = Form(...), destination: str = Form(""), current: str = Form("")):
    current = normalize_gallery_folder(current)
    try:
        result = move_managed_folder(
            GALLERY_DIR,
            "gallery_images",
            source,
            destination,
            tracked_extensions=IMAGE_EXTENSIONS,
        )
    except FolderOperationError as exc:
        return managed_folder_redirect("/gallery", current, f"移动失败：{exc}", "error")
    next_folder = result.target if current == result.source else current
    return managed_folder_redirect("/gallery", next_folder, f"已移动文件夹「{result.source}」", "success")


@app.post("/gallery/folders/delete")
def gallery_delete_folder(folder: str = Form(...), current: str = Form(""), recursive: bool = Form(False)):
    current = normalize_gallery_folder(current)
    try:
        result = delete_managed_folder(
            GALLERY_DIR,
            "gallery_images",
            folder,
            tracked_extensions=IMAGE_EXTENSIONS,
            recursive=recursive,
        )
    except FolderOperationError as exc:
        return managed_folder_redirect("/gallery", current, f"删除失败：{exc}", "error")
    next_folder = result.parent if current == result.source else current
    message_type = "warning" if result.warning else "success"
    message = result.warning or f"已删除文件夹「{result.source}」"
    return managed_folder_redirect("/gallery", next_folder, message, message_type)


@app.post("/gallery/images/move")
def gallery_move_images(ids: list[int] = Form(...), destination: str = Form(""), current: str = Form("")):
    current = normalize_gallery_folder(current)
    try:
        result = move_gallery_images(GALLERY_DIR, ids, destination)
    except FolderOperationError as exc:
        return managed_folder_redirect("/gallery", current, f"移动失败：{exc}", "error")
    return managed_folder_redirect("/gallery", current, f"已移动 {result['moved']} 张图片", "success")


@app.post("/gallery/images/delete")
def gallery_delete_images(ids: list[int] = Form(...), current: str = Form("")):
    current = normalize_gallery_folder(current)
    try:
        result = delete_gallery_images(GALLERY_DIR, ids)
    except FolderOperationError as exc:
        return managed_folder_redirect("/gallery", current, f"删除失败：{exc}", "error")
    message_type = "warning" if result["warning"] else "success"
    message = result["warning"] or f"已删除 {result['deleted']} 张图片"
    return managed_folder_redirect("/gallery", current, message, message_type)


@app.post("/gallery/upload")
async def gallery_upload(folder: str = Form(""), files: list[UploadFile] = File(...)):
    folder = normalize_gallery_folder(folder)
    saved = []
    for file in files:
        if not file.filename:
            continue
        data = await file.read()
        filename = f"{folder}/{file.filename}" if folder else file.filename
        saved.append(save_gallery_bytes(data, filename))
    busy_response = ingest_with_feedback(saved, folder, "图片已保存，但图库数据库正忙；请稍后点击“扫描图库”。")
    if busy_response:
        return busy_response
    return redirect(folder_url("/gallery", folder))


@app.post("/gallery/export")
def gallery_export():
    data = export_gallery_zip()
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": "attachment; filename=gallery_export.zip"})


@app.post("/gallery/import")
async def gallery_import(file: UploadFile = File(...), folder: str = Form("")):
    folder = normalize_gallery_folder(folder)
    data = await file.read()
    saved = import_gallery_zip(data, folder=folder)
    busy_response = ingest_with_feedback(saved, folder, "图片已导入，但图库数据库正忙；请稍后点击“扫描图库”。")
    if busy_response:
        return busy_response
    return redirect(folder_url("/gallery", folder))


@app.get("/workflows", response_class=HTMLResponse)
def workflows(
    request: Request,
    q: str = "",
    category: str = "",
    checkpoint: str = "",
    folder: str = "",
    message: str = "",
    message_type: str = "",
):
    folder = normalize_gallery_folder(folder)
    inventory_map = build_folder_inventory_map(WORKFLOW_DIR, WORKFLOW_EXTENSIONS)
    query = "SELECT * FROM workflows WHERE 1=1"
    params: list[str] = []
    if q:
        query += " AND (title LIKE ? OR path LIKE ? OR checkpoint LIKE ? OR loras LIKE ? OR notes LIKE ?)"
        like = f"%{q}%"
        params.extend([like, like, like, like, like])
    if category:
        query += " AND category = ?"
        params.append(category)
    if checkpoint:
        query += " AND checkpoint LIKE ?"
        params.append(f"%{checkpoint}%")
    query += " ORDER BY updated_at DESC LIMIT 200"
    with connect() as conn:
        all_paths = [r["path"] for r in conn.execute("SELECT path FROM workflows ORDER BY path").fetchall()]
        if q:
            rows = conn.execute(query, params).fetchall()
            folders = []
        else:
            rows = [r for r in conn.execute(query, params).fetchall() if is_direct_child_path(r["path"], folder)]
            folders = merge_filesystem_folders(WORKFLOW_DIR, folder, build_workflow_folders(all_paths, folder), inventory_map)
        categories = conn.execute("SELECT DISTINCT category FROM workflows WHERE category != '' ORDER BY category").fetchall()
        checkpoints = conn.execute("SELECT DISTINCT checkpoint FROM workflows WHERE checkpoint != '' ORDER BY checkpoint").fetchall()
    return templates.TemplateResponse(
        request,
        "workflows.html",
        {
            "rows": rows,
            "folders": folders,
            "folder": folder,
            "breadcrumbs": workflow_breadcrumbs(folder),
            "q": q,
            "category": category,
            "checkpoint": checkpoint,
            "categories": categories,
            "checkpoints": checkpoints,
            "message": message,
            "message_type": message_type,
            "folder_options": list_folder_options(WORKFLOW_DIR, inventory_map=inventory_map),
            "current_folder_info": current_folder_info(folder, inventory_map),
        },
    )


@app.post("/workflows/folders")
def workflow_create_folder(folder: str = Form(""), name: str = Form("")):
    folder = normalize_gallery_folder(folder)
    child = safe_child_folder_name(name)
    target_folder = f"{folder}/{child}" if folder else child
    safe_folder_target(WORKFLOW_DIR, target_folder).mkdir(parents=True, exist_ok=True)
    return redirect(folder_url("/workflows", target_folder))


@app.post("/workflows/folders/move")
def workflow_move_folder(source: str = Form(...), destination: str = Form(""), current: str = Form("")):
    current = normalize_gallery_folder(current)
    try:
        result = move_managed_folder(
            WORKFLOW_DIR,
            "workflows",
            source,
            destination,
            tracked_extensions=WORKFLOW_EXTENSIONS,
        )
    except FolderOperationError as exc:
        return managed_folder_redirect("/workflows", current, f"移动失败：{exc}", "error")
    next_folder = result.target if current == result.source else current
    return managed_folder_redirect("/workflows", next_folder, f"已移动文件夹「{result.source}」", "success")


@app.post("/workflows/folders/delete")
def workflow_delete_folder(folder: str = Form(...), current: str = Form(""), recursive: bool = Form(False)):
    current = normalize_gallery_folder(current)
    try:
        result = delete_managed_folder(
            WORKFLOW_DIR,
            "workflows",
            folder,
            tracked_extensions=WORKFLOW_EXTENSIONS,
            recursive=recursive,
        )
    except FolderOperationError as exc:
        return managed_folder_redirect("/workflows", current, f"删除失败：{exc}", "error")
    next_folder = result.parent if current == result.source else current
    message_type = "warning" if result.warning else "success"
    message = result.warning or f"已删除文件夹「{result.source}」"
    return managed_folder_redirect("/workflows", next_folder, message, message_type)


@app.post("/workflows/upload")
async def workflow_upload(file: UploadFile = File(...), folder: str = Form(""), title: str = Form(""), category: str = Form(""), notes: str = Form("")):
    folder = normalize_gallery_folder(folder)
    if not file.filename or Path(file.filename).suffix.lower() not in WORKFLOW_UPLOAD_EXTENSIONS:
        return workflows_redirect("只能上传 JSON 或 PNG 工作流文件", folder)
    try:
        data = await file.read()
        filename = f"{folder}/{file.filename}" if folder else file.filename
        save_workflow_bytes(data, filename, title=title, category=category, notes=notes)
    except Exception as exc:
        return workflows_redirect(f"导入失败：{exc}", folder)
    return redirect(folder_url("/workflows", folder))


@app.post("/scan-workflows")
def scan_workflows_route(folder: str = Form("")):
    folder = normalize_gallery_folder(folder)
    scan_workflows()
    return redirect(folder_url("/workflows", folder))


@app.get("/workflow-download/{workflow_id}")
def workflow_download(workflow_id: int):
    with connect() as conn:
        row = conn.execute("SELECT path, title FROM workflows WHERE id=?", (workflow_id,)).fetchone()
    if not row:
        return Response("工作流不存在", status_code=404)
    try:
        path = resolve_folder(WORKFLOW_DIR, row["path"])
    except FolderOperationError:
        return Response("工作流路径不合法", status_code=400)
    if not path.exists() or not path.is_file():
        return Response("工作流文件不存在", status_code=404)
    filename = row["title"] or path.name
    if not filename.lower().endswith(".json"):
        filename += ".json"
    return FileResponse(path, media_type="application/json", filename=filename)


@app.post("/workflows/export")
def workflows_export():
    data = export_workflows_zip()
    return Response(content=data, media_type="application/zip", headers={"Content-Disposition": "attachment; filename=workflow_export.zip"})


@app.post("/workflows/import")
async def workflows_import(file: UploadFile = File(...), folder: str = Form("")):
    folder = normalize_gallery_folder(folder)
    try:
        data = await file.read()
        import_workflows_zip(data, folder=folder)
    except Exception as exc:
        return workflows_redirect(f"导入失败：{exc}", folder)
    return redirect(folder_url("/workflows", folder))


@app.post("/workflows/{workflow_id}/update")
def workflow_update(workflow_id: int, title: str = Form(...), category: str = Form(""), notes: str = Form("")):
    with connect() as conn:
        conn.execute(
            "UPDATE workflows SET title=?, category=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (title, category, notes, workflow_id),
        )
    return redirect("/workflows")


@app.post("/workflows/{workflow_id}/delete")
def workflow_delete(workflow_id: int):
    with connect() as conn:
        row = conn.execute("SELECT path FROM workflows WHERE id=?", (workflow_id,)).fetchone()
        if row:
            path = WORKFLOW_DIR / row["path"]
            if path.exists() and path.is_file():
                path.unlink()
        conn.execute("DELETE FROM workflows WHERE id=?", (workflow_id,))
    return redirect("/workflows")


@app.get("/llm", response_class=HTMLResponse)
def llm_page(request: Request):
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    return templates.TemplateResponse(request, "llm.html", {"settings": settings, "answer": "", "message": ""})


@app.post("/llm/settings")
def save_llm_settings(
    base_url: str = Form(""),
    api_key: str = Form(""),
    model: str = Form(""),
    default_system_prompt: str = Form(""),
    copilot_enabled: str = Form("1"),
    next_path: str = Form("", alias="next"),
):
    with connect() as conn:
        row = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
        saved_key = _retain_blank_api_key(_row_value(row, "api_key") or "", api_key)
        conn.execute(
            """
            UPDATE llm_settings
            SET base_url=?, api_key=?, model=?, default_system_prompt=?, copilot_enabled=?
            WHERE id=1
            """,
            (base_url, saved_key, model, default_system_prompt, 1 if _truthy(copilot_enabled) else 0),
        )
    return redirect(_safe_local_next(next_path, default="/llm"))


@app.post("/llm/chat", response_class=HTMLResponse)
def llm_chat(request: Request, message: str = Form(...)):
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    try:
        answer = chat_completion(settings["base_url"], settings["api_key"], settings["model"], settings["default_system_prompt"], message)
    except Exception as exc:
        answer = f"请求失败：{exc}"
    return templates.TemplateResponse(request, "llm.html", {"settings": settings, "answer": answer, "message": message})


def _public_chat_settings(row) -> dict:
    return {
        "base_url": str(_row_value(row, "base_url") or ""),
        "model": str(_row_value(row, "model") or ""),
        "default_system_prompt": str(_row_value(row, "default_system_prompt") or ""),
        "copilot_enabled": _copilot_enabled(row),
        "has_key": bool(_row_value(row, "api_key")),
    }


@app.get("/api/llm/settings")
def api_llm_settings_get():
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    return _public_chat_settings(settings)


@app.put("/api/llm/settings")
async def api_llm_settings_put(request: Request):
    try:
        request_body = await request.json()
    except ValueError:
        return JSONResponse({"error": "请求体必须是有效的 JSON 对象"}, status_code=400)
    if not isinstance(request_body, dict):
        return JSONResponse({"error": "请求体必须是有效的 JSON 对象"}, status_code=400)
    for key in ("base_url", "model", "default_system_prompt"):
        if key in request_body and not isinstance(request_body[key], str):
            return JSONResponse({"error": f"{key} 必须是字符串"}, status_code=400)
    incoming_key = request_body.get("api_key")
    if incoming_key is not None and not isinstance(incoming_key, str):
        return JSONResponse({"error": "密钥必须是字符串"}, status_code=400)
    if "copilot_enabled" in request_body and not isinstance(request_body["copilot_enabled"], bool):
        return JSONResponse({"error": "助手启用状态必须是布尔值"}, status_code=400)
    with connect() as conn:
        row = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
        settings = _public_chat_settings(row)
        settings.update({key: request_body[key] for key in settings if key in request_body and key != "has_key"})
        saved_key = _retain_blank_api_key(_row_value(row, "api_key") or "", incoming_key)
        conn.execute(
            """
            UPDATE llm_settings
            SET base_url=?, api_key=?, model=?, default_system_prompt=?, copilot_enabled=?
            WHERE id=1
            """,
            (settings["base_url"].strip(), saved_key, settings["model"].strip(),
             settings["default_system_prompt"], int(settings["copilot_enabled"])),
        )
        row = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    return {"ok": True, "settings": _public_chat_settings(row)}


@app.post("/api/llm/chat")
async def api_llm_chat(request: Request):
    try:
        request_body = await request.json()
    except ValueError:
        return JSONResponse({"error": "请求体必须是有效的 JSON 对象"}, status_code=400)
    if not isinstance(request_body, dict):
        return JSONResponse({"error": "请求体必须是有效的 JSON 对象"}, status_code=400)
    message = request_body.get("message")
    if not isinstance(message, str) or not message.strip():
        return JSONResponse({"error": "请输入非空的对话消息"}, status_code=400)
    raw_system_prompt = request_body.get("system_prompt")
    if raw_system_prompt is not None and not isinstance(raw_system_prompt, str):
        return JSONResponse({"error": "system_prompt 必须是字符串"}, status_code=400)
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    api_key = str(_row_value(settings, "api_key") or "")
    # 请求体包含非空字符串 system_prompt 时优先使用，否则回退数据库的 default_system_prompt
    system_prompt = (
        raw_system_prompt
        if isinstance(raw_system_prompt, str) and raw_system_prompt.strip()
        else str(_row_value(settings, "default_system_prompt") or "")
    )
    try:
        # 使用线程池包裹同步 urllib 请求，防止慢响应阻塞整个事件循环
        answer = await asyncio.to_thread(
            chat_completion,
            str(_row_value(settings, "base_url") or ""),
            api_key,
            str(_row_value(settings, "model") or ""),
            system_prompt,
            message,
        )
    except Exception as exc:
        return JSONResponse({"error": _gacha_error_message(exc, api_key)}, status_code=500)
    return {"ok": True, "answer": answer}


# ─── 配方库 ───────────────────────────────────────────────────────────────────

RECIPE_TYPES = [
    ("artist_mix", "画师串"),
    ("scene", "场景预设"),
    ("negative", "负面模板"),
    ("params", "绘图参数"),
]


@app.get("/recipes", response_class=HTMLResponse)
def recipes(request: Request, type: str = "", q: str = ""):
    query = "SELECT * FROM recipes WHERE 1=1"
    params: list[str] = []
    if type:
        query += " AND type = ?"
        params.append(type)
    if q:
        query += " AND (name LIKE ? OR positive_prompt LIKE ? OR negative_prompt LIKE ? OR notes LIKE ?)"
        like = f"%{q}%"
        params.extend([like, like, like, like])
    query += " ORDER BY type, updated_at DESC LIMIT 200"
    with connect() as conn:
        rows = conn.execute(query, params).fetchall()
        counts = conn.execute(
            "SELECT type, COUNT(*) as count FROM recipes GROUP BY type"
        ).fetchall()
    count_map = {r["type"]: r["count"] for r in counts}
    return templates.TemplateResponse(
        request,
        "recipes.html",
        {"rows": rows, "type": type, "q": q, "recipe_types": RECIPE_TYPES, "count_map": count_map},
    )


@app.post("/recipes/add")
def add_recipe(
    name: str = Form(...),
    type: str = Form("scene"),
    positive_prompt: str = Form(""),
    negative_prompt: str = Form(""),
    params_json: str = Form(""),
    notes: str = Form(""),
):
    upsert_recipe(name=name, type=type, positive_prompt=positive_prompt, negative_prompt=negative_prompt, params_json=params_json, notes=notes, source="手工添加")
    return redirect("/recipes")


@app.post("/recipes/{recipe_id}/update")
def update_recipe(
    recipe_id: int,
    name: str = Form(...),
    type: str = Form("scene"),
    positive_prompt: str = Form(""),
    negative_prompt: str = Form(""),
    params_json: str = Form(""),
    notes: str = Form(""),
):
    with connect() as conn:
        conn.execute(
            """
            UPDATE recipes SET name=?, type=?, positive_prompt=?, negative_prompt=?, params_json=?, notes=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
            """,
            (name, type, positive_prompt, negative_prompt, params_json, notes, recipe_id),
        )
    return redirect("/recipes")


@app.post("/recipes/{recipe_id}/delete")
def delete_recipe(recipe_id: int):
    with connect() as conn:
        conn.execute("DELETE FROM recipes WHERE id=?", (recipe_id,))
    return redirect("/recipes")


# ─── 角色卡 ───────────────────────────────────────────────────────────────────

CHAR_PAGE_LIMIT = 60
CHAR_PAGE_MAX_LIMIT = 200


def get_characters_page(q: str = "", offset: int = 0, limit: int = CHAR_PAGE_LIMIT):
    """角色卡分页数据：/characters 首屏与 /api/characters/page 共用同一查询路径。

    多取一行探测 has_more，分页批次不再执行 COUNT；服装只查当前页角色。
    """
    offset = max(0, offset)
    limit = CHAR_PAGE_LIMIT if limit <= 0 else max(20, min(limit, CHAR_PAGE_MAX_LIMIT))
    if q:
        like = f"%{q}%"
        where = " WHERE name LIKE ? OR lora LIKE ? OR trigger_words LIKE ? OR appearance LIKE ? OR notes LIKE ?"
        params = [like, like, like, like, like]
    else:
        where, params = "", []
    with connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM characters{where} ORDER BY updated_at DESC LIMIT ? OFFSET ?",
            (*params, limit + 1, offset),
        ).fetchall()
        has_more = len(rows) > limit
        rows = rows[:limit]
        ids = [r["id"] for r in rows]
        outfit_map: dict[int, list] = {cid: [] for cid in ids}
        if ids:
            placeholders = ",".join("?" for _ in ids)
            outfits = conn.execute(
                f"SELECT * FROM character_outfits WHERE character_id IN ({placeholders}) ORDER BY character_id, id",
                ids,
            ).fetchall()
            for o in outfits:
                outfit_map.setdefault(o["character_id"], []).append(o)
    return [dict(r) for r in rows], outfit_map, has_more, limit


@app.get("/characters", response_class=HTMLResponse)
def characters(request: Request, q: str = "", offset: int = 0, limit: int = CHAR_PAGE_LIMIT):
    rows, outfit_map, has_more, page_limit = get_characters_page(q, offset, limit)
    return templates.TemplateResponse(
        request,
        "characters.html",
        {
            "rows": rows,
            "outfit_map": outfit_map,
            "q": q,
            "has_more": has_more,
            "next_offset": offset + len(rows),
            "loaded_count": offset + len(rows),
            "page_limit": page_limit,
        },
    )


@app.get("/api/characters/page")
def api_characters_page(q: str = "", offset: int = 0, limit: int = CHAR_PAGE_LIMIT):
    rows, outfit_map, has_more, page_limit = get_characters_page(q, offset, limit)
    payload_rows = []
    for row in rows:
        row = dict(row)
        row["outfits"] = [
            {"id": o["id"], "name": o["name"], "tags": o["tags"], "notes": o["notes"]}
            for o in outfit_map.get(row["id"], [])
        ]
        payload_rows.append(row)
    return JSONResponse(
        {"rows": payload_rows, "next_offset": offset + len(rows), "has_more": has_more, "limit": page_limit, "q": q}
    )


@app.post("/characters/add")
def add_character(
    name: str = Form(...),
    lora: str = Form(""),
    lora_weight: float = Form(1.0),
    trigger_words: str = Form(""),
    appearance: str = Form(""),
    notes: str = Form(""),
):
    upsert_character(name=name, lora=lora, lora_weight=lora_weight, trigger_words=trigger_words, appearance=appearance, notes=notes)
    return redirect("/characters")


@app.post("/characters/{char_id}/update")
def update_character(
    char_id: int,
    name: str = Form(...),
    lora: str = Form(""),
    lora_weight: float = Form(1.0),
    trigger_words: str = Form(""),
    appearance: str = Form(""),
    notes: str = Form(""),
):
    with connect() as conn:
        conn.execute(
            """
            UPDATE characters SET name=?, lora=?, lora_weight=?, trigger_words=?, appearance=?, notes=?, updated_at=CURRENT_TIMESTAMP
            WHERE id=?
            """,
            (name, lora, lora_weight, trigger_words, appearance, notes, char_id),
        )
    return redirect("/characters")


@app.post("/characters/{char_id}/delete")
def delete_character(char_id: int):
    with connect() as conn:
        conn.execute("DELETE FROM characters WHERE id=?", (char_id,))
    return redirect("/characters")


@app.post("/characters/{char_id}/outfits/add")
def add_character_outfit(char_id: int, name: str = Form(...), tags: str = Form(""), notes: str = Form("")):
    add_outfit(char_id, name=name, tags=tags, notes=notes)
    return redirect("/characters")


@app.post("/characters/{char_id}/outfits/{outfit_id}/delete")
def delete_outfit(char_id: int, outfit_id: int):
    with connect() as conn:
        conn.execute("DELETE FROM character_outfits WHERE id=? AND character_id=?", (outfit_id, char_id))
    return redirect("/characters")


# ─── 工坊 ─────────────────────────────────────────────────────────────────────


def get_characters_data() -> list[dict]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM characters ORDER BY updated_at DESC").fetchall()
        outfits = conn.execute("SELECT * FROM character_outfits ORDER BY character_id, id").fetchall()
    outfit_map: dict[int, list[dict]] = {}
    for outfit in outfits:
        outfit_map.setdefault(outfit["character_id"], []).append(
            {"id": outfit["id"], "name": outfit["name"], "tags": outfit["tags"]}
        )
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "lora": row["lora"],
            "lora_weight": row["lora_weight"],
            "trigger_words": row["trigger_words"],
            "appearance": row["appearance"],
            "outfits": outfit_map.get(row["id"], []),
        }
        for row in rows
    ]


def get_recipes_data(recipe_type: str = "") -> list[dict]:
    query = "SELECT * FROM recipes"
    params: list[str] = []
    if recipe_type:
        query += " WHERE type = ?"
        params.append(recipe_type)
    query += " ORDER BY type, updated_at DESC"
    with connect() as conn:
        return [dict(row) for row in conn.execute(query, params).fetchall()]


@app.get("/workshop", response_class=HTMLResponse)
def workshop(request: Request):
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    return templates.TemplateResponse(
        request,
        "workshop.html",
        {
            "characters": get_characters_data(),
            "recipes": get_recipes_data(),
            "settings": settings,
        },
    )


# ─── 工坊 JSON API ────────────────────────────────────────────────────────────


def _copilot_connect():
    return connect()


def _session_snapshot_from_body(body: dict | None) -> dict:
    body = body if isinstance(body, dict) else {}
    extra = body.get("context_snapshot")
    context = body.get("context") if isinstance(body.get("context"), dict) else {}
    return snapshot_from_context(context, extra if isinstance(extra, dict) else None)


def _copilot_error_payload(message: str, session: dict | None = None, user_message=None, assistant_message=None) -> dict:
    payload = {"error": message}
    if session:
        payload["session_id"] = session["id"]
        payload["session"] = session
    if user_message:
        payload["user_message_id"] = user_message["id"]
    if assistant_message:
        payload["assistant_message_id"] = assistant_message["id"]
    return payload


@app.get("/api/workshop/copilot/sessions")
def api_list_copilot_sessions(q: str = ""):
    sessions = list_sessions(q=q, connect_factory=_copilot_connect)
    return JSONResponse({"sessions": sessions})


@app.post("/api/workshop/copilot/sessions")
def api_create_copilot_session(request_body: dict | None = None):
    body = request_body if isinstance(request_body, dict) else {}
    title = str(body.get("title") or "").strip()
    snapshot = _session_snapshot_from_body(body)
    session = create_session(
        title=title,
        context_snapshot=snapshot,
        connect_factory=_copilot_connect,
    )
    return JSONResponse(session)


@app.get("/api/workshop/copilot/sessions/{session_id}")
def api_get_copilot_session(session_id: str):
    try:
        detail = get_session_detail(session_id, connect_factory=_copilot_connect)
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)
    return JSONResponse(detail)


@app.patch("/api/workshop/copilot/sessions/{session_id}")
def api_patch_copilot_session(session_id: str, request_body: dict | None = None):
    body = request_body if isinstance(request_body, dict) else {}
    if "title" not in body:
        return JSONResponse({"error": "缺少 title"}, status_code=400)
    try:
        session = rename_session(session_id, str(body.get("title") or ""), connect_factory=_copilot_connect)
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    return JSONResponse(session)


@app.delete("/api/workshop/copilot/sessions/{session_id}")
def api_delete_copilot_session(session_id: str):
    try:
        session = delete_session(session_id, connect_factory=_copilot_connect)
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)
    remaining = list_sessions(connect_factory=_copilot_connect)
    return JSONResponse({"ok": True, "id": session["id"], "sessions": remaining})


@app.patch("/api/workshop/copilot/sessions/{session_id}/messages/{message_id}")
def api_patch_copilot_message(session_id: str, message_id: str, request_body: dict | None = None):
    body = request_body if isinstance(request_body, dict) else {}
    try:
        message = patch_message_content(session_id, message_id, body, connect_factory=_copilot_connect)
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)
    return JSONResponse(message)


@app.post("/api/workshop/copilot")
def api_workshop_copilot(request_body: dict):
    """工坊 Copilot：一次请求内校验 Session、落库 user/assistant、再调用 LLM。"""
    body = request_body if isinstance(request_body, dict) else {}
    snapshot = _session_snapshot_from_body(body)
    try:
        session = resolve_or_create_session(
            body.get("session_id"),
            context_snapshot=snapshot,
            connect_factory=_copilot_connect,
        )
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)

    stored = []
    try:
        stored = get_session_detail(session["id"], connect_factory=_copilot_connect)["messages"]
    except SessionNotFound:
        return JSONResponse({"error": "会话不存在"}, status_code=404)

    work_request = dict(body)
    work_request["history"] = adapt_history_for_llm(stored)
    action = str(work_request.get("action") or "").strip()
    instruction = "" if work_request.get("instruction") is None else str(work_request.get("instruction"))
    context = work_request.get("context") if isinstance(work_request.get("context"), dict) else {}
    raw_enabled = context.get("enabled_contexts")
    enabled = [item for item in raw_enabled if item in ("positive", "negative", "recipe")] if isinstance(raw_enabled, list) else []
    user_msg = append_message(
        session["id"],
        "user",
        build_user_content(
            text=user_visible_text(action, instruction),
            action=action,
            contexts=enabled,
        ),
        connect_factory=_copilot_connect,
    )
    session = get_session_detail(session["id"], connect_factory=_copilot_connect)["session"]

    settings = _llm_settings_row()
    settings_error = _copilot_settings_error(settings)
    if settings_error:
        err_msg = append_message(
            session["id"],
            "error",
            build_error_content(message=settings_error),
            connect_factory=_copilot_connect,
        )
        session = get_session_detail(session["id"], connect_factory=_copilot_connect)["session"]
        return JSONResponse(
            _copilot_error_payload(
                settings_error,
                session,
                user_msg,
                err_msg,
            ),
            status_code=400,
        )
    use_tools = bool(work_request.get("use_tools", True))
    try:
        result = generate_suggestion(
            work_request,
            base_url=settings["base_url"],
            api_key=settings["api_key"],
            model=settings["model"],
            extra_system_prompt=settings["default_system_prompt"] or "",
            **({} if use_tools else {"tool_registry": {}}),
        )
    except CopilotError as exc:
        status_code = getattr(exc, "status_code", 500) or 500
        message = _gacha_error_message(exc, settings["api_key"])
        err_msg = append_message(
            session["id"],
            "error",
            build_error_content(message=message),
            connect_factory=_copilot_connect,
        )
        session = get_session_detail(session["id"], connect_factory=_copilot_connect)["session"]
        return JSONResponse(_copilot_error_payload(message, session, user_msg, err_msg), status_code=status_code)

    asst = append_message(
        session["id"],
        "assistant",
        build_assistant_content(result, tools=result.get("tools") if isinstance(result.get("tools"), list) else []),
        connect_factory=_copilot_connect,
    )
    session = get_session_detail(session["id"], connect_factory=_copilot_connect)["session"]
    result["session_id"] = session["id"]
    result["session"] = session
    result["user_message_id"] = user_msg["id"]
    result["assistant_message_id"] = asst["id"]
    return JSONResponse(result)


MSG_LLM_UNCONFIGURED = "LLM 未配置，请先在工坊助手设置中填写 API"
MSG_COPILOT_DISABLED = "AI 提示词助手已关闭，请在设置中启用"
MSG_NEED_URL_KEY = "请先配置 base_url 和 API Key"


def _truthy(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value or "").strip().lower()
    return text in ("1", "true", "yes", "on")


def _row_value(row, key, default=""):
    if row is None:
        return default
    try:
        value = row[key]
    except (IndexError, KeyError):
        return default
    return default if value is None else value


def _llm_settings_row():
    with connect() as conn:
        copilot_row = conn.execute("SELECT * FROM copilot_llm_settings WHERE id=1").fetchone()
        global_row = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    if copilot_row is None and global_row is None:
        return None
    if copilot_row is None:
        return dict(global_row)
    merged = dict(copilot_row)
    # 当工坊 Copilot 尚未配置 api_key 或 base_url 时，自动回退继承全局 llm_settings 的对应配置
    if global_row is not None and (
        not str(merged.get("base_url") or "").strip()
        or not str(merged.get("api_key") or "").strip()
    ):
        for field in ("base_url", "api_key", "model"):
            if not str(merged.get(field) or "").strip():
                fallback_val = str(_row_value(global_row, field) or "").strip()
                if fallback_val:
                    merged[field] = fallback_val
    return merged


def _copilot_enabled(row) -> bool:
    value = _row_value(row, "copilot_enabled", 1)
    try:
        return bool(int(value))
    except (TypeError, ValueError):
        return True


LLM_DEFAULT_TIMEOUT_MS = 60000
LLM_DEFAULT_RETRIES = 3
LLM_TIMEOUT_RANGE_MS = (1000, 600000)
LLM_RETRIES_RANGE = (0, 10)


def _coerce_int(value, default: int, low: int, high: int) -> int:
    """非法值回退缺省，合法值钳制到范围内。"""
    try:
        num = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, num))


def _llm_timeout_ms(row) -> int:
    return _coerce_int(_row_value(row, "timeout", None), LLM_DEFAULT_TIMEOUT_MS, *LLM_TIMEOUT_RANGE_MS)


def _llm_retries(row) -> int:
    return _coerce_int(_row_value(row, "retries", None), LLM_DEFAULT_RETRIES, *LLM_RETRIES_RANGE)


def _public_llm_settings(row) -> dict:
    return {
        "enabled": _copilot_enabled(row),
        "base_url": str(_row_value(row, "base_url") or ""),
        "model": str(_row_value(row, "model") or ""),
        "has_key": bool(_row_value(row, "api_key")),
        "default_system_prompt": str(_row_value(row, "default_system_prompt") or ""),
        "timeout": _llm_timeout_ms(row),
        "retries": _llm_retries(row),
    }


def _copilot_settings_error(settings) -> str | None:
    if not _copilot_enabled(settings):
        return MSG_COPILOT_DISABLED
    if not settings or not settings["base_url"] or not settings["api_key"] or not settings["model"]:
        return MSG_LLM_UNCONFIGURED
    return None


def _retain_blank_api_key(existing, incoming) -> str:
    """空白或未提供的 api_key 视为未改，保留已保存密钥。"""
    if incoming is None:
        return existing or ""
    text = str(incoming).strip()
    return text if text else (existing or "")


def _save_llm_settings_payload(body: dict) -> dict:
    body = body if isinstance(body, dict) else {}
    with connect() as conn:
        row = conn.execute("SELECT * FROM copilot_llm_settings WHERE id=1").fetchone()
        base_url = str(body["base_url"]).strip() if "base_url" in body else (_row_value(row, "base_url") or "")
        model = str(body["model"]).strip() if "model" in body else (_row_value(row, "model") or "")
        prompt = str(body["default_system_prompt"]) if "default_system_prompt" in body else (_row_value(row, "default_system_prompt") or "")
        enabled = 1 if _copilot_enabled(row) else 0
        if "enabled" in body:
            enabled = 1 if _truthy(body.get("enabled")) else 0
        incoming_key = body.get("api_key") if "api_key" in body else None
        api_key = _retain_blank_api_key(_row_value(row, "api_key") or "", incoming_key)
        timeout = _llm_timeout_ms(row)
        retries = _llm_retries(row)
        if "timeout" in body:
            timeout = _coerce_int(body.get("timeout"), timeout, *LLM_TIMEOUT_RANGE_MS)
        if "retries" in body:
            retries = _coerce_int(body.get("retries"), retries, *LLM_RETRIES_RANGE)
        conn.execute(
            """
            UPDATE copilot_llm_settings
            SET base_url=?, model=?, api_key=?, default_system_prompt=?, copilot_enabled=?, timeout=?, retries=?
            WHERE id=1
            """,
            (base_url, model, api_key, prompt, enabled, timeout, retries),
        )
        row = conn.execute("SELECT * FROM copilot_llm_settings WHERE id=1").fetchone()
    return _public_llm_settings(_llm_settings_row() or row)


@app.get("/api/copilot/settings")
def api_copilot_settings_get():
    return JSONResponse(_public_llm_settings(_llm_settings_row()))


@app.post("/api/copilot/settings")
def api_copilot_settings_post(request_body: dict | None = None):
    settings = _save_llm_settings_payload(request_body or {})
    return JSONResponse({"ok": True, "settings": settings})


@app.get("/api/copilot/models")
def api_copilot_models():
    settings = _llm_settings_row()
    if not settings or not settings["base_url"] or not settings["api_key"]:
        return JSONResponse({"error": MSG_NEED_URL_KEY}, status_code=400)
    timeout_seconds = max(1, _llm_timeout_ms(settings) // 1000)
    try:
        models = list_models(settings["base_url"], settings["api_key"], timeout=timeout_seconds)
    except Exception as exc:
        return JSONResponse({"error": _gacha_error_message(exc, settings["api_key"] or "")}, status_code=500)
    return JSONResponse({"models": models})


@app.post("/api/copilot/test")
def api_copilot_test():
    settings = _llm_settings_row()
    error = _copilot_settings_error(settings)
    if error:
        return JSONResponse({"error": error}, status_code=400)
    timeout_seconds = max(1, _llm_timeout_ms(settings) // 1000)
    attempts = _llm_retries(settings) + 1
    last_exc: Exception | None = None
    for _ in range(attempts):
        try:
            answer = chat_completion_messages(
                settings["base_url"],
                settings["api_key"],
                settings["model"],
                [{"role": "user", "content": "Hi"}],
                max_tokens=5,
                timeout=timeout_seconds,
            )
            return JSONResponse({"ok": True, "result": answer})
        except Exception as exc:
            last_exc = exc
    return JSONResponse({"error": _gacha_error_message(last_exc, settings["api_key"] or "")}, status_code=500)


@app.get("/api/tags/page")
def api_tags_page(
    q: str = "",
    category: str = "",
    subcategory: str = "",
    offset: int = 0,
    limit: int = 80,
    include_count: bool = False,
):
    query, count_query, params, count_params, offset, limit = get_tag_rows(q, category, subcategory, offset, limit)
    # 多取一行探测是否还有后续批次，分页默认不再重复执行 COUNT
    params[-2] = limit + 1
    with connect() as conn:
        rows = [dict(r) for r in conn.execute(query, params).fetchall()]
        has_more = len(rows) > limit
        payload = {"rows": rows[:limit], "next_offset": offset + min(len(rows), limit), "has_more": has_more}
        if include_count:
            payload["shown_count"] = conn.execute(count_query, count_params).fetchone()[0]
    return JSONResponse(payload)


@app.get("/api/tags/filter")
def api_tags_filter(q: str = "", category: str = "", subcategory: str = "", limit: int = 80):
    """筛选局部刷新：一次返回首批行、分类统计与计数，前端不再解析整页 HTML。"""
    with connect() as conn:
        rows, shown_count, total_count, categories, subcategories = get_tags_page_data(
            conn, q, category, subcategory, 0, limit
        )
    return JSONResponse(
        {
            "rows": [dict(r) for r in rows],
            "next_offset": len(rows),
            "has_more": len(rows) < shown_count,
            "shown_count": shown_count,
            "total_count": total_count,
            "q": q,
            "category": category,
            "subcategory": subcategory,
            "categories": [{"category": r["category"], "count": r["count"]} for r in categories],
            "subcategories": [{"subcategory": r["subcategory"], "count": r["count"]} for r in subcategories],
        }
    )


@app.get("/api/tags/lookup")
def api_tags_lookup(q: str = ""):
    tags = [t.strip() for t in q.split(",") if t.strip()]
    if not tags:
        return {}
    placeholders = ",".join("?" for _ in tags)
    with connect() as conn:
        rows = conn.execute(
            f"SELECT tag, zh, category, subcategory FROM tags WHERE tag IN ({placeholders})",
            tags,
        ).fetchall()
    return {r["tag"]: dict(r) for r in rows}


@app.get("/api/characters")
def api_characters():
    return JSONResponse(get_characters_data())


@app.get("/api/recipes")
def api_recipes(type: str = ""):
    return JSONResponse(get_recipes_data(type))


@app.post("/api/llm/optimize")
def api_llm_optimize(request_body: dict):
    prompt_text = request_body.get("prompt", "")
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    if not settings["base_url"] or not settings["model"]:
        return JSONResponse({"error": "LLM 未配置，请先在设置中配置 API"}, status_code=400)
    system = settings["default_system_prompt"] or "你是提示词优化助手，帮助用户优化 Stable Diffusion 提示词。保持英文 tag 格式，用逗号分隔。"
    user_msg = f"请优化以下提示词，使其更精确、更有表现力，保持相同风格和主题：\n\n{prompt_text}"
    try:
        answer = chat_completion(settings["base_url"], settings["api_key"], settings["model"], system, user_msg)
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)
    return JSONResponse({"result": answer})


# ─── 抽卡（AI 提示词生成器）───────────────────────────────────────────────────

GACHA_INDEX = BASE_DIR / "static" / "gacha" / "index.html"

# 抽卡键值存储的拒绝名单：API Key 相关只存服务端 llm_settings，绝不落 gacha_store。
GACHA_STORE_KEY_DENYLIST = ("sd_api_key", "sd_api_keys")


def _gacha_key_allowed(key: str) -> bool:
    key = (key or "").strip()
    if not key.startswith("sd_"):
        return False
    return not any(bad in key for bad in GACHA_STORE_KEY_DENYLIST)


def _gacha_error_message(exc: Exception, api_key: str = "") -> str:
    """返回可展示的错误文本，并兜底移除服务端密钥。"""
    message = str(exc)
    return message.replace(api_key, "***") if api_key else message


@app.get("/gacha", response_class=HTMLResponse)
def gacha_page():
    return FileResponse(GACHA_INDEX)


@app.get("/api/gacha/settings")
def api_gacha_settings_get():
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    return JSONResponse({
        "base_url": settings["base_url"] or "",
        "model": settings["model"] or "",
        "has_key": bool(settings["api_key"]),
    })


@app.post("/api/gacha/settings")
def api_gacha_settings_post(request_body: dict):
    base_url = str(request_body.get("base_url", "")).strip()
    model = str(request_body.get("model", "")).strip()
    api_key = request_body.get("api_key")
    with connect() as conn:
        if api_key is None:
            conn.execute("UPDATE llm_settings SET base_url=?, model=? WHERE id=1", (base_url, model))
        else:
            conn.execute(
                "UPDATE llm_settings SET base_url=?, model=?, api_key=? WHERE id=1",
                (base_url, model, str(api_key)),
            )
    return JSONResponse({"ok": True})


@app.post("/api/gacha/llm")
def api_gacha_llm(request_body: dict):
    messages = request_body.get("messages")
    if (
        not isinstance(messages, list)
        or not messages
        or any(not isinstance(item, dict) or not item.get("role") or "content" not in item for item in messages)
    ):
        return JSONResponse({"error": "messages 不能为空"}, status_code=400)
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    if not settings["base_url"] or not settings["api_key"] or not settings["model"]:
        return JSONResponse({"error": "LLM 未配置，请先在抽卡设置或衣柜 LLM 页面填写 API"}, status_code=400)
    try:
        answer = chat_completion_messages(
            settings["base_url"],
            settings["api_key"],
            settings["model"],
            messages,
            temperature=request_body.get("temperature", 0.7),
            top_p=request_body.get("top_p"),
            frequency_penalty=request_body.get("frequency_penalty"),
            presence_penalty=request_body.get("presence_penalty"),
            max_tokens=request_body.get("max_tokens", 8192),
        )
    except Exception as exc:
        return JSONResponse({"error": _gacha_error_message(exc, settings["api_key"])}, status_code=500)
    return JSONResponse({"result": answer})


@app.get("/api/gacha/models")
def api_gacha_models():
    with connect() as conn:
        settings = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
    if not settings["base_url"] or not settings["api_key"]:
        return JSONResponse({"error": "请先配置 base_url 和 API Key"}, status_code=400)
    try:
        models = list_models(settings["base_url"], settings["api_key"])
    except Exception as exc:
        return JSONResponse({"error": _gacha_error_message(exc, settings["api_key"])}, status_code=500)
    return JSONResponse({"models": models})


@app.get("/api/gacha/store")
def api_gacha_store_get():
    with connect() as conn:
        rows = conn.execute("SELECT key, value FROM gacha_store").fetchall()
    return JSONResponse({r["key"]: r["value"] for r in rows if _gacha_key_allowed(r["key"])})


@app.post("/api/gacha/store")
def api_gacha_store_post(request_body: dict):
    key = str(request_body.get("key", "")).strip()
    value = request_body.get("value", "")
    if not _gacha_key_allowed(key):
        return JSONResponse({"ok": False, "skipped": True})
    with connect() as conn:
        if value is None:
            conn.execute("DELETE FROM gacha_store WHERE key=?", (key,))
        else:
            conn.execute(
                """
                INSERT INTO gacha_store (key, value)
                VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
                """,
                (key, str(value)),
            )
    return JSONResponse({"ok": True})


def _encode_url_path(value: str) -> str:
    """将相对路径按段进行 URL 编码，供图库静态地址拼接使用。"""
    normalized = str(value or "").replace("\\", "/").lstrip("/")
    return "/".join(quote(part) for part in normalized.split("/") if part)


def _app_dist_dir() -> Path:
    """返回新 React 统一前端构建产物目录路径。"""
    return BASE_DIR / "static" / "app"


def _check_db_ready() -> bool:
    """探测 SQLite 数据库连接与基本查询是否可用。"""
    try:
        with connect() as conn:
            conn.execute("SELECT 1").fetchone()
        return True
    except (sqlite3.Error, OSError):
        return False


def _safe_table_count(conn: sqlite3.Connection, table_name: str) -> int:
    """按白名单表名统计行数，若老库缺少新表则安全降级为 0。"""
    try:
        row = conn.execute(f"SELECT COUNT(*) FROM {table_name}").fetchone()
        return int(row[0]) if row else 0
    except sqlite3.OperationalError as exc:
        if "no such table" in str(exc).lower():
            return 0
        raise


def _resolve_app_asset(dist_dir: Path, asset_path: str) -> Path | None:
    """解析 /app 下的静态文件路径，拦截路径穿越、盘符及目录访问。"""
    if not asset_path or "\x00" in asset_path:
        return None
    normalized = asset_path.replace("\\", "/")
    if normalized.startswith("/"):
        return None
    parts = [part for part in normalized.split("/") if part]
    if not parts or any(part in (".", "..") or ":" in part for part in parts):
        return None
    try:
        root_resolved = dist_dir.resolve()
        candidate = root_resolved.joinpath(*parts).resolve()
        if not candidate.is_file():
            return None
    except (OSError, ValueError, RuntimeError):
        return None
    if candidate == root_resolved or root_resolved not in candidate.parents:
        return None
    return candidate


def _render_app_not_built_html() -> str:
    """生成桌面前端尚未构建时的友好中文 503 提示页。"""
    return """<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>桌面统一前端尚未构建 - 夜之主衣柜</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #050816; color: #edf2ff; font-family: "Microsoft YaHei", system-ui, sans-serif; }
    .card { max-width: 560px; width: 100%; padding: 28px 32px; border-radius: 20px; background: rgba(15, 23, 42, .88); border: 1px solid rgba(148, 163, 184, .2); box-shadow: 0 20px 50px rgba(0, 0, 0, .4); }
    h1 { margin: 0 0 12px; font-size: 22px; color: #d8b4fe; }
    p { margin: 0 0 14px; line-height: 1.7; color: #cbd5e1; font-size: 14px; }
    pre { margin: 0 0 18px; padding: 12px 14px; border-radius: 12px; background: #0b1120; border: 1px solid rgba(168, 85, 247, .35); color: #7dd3fc; font-family: ui-monospace, Consolas, monospace; font-size: 13px; overflow-x: auto; }
    a { display: inline-block; padding: 9px 16px; border-radius: 10px; background: linear-gradient(135deg, #8b5cf6, #6d28d9); color: #fff; text-decoration: none; font-size: 13px; }
  </style>
</head>
<body>
  <section class="card">
    <h1>新版 React 统一前端尚未构建</h1>
    <p>当前未检测到前端构建产物（<code>static/app/index.html</code>）。请在项目根目录执行以下命令完成构建后刷新页面：</p>
    <pre>cd desktop &amp;&amp; npm run build</pre>
    <a href="/">返回经典 Web 界面</a>
  </section>
</body>
</html>"""


@app.get("/api/health")
def api_health():
    """桌面端 Sidecar 探活与运行状态检查接口。"""
    return JSONResponse(
        {
            "ok": True,
            "status": "ok",
            "version": app.version,
            "db_ready": _check_db_ready(),
            "started_at": _SERVER_STARTED_AT,
            "uptime_seconds": max(0.0, time.monotonic() - _SERVER_STARTED_MONOTONIC),
            "pid": os.getpid(),
            "app_bundle_ready": (_app_dist_dir() / "index.html").is_file(),
        }
    )


@app.get("/api/dashboard")
def api_dashboard():
    """返回首页总览所需的计数与最近记录（严格脱敏，不包含敏感路径或密钥）。"""
    with connect() as conn:
        counts = {
            "tags": _safe_table_count(conn, "tags"),
            "characters": _safe_table_count(conn, "characters"),
            "recipes": _safe_table_count(conn, "recipes"),
            "gallery": _safe_table_count(conn, "gallery_images"),
            "workflows": _safe_table_count(conn, "workflows"),
            "loras": _safe_table_count(conn, "lora_cards"),
            "comfy_scripts": _safe_table_count(conn, "comfy_deploy_scripts"),
        }
        gallery_rows = conn.execute(
            """
            SELECT id, title, path, created_at
            FROM gallery_images
            ORDER BY created_at DESC, id DESC
            LIMIT 8
            """
        ).fetchall()
        recipe_rows = conn.execute(
            """
            SELECT id, name, type, updated_at
            FROM recipes
            ORDER BY updated_at DESC, id DESC
            LIMIT 8
            """
        ).fetchall()
        # 角色表没有分类列；保留接口字段，但不从备注等私密内容推断分类。
        character_rows = conn.execute(
            """
            SELECT id, name, '' AS category, updated_at
            FROM characters
            ORDER BY updated_at DESC, id DESC
            LIMIT 8
            """
        ).fetchall()
        try:
            job_rows = conn.execute(
                """
                SELECT id, script_id, action, status, created_at
                FROM comfy_deploy_jobs
                ORDER BY created_at DESC, id DESC
                LIMIT 8
                """
            ).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc).lower():
                job_rows = []
            else:
                raise

    recent_gallery = []
    for row in gallery_rows:
        path = (row["path"] or "").replace("\\", "/")
        # 图库路径正常为相对路径；异常旧记录不向桌面端暴露绝对路径或生成越界地址。
        if path.startswith("/") or any(part in (".", "..") or ":" in part or "\x00" in part for part in path.split("/")):
            path = ""
        recent_gallery.append({
            "id": row["id"],
            "title": row["title"] or "",
            "path": path,
            "url": f"/gallery-files/{_encode_url_path(path)}" if path else "",
            "created_at": row["created_at"] or "",
        })
    recent_recipes = [
        {
            "id": row["id"],
            "name": row["name"] or "",
            "category": row["type"] or "",
            "updated_at": row["updated_at"] or "",
        }
        for row in recipe_rows
    ]
    recent_jobs = [
        {
            "id": row["id"],
            "script_id": row["script_id"],
            "action": row["action"] or "",
            "status": row["status"] or "",
            "created_at": row["created_at"] or "",
        }
        for row in job_rows
    ]
    return JSONResponse(
        {
            "version": app.version,
            "counts": counts,
            "stats": {("images" if key == "gallery" else key): value for key, value in counts.items()},
            "recent_gallery": recent_gallery,
            "recent_images": recent_gallery,
            "recent_characters": [dict(row) for row in character_rows],
            "recent_recipes": recent_recipes,
            "recent_jobs": recent_jobs,
        }
    )


@app.get("/assets/{asset_path:path}")
def serve_desktop_app_asset(asset_path: str):
    """兼容从 GET / 或 /app 访问新版前端时对 ./assets/* 静态资源的请求。"""
    assets_dir = _app_dist_dir() / "assets"
    asset_file = _resolve_app_asset(assets_dir, asset_path)
    if asset_file is None:
        return JSONResponse({"detail": "静态资源不存在"}, status_code=404)
    return FileResponse(asset_file)


@app.get("/app")
@app.get("/app/{asset_path:path}")
def serve_desktop_app(asset_path: str = ""):
    """托管 React 统一前端构建产物，并支持 SPA 路由回退与未构建 503 中文提示。"""
    dist_dir = _app_dist_dir()
    index_file = dist_dir / "index.html"
    if not index_file.is_file():
        return HTMLResponse(_render_app_not_built_html(), status_code=503)

    asset_file = _resolve_app_asset(dist_dir, asset_path)
    if asset_file is not None:
        return FileResponse(asset_file)
    return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
