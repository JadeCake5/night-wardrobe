"""创作主链路 JSON 接口；旧页面与表单路由保持独立。"""

from __future__ import annotations

import sqlite3
import uuid
from pathlib import Path, PurePosixPath
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, File, Form, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from PIL import UnidentifiedImageError
from starlette.exceptions import HTTPException

from . import db, gallery, workflows
from .folder_ops import (
    FolderOperationError,
    build_folder_inventory_map,
    delete_gallery_images,
    delete_managed_folder,
    list_folder_options,
    move_gallery_images,
    move_managed_folder,
    normalize_relative_folder,
    resolve_folder,
)


class CreationError(ValueError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


class CreationRoute(APIRoute):
    """只统一新增接口的错误，不覆盖应用级处理器。"""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                return await handler(request)
            except CreationError as exc:
                return error_response(exc.status, exc.code, str(exc))
            except RequestValidationError:
                return error_response(400, "invalid", "请求参数缺失、类型错误或超出允许范围")
            except HTTPException as exc:
                return error_response(exc.status_code, "invalid", "请求格式不合法")
            except FolderOperationError as exc:
                status = {"not_found": 404, "conflict": 409, "not_empty": 409, "io_error": 500}.get(exc.code, 400)
                message = "文件操作失败，请稍后重试" if status == 500 else str(exc)
                return error_response(status, exc.code, message)
            except sqlite3.IntegrityError:
                return error_response(409, "conflict", "记录名称冲突或关联记录不存在")
            except sqlite3.OperationalError as exc:
                busy = "locked" in str(exc).lower() or "busy" in str(exc).lower()
                return error_response(503 if busy else 500, "database_busy" if busy else "database_error",
                                      "数据库正忙，请稍后重试" if busy else "数据库操作失败")
            except ValueError:
                return error_response(400, "invalid", "参数或文件内容不合法")
            except (UnidentifiedImageError, SyntaxError):
                return error_response(400, "invalid", "无法识别上传的图片内容")
            except OSError:
                return error_response(500, "io_error", "文件读写失败，请检查目录及文件状态")
            except Exception:
                return error_response(500, "internal_error", "创作接口处理失败，请稍后重试")

        return handle


creation_router = APIRouter(prefix="/api", tags=["创作主链路"], route_class=CreationRoute)


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CharacterPatch(Payload):
    name: str = ""
    lora: str = ""
    lora_weight: float = Field(default=1.0, allow_inf_nan=False)
    trigger_words: str = ""
    appearance: str = ""
    notes: str = ""


class CharacterCreate(CharacterPatch):
    name: str


class OutfitCreate(Payload):
    name: str
    tags: str = ""
    notes: str = ""


class RecipePatch(Payload):
    name: str = ""
    type: str = "scene"
    positive: str = Field(default="", validation_alias=AliasChoices("positive_prompt", "positive"))
    negative: str = Field(default="", validation_alias=AliasChoices("negative_prompt", "negative"))
    params_json: str = ""
    notes: str = ""


class RecipeCreate(RecipePatch):
    name: str


class WorkflowPatch(Payload):
    title: str = ""
    category: str = ""
    notes: str = ""


class FolderPayload(Payload):
    folder: str = ""


class FolderCreate(Payload):
    parent: str = ""
    name: str


class FolderMove(Payload):
    source: str
    destination: str


class FolderDelete(Payload):
    folder: str
    recursive: bool = Field(default=False, strict=True)


class ImageIds(Payload):
    ids: list[Annotated[int, Field(gt=0, strict=True)]] = Field(min_length=1)


class ImageMove(ImageIds):
    destination: str


def require_name(name: str) -> None:
    if not name.strip():
        raise CreationError(400, "invalid", "名称不能为空")


def record(conn, table: str, row_id: int) -> dict:
    # 表名仅由下方路由常量提供，不接受请求参数。
    row = conn.execute(f"SELECT * FROM {table} WHERE id=?", (row_id,)).fetchone()
    if row is None:
        raise CreationError(404, "not_found", "记录不存在")
    result = dict(row)
    if table == "characters":
        result["outfits"] = [dict(item) for item in conn.execute(
            "SELECT id, name, tags, notes FROM character_outfits WHERE character_id=? ORDER BY id", (row_id,)
        )]
    elif table == "recipes":
        result.update(positive=result["positive_prompt"], negative=result["negative_prompt"])
    elif table == "workflows":
        result["download_url"] = f"/workflow-download/{row_id}"
    return result


def patch_record(table: str, row_id: int, changes: dict) -> dict:
    with db.connect() as conn:
        record(conn, table, row_id)
        if not changes:
            raise CreationError(400, "invalid", "至少提供一个更新字段")
        if "name" in changes:
            require_name(changes["name"])
        if "type" in changes:
            require_name(changes["type"])
        columns = ", ".join(f"{key}=?" for key in changes)
        conn.execute(f"UPDATE {table} SET {columns}, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                     (*changes.values(), row_id))
        return record(conn, table, row_id)


def delete_record(table: str, row_id: int) -> dict:
    with db.connect() as conn:
        record(conn, table, row_id)
        conn.execute(f"DELETE FROM {table} WHERE id=?", (row_id,))
    return {"ok": True, "deleted_id": row_id}


@creation_router.post("/characters", status_code=201)
def create_character(body: CharacterCreate):
    require_name(body.name)
    with db.connect() as conn:
        if conn.execute("SELECT id FROM characters WHERE name=?", (body.name,)).fetchone():
            raise CreationError(409, "conflict", "角色名称已存在")
    char_id = db.upsert_character(**body.model_dump())
    with db.connect() as conn:
        return {"character": record(conn, "characters", char_id)}


@creation_router.patch("/characters/{char_id}")
def patch_character(char_id: int, body: CharacterPatch):
    return {"character": patch_record("characters", char_id, body.model_dump(exclude_unset=True))}


@creation_router.delete("/characters/{char_id}")
def remove_character(char_id: int):
    return delete_record("characters", char_id)


@creation_router.post("/characters/{char_id}/outfits", status_code=201)
def create_outfit(char_id: int, body: OutfitCreate):
    require_name(body.name)
    with db.connect() as conn:
        record(conn, "characters", char_id)
    db.add_outfit(char_id, **body.model_dump())
    with db.connect() as conn:
        return {"character": record(conn, "characters", char_id)}


@creation_router.delete("/characters/{char_id}/outfits/{outfit_id}")
def remove_outfit(char_id: int, outfit_id: int):
    with db.connect() as conn:
        record(conn, "characters", char_id)
        deleted = conn.execute("DELETE FROM character_outfits WHERE id=? AND character_id=?", (outfit_id, char_id))
        if not deleted.rowcount:
            raise CreationError(404, "not_found", "服装不存在或不属于该角色")
        return {"character": record(conn, "characters", char_id)}


def recipe_fields(body: RecipePatch, *, partial: bool = False) -> dict:
    fields = body.model_dump(exclude_unset=partial)
    return {{"positive": "positive_prompt", "negative": "negative_prompt"}.get(key, key): value
            for key, value in fields.items()}


@creation_router.get("/recipes/list")
def list_recipes(type: str = "", q: str = ""):
    query = "SELECT * FROM recipes WHERE 1=1"
    params = []
    if type:
        query += " AND type=?"
        params.append(type)
    if q:
        query += " AND (name LIKE ? OR positive_prompt LIKE ? OR negative_prompt LIKE ? OR notes LIKE ?)"
        params.extend([f"%{q}%"] * 4)
    with db.connect() as conn:
        rows = conn.execute(query + " ORDER BY updated_at DESC, id DESC", params).fetchall()
    return {"recipes": [dict(row, positive=row["positive_prompt"], negative=row["negative_prompt"]) for row in rows]}


@creation_router.post("/recipes", status_code=201)
def create_recipe(body: RecipeCreate):
    require_name(body.name)
    require_name(body.type)
    db.upsert_recipe(**recipe_fields(body), source="手工添加")
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM recipes WHERE name=? AND type=?", (body.name, body.type)).fetchone()
        return {"recipe": record(conn, "recipes", row["id"])}


@creation_router.patch("/recipes/{recipe_id}")
def patch_recipe(recipe_id: int, body: RecipePatch):
    return {"recipe": patch_record("recipes", recipe_id, recipe_fields(body, partial=True))}


@creation_router.delete("/recipes/{recipe_id}")
def remove_recipe(recipe_id: int):
    return delete_record("recipes", recipe_id)


def checked_folder(root: Path, folder: str) -> str:
    folder = normalize_relative_folder(folder)
    target = resolve_folder(root, folder, allow_root=True)
    if not target.is_dir():
        raise CreationError(404, "not_found", "文件夹不存在")
    return folder


def folder_data(root: Path, folder: str, extensions: set[str], count_key: str) -> dict:
    inventory = build_folder_inventory_map(root, extensions)
    options = list_folder_options(root, inventory_map=inventory)
    children = [
        {"name": PurePosixPath(path).name, "path": path, count_key: item.tracked_file_count, **item.as_dict()}
        for path, item in inventory.items()
        if path and ("" if str(PurePosixPath(path).parent) == "." else str(PurePosixPath(path).parent)) == folder
    ]
    return {"folder": folder, "folders": sorted(children, key=lambda item: item["name"].lower()),
            "folder_options": options}


def file_filter(folder: str, q: str, fields: tuple[str, ...]) -> tuple[str, list]:
    # 沿用旧页面：搜索跨目录，未搜索时仅列出当前目录直属文件。
    if q:
        return "(" + " OR ".join(f"{field} LIKE ?" for field in fields) + ")", [f"%{q}%"] * len(fields)
    prefix = folder + "/" if folder else ""
    return "substr(path, 1, ?)=? AND instr(substr(path, ?), '/')=0", [len(prefix), prefix, len(prefix) + 1]


@creation_router.get("/gallery")
def list_gallery(folder: str = "", q: str = "", offset: int = Query(0, ge=0), limit: int = Query(48, ge=1, le=200)):
    folder = checked_folder(gallery.GALLERY_DIR, folder)
    where, params = file_filter(folder, q, ("title", "path", "category", "positive_prompt", "negative_prompt", "loras", "notes"))
    columns = "id, title, path, category, positive_prompt, negative_prompt, checkpoint, loras, rating, notes, file_size, created_at, updated_at"
    with db.connect() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM gallery_images WHERE {where}", params).fetchone()[0]
        rows = conn.execute(f"SELECT {columns} FROM gallery_images WHERE {where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?",
                            (*params, limit, offset)).fetchall()
    images = [dict(row, url="/gallery-files/" + quote(row["path"], safe="/")) for row in rows]
    has_more = offset + len(images) < total
    return {"images": images, "total": total, "offset": offset, "limit": limit,
            "next_offset": offset + len(images) if has_more else None, "has_more": has_more,
            **folder_data(gallery.GALLERY_DIR, folder, gallery.IMAGE_EXTENSIONS, "image_count")}


@creation_router.post("/gallery/scan")
def scan_gallery(body: FolderPayload):
    folder = checked_folder(gallery.GALLERY_DIR, body.folder)
    gallery.scan_gallery(gallery.GALLERY_DIR / folder, initialize_db=False)
    return {"ok": True}


def upload_name(root: Path, folder: str, filename: str | None) -> str:
    if not filename or "/" in filename or "\\" in filename:
        raise CreationError(400, "invalid", "上传文件名不合法")
    checked_folder(root, folder)
    relative = f"{folder}/{filename}" if folder else filename
    resolve_folder(root, relative)
    return relative


@creation_router.post("/gallery/upload")
def upload_gallery(files: list[UploadFile] = File(...), folder: str = Form("")):
    folder = checked_folder(gallery.GALLERY_DIR, folder)
    saved = []
    try:
        for file in files:
            filename = upload_name(gallery.GALLERY_DIR, folder, file.filename)
            saved.append(gallery.save_gallery_bytes(file.file.read(), filename))
        gallery.ingest_saved_paths(saved, initialize_db=False)
    except Exception:
        # 定向入库是事务；失败时清理本次文件，避免半批上传。
        for path in saved:
            path.unlink(missing_ok=True)
        raise
    return {"ok": True, "saved": len(saved)}


@creation_router.post("/gallery/images/move")
def move_images(body: ImageMove):
    result = move_gallery_images(gallery.GALLERY_DIR, body.ids, body.destination, connect_factory=db.connect)
    return {"ok": True, "moved": result["moved"]}


@creation_router.post("/gallery/images/delete")
def delete_images(body: ImageIds):
    result = delete_gallery_images(gallery.GALLERY_DIR, body.ids, connect_factory=db.connect)
    return {"ok": True, "deleted": result["deleted"]}


def create_folder(root: Path, body: FolderCreate):
    # 延迟导入仅复用旧页面的名称规则，避免 app 注册路由时循环导入。
    from .app import safe_child_folder_name

    parent = checked_folder(root, body.parent)
    name = safe_child_folder_name(body.name)
    folder = f"{parent}/{name}" if parent else name
    target = resolve_folder(root, folder)
    if target.exists():
        raise CreationError(409, "conflict", "文件夹已存在")
    target.mkdir()
    return {"ok": True, "folder": folder}


def move_folder(root: Path, table: str, extensions: set[str], body: FolderMove):
    move_managed_folder(root, table, body.source, body.destination, tracked_extensions=extensions, connect_factory=db.connect)
    return {"ok": True}


def delete_folder(root: Path, table: str, extensions: set[str], body: FolderDelete):
    delete_managed_folder(root, table, body.folder, recursive=body.recursive,
                          tracked_extensions=extensions, connect_factory=db.connect)
    return {"ok": True}


@creation_router.post("/gallery/folders", status_code=201)
def create_gallery_folder(body: FolderCreate):
    return create_folder(gallery.GALLERY_DIR, body)


@creation_router.post("/gallery/folders/move")
def move_gallery_folder(body: FolderMove):
    return move_folder(gallery.GALLERY_DIR, "gallery_images", gallery.IMAGE_EXTENSIONS, body)


@creation_router.post("/gallery/folders/delete")
def delete_gallery_folder(body: FolderDelete):
    return delete_folder(gallery.GALLERY_DIR, "gallery_images", gallery.IMAGE_EXTENSIONS, body)


@creation_router.get("/workflows")
def list_workflows(folder: str = "", q: str = ""):
    folder = checked_folder(workflows.WORKFLOW_DIR, folder)
    where, params = file_filter(folder, q, ("title", "path", "category", "checkpoint", "loras", "notes"))
    with db.connect() as conn:
        rows = conn.execute(f"SELECT id, title, path, category, node_count, checkpoint, loras, notes, created_at, updated_at FROM workflows WHERE {where} ORDER BY updated_at DESC, id DESC", params).fetchall()
    return {"workflows": [dict(row, download_url=f"/workflow-download/{row['id']}") for row in rows],
            **folder_data(workflows.WORKFLOW_DIR, folder, workflows.WORKFLOW_EXTENSIONS, "workflow_count")}


@creation_router.post("/workflows/scan")
def scan_workflows(body: FolderPayload):
    checked_folder(workflows.WORKFLOW_DIR, body.folder)
    # 现有扫描会删除未扫描到的记录，必须传整个根目录。
    workflows.scan_workflows(workflows.WORKFLOW_DIR)
    return {"ok": True}


@creation_router.post("/workflows/upload", status_code=201)
def upload_workflow(file: UploadFile = File(...), folder: str = Form(""), title: str = Form(""),
                    category: str = Form(""), notes: str = Form("")):
    folder = checked_folder(workflows.WORKFLOW_DIR, folder)
    filename = upload_name(workflows.WORKFLOW_DIR, folder, file.filename)
    if Path(filename).suffix.lower() not in workflows.WORKFLOW_UPLOAD_EXTENSIONS:
        raise CreationError(400, "invalid", "只能上传 JSON 或 PNG 工作流文件")
    try:
        workflows.save_workflow_bytes(file.file.read(), filename, title=title, category=category, notes=notes)
    except workflows.WorkflowPngMetadataError as exc:
        raise CreationError(400, "missing_workflow_metadata", str(exc)) from exc
    return {"ok": True}


@creation_router.patch("/workflows/{workflow_id}")
def patch_workflow(workflow_id: int, body: WorkflowPatch):
    return {"workflow": patch_record("workflows", workflow_id, body.model_dump(exclude_unset=True))}


@creation_router.delete("/workflows/{workflow_id}")
def remove_workflow(workflow_id: int):
    staged = None
    path = None
    try:
        with db.connect() as conn:
            row = record(conn, "workflows", workflow_id)
            path = resolve_folder(workflows.WORKFLOW_DIR, row["path"])
            if path.exists():
                # 暂存文件没有 .json 后缀，失败恢复，避免提交失败时丢失工作流。
                staged = path.with_name(f".{uuid.uuid4().hex}.pending-delete")
                path.rename(staged)
            conn.execute("DELETE FROM workflows WHERE id=?", (workflow_id,))
    except Exception:
        if staged is not None and staged.exists():
            staged.rename(path)
        raise
    if staged is not None:
        staged.unlink()
    return {"ok": True, "deleted_id": workflow_id}


@creation_router.post("/workflows/folders", status_code=201)
def create_workflow_folder(body: FolderCreate):
    return create_folder(workflows.WORKFLOW_DIR, body)


@creation_router.post("/workflows/folders/move")
def move_workflow_folder(body: FolderMove):
    return move_folder(workflows.WORKFLOW_DIR, "workflows", workflows.WORKFLOW_EXTENSIONS, body)


@creation_router.post("/workflows/folders/delete")
def delete_workflow_folder(body: FolderDelete):
    return delete_folder(workflows.WORKFLOW_DIR, "workflows", workflows.WORKFLOW_EXTENSIONS, body)


@creation_router.get("/workshop/bootstrap")
def workshop_bootstrap():
    from .app import _llm_settings_row, _public_llm_settings, get_characters_data, get_recipes_data

    with db.connect() as conn:
        categories = [dict(row) for row in conn.execute("SELECT * FROM categories ORDER BY sort_order, name")]
    return {"characters": get_characters_data(), "recipes": get_recipes_data(), "categories": categories,
            "copilot_settings": _public_llm_settings(_llm_settings_row())}
