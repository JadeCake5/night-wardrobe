from __future__ import annotations

from urllib.parse import urlencode

from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from .db import BASE_DIR
from .manga_composer import RESIZE_LABELS, RESIZE_STRATEGIES
from .manga_service import MangaServiceError, manga_service

router = APIRouter(tags=["漫画"])
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


def error_response(error: MangaServiceError) -> JSONResponse:
    return JSONResponse(
        status_code=error.status_code,
        content={"error": {"code": error.code, "message": error.message}},
    )


def page_redirect(message: str, message_type: str = "success") -> RedirectResponse:
    return RedirectResponse(f"/manga?{urlencode({'message': message, 'message_type': message_type})}", status_code=303)


@router.get("/manga", response_class=HTMLResponse)
def manga_page(request: Request, message: str = "", message_type: str = ""):
    return templates.TemplateResponse(
        request,
        "manga.html",
        {
            "jobs": manga_service.list_jobs(),
            "config": manga_service.get_config(),
            "resize_strategies": [(key, RESIZE_LABELS[key]) for key in RESIZE_STRATEGIES],
            "message": message,
            "message_type": message_type,
        },
    )


@router.get("/api/manga/state")
def manga_state():
    return {
        "config": manga_service.get_config(),
        "jobs": manga_service.list_jobs(),
        "resize_strategies": [{"key": key, "label": RESIZE_LABELS[key]} for key in RESIZE_STRATEGIES],
    }


@router.put("/api/manga/config")
async def update_manga_config_json(request: Request):
    try:
        body = await request.json()
    except ValueError:
        return error_response(MangaServiceError("invalid_config", "配置必须是有效的 JSON 对象"))
    fields = {"output_dir", "proxy", "domains", "duration_ms", "cover_duration_ms", "loop", "resize"}
    if not isinstance(body, dict) or body.keys() - fields:
        return error_response(MangaServiceError("invalid_config", "配置必须是 JSON 对象且只能包含支持的字段"))
    for key in ("output_dir", "proxy", "resize"):
        if key in body:
            if not isinstance(body[key], str):
                return error_response(MangaServiceError("invalid_config", f"{key} 必须是字符串"))
            body[key] = body[key].strip()
    if "domains" in body and not (
        isinstance(body["domains"], str)
        or isinstance(body["domains"], list) and all(isinstance(item, str) for item in body["domains"])
    ):
        return error_response(MangaServiceError("invalid_config", "域名必须是字符串或字符串列表"))
    for key, low, high in (("duration_ms", 10, 60000), ("cover_duration_ms", 10, 60000), ("loop", 0, 9999)):
        if key in body and (type(body[key]) is not int or not low <= body[key] <= high):
            return error_response(MangaServiceError("invalid_config", f"{key} 必须是 {low} 到 {high} 之间的整数"))
    if "resize" in body and body["resize"] not in RESIZE_STRATEGIES:
        return error_response(MangaServiceError("invalid_resize", "尺寸归一化策略必须是 pad/stretch/crop"))
    try:
        # 服务保存时会填充默认值，先合并当前配置以保留未传入的字段。
        manga_service.update_config({**manga_service.get_config(), **body})
        manga_service.ensure_storage()
        return {"ok": True, "config": manga_service.get_config()}
    except MangaServiceError as exc:
        return error_response(MangaServiceError(exc.code, exc.message))
    except (OSError, ValueError):
        return error_response(MangaServiceError("config_save_failed", "保存漫画配置失败，请检查输出目录及文件状态"))


@router.delete("/api/manga/jobs/{job_id}")
def delete_manga_job_json(job_id: int):
    try:
        manga_service.delete_job(job_id)
    except MangaServiceError as exc:
        return error_response(exc)
    return {"ok": True, "deleted_id": job_id}


@router.post("/manga/config")
def update_manga_config(
    output_dir: str = Form(""),
    proxy: str = Form(""),
    domains: str = Form(""),
    duration_ms: int = Form(500),
    cover_duration_ms: int = Form(2000),
    loop: int = Form(0),
    resize: str = Form("pad"),
):
    try:
        manga_service.update_config(
            {
                "output_dir": output_dir.strip(),
                "proxy": proxy.strip(),
                "domains": domains,
                "duration_ms": duration_ms,
                "cover_duration_ms": cover_duration_ms,
                "loop": loop,
                "resize": resize,
            }
        )
        manga_service.ensure_storage()
    except (MangaServiceError, OSError) as exc:
        return page_redirect(f"保存配置失败：{exc}", "error")
    return page_redirect("漫画下载配置已保存")


@router.post("/manga/jobs/download")
async def create_download_job(
    jmid: str = Form(...),
    format: str = Form("pdf"),
    duration_ms: str = Form(""),
    cover_duration_ms: str = Form(""),
    loop: str = Form(""),
    resize: str = Form(""),
    cover: UploadFile | None = File(None),
):
    try:
        job = await manga_service.create_download_job(jmid, format, duration_ms, cover_duration_ms, loop, resize, cover)
    except MangaServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content=job)


@router.post("/manga/jobs/compose")
async def create_compose_job(
    cover: UploadFile = File(...),
    frames: list[UploadFile] = File(...),
    duration_ms: str = Form(""),
    cover_duration_ms: str = Form(""),
    loop: str = Form(""),
    resize: str = Form(""),
):
    try:
        job = await manga_service.create_compose_job(cover, frames, duration_ms, cover_duration_ms, loop, resize)
    except MangaServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content=job)


@router.get("/api/manga/jobs/{job_id}")
def manga_job_status(job_id: int):
    job = manga_service.get_job(job_id)
    if job is None:
        return error_response(MangaServiceError("job_missing", "漫画任务不存在", 404))
    return job


# 同时挂载旧页面路径与 /api 前缀路径，兼容新旧前端下载调用
@router.get("/manga/jobs/{job_id}/download")
@router.get("/api/manga/jobs/{job_id}/download")
def download_manga_job(job_id: int):
    try:
        path, filename = manga_service.get_download(job_id)
    except MangaServiceError as exc:
        return error_response(exc)
    media_type = "application/pdf" if path.suffix.lower() == ".pdf" else "image/png"
    return FileResponse(path, media_type=media_type, filename=filename)


@router.post("/manga/jobs/{job_id}/delete")
def delete_manga_job(job_id: int):
    try:
        manga_service.delete_job(job_id)
    except MangaServiceError as exc:
        return page_redirect(exc.message, "error")
    return page_redirect("漫画任务已删除")
