from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from fastapi import APIRouter, Body, File, Form, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.templating import Jinja2Templates

from .comfy_deploy_service import ComfyDeployServiceError, comfy_deploy_service
from .db import BASE_DIR

router = APIRouter(tags=["ComfyApp部署管理"])
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


def error_response(error: ComfyDeployServiceError) -> JSONResponse:
    payload: dict[str, Any] = {
        "code": error.code,
        "message": error.message,
    }
    if error.details:
        payload["details"] = error.details
    return JSONResponse(status_code=error.status_code, content={"error": payload})


def _format_sse(event: str, data: dict[str, Any]) -> str:
    event_id = f"id: {data['seq']}\n" if event == "log" else ""
    return f"{event_id}event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _extract_updates(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    if isinstance(payload.get("updates"), dict):
        return payload["updates"]
    return {k: v for k, v in payload.items() if k in ("scalars", "custom_nodes", "model_groups")}


# ------------------------------------------------------------------
# 页面入口
# ------------------------------------------------------------------
@router.get("/comfy-deploy", response_class=HTMLResponse)
def comfy_deploy_page(request: Request):
    scripts = comfy_deploy_service.list_scripts()
    config = comfy_deploy_service.load_config()
    return templates.TemplateResponse(
        request,
        "comfy_deploy.html",
        {
            "scripts": scripts,
            "config": config,
        },
    )


# ------------------------------------------------------------------
# 环境探针、配置读写与候选脚本发现
# ------------------------------------------------------------------
@router.get("/api/comfy-deploy/env")
def get_comfy_deploy_env():
    return comfy_deploy_service.inspect_environment()


@router.get("/api/comfy-deploy/config")
def get_comfy_deploy_config():
    return comfy_deploy_service.load_config()


@router.put("/api/comfy-deploy/config")
@router.post("/api/comfy-deploy/config")
def update_comfy_deploy_config(payload: dict[str, Any] = Body(...)):
    try:
        return comfy_deploy_service.save_config(payload)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/candidates")
def discover_comfy_deploy_candidates():
    return {"candidates": comfy_deploy_service.discover_candidate_scripts()}


# ------------------------------------------------------------------
# 脚本台账 CRUD
# ------------------------------------------------------------------
@router.get("/api/comfy-deploy/scripts")
def list_comfy_deploy_scripts():
    return {"scripts": comfy_deploy_service.list_scripts()}


@router.post("/api/comfy-deploy/scripts/register")
def register_comfy_deploy_script(payload: dict[str, Any] = Body(...)):
    try:
        script = comfy_deploy_service.register_script(
            file_path=str(payload.get("file_path") or ""),
            name=str(payload.get("name") or ""),
            notes=str(payload.get("notes") or ""),
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=201, content={"script": script})


@router.post("/api/comfy-deploy/scripts/create")
def create_comfy_deploy_script(payload: dict[str, Any] = Body(...)):
    try:
        timeout_raw = payload.get("timeout_seconds", 3600)
        scaledown_raw = payload.get("scaledown_window_seconds", 300)
        script = comfy_deploy_service.create_script_from_template(
            name=str(payload.get("name") or ""),
            filename=str(payload.get("filename") or ""),
            app_name=str(payload.get("app_name") or "my-comfyui-app"),
            volume_name=str(payload.get("volume_name") or "my-comfyui-model-cache"),
            gpu_type=str(payload.get("gpu_type") or "L4"),
            timeout_seconds=int(timeout_raw) if timeout_raw is not None else 3600,
            scaledown_window_seconds=int(scaledown_raw) if scaledown_raw is not None else 300,
            notes=str(payload.get("notes") or ""),
        )
    except (ValueError, TypeError):
        return error_response(ComfyDeployServiceError("invalid_number", "超时与保活参数必须为整数", 400))
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=201, content={"script": script})


@router.get("/api/comfy-deploy/scripts/{script_id}")
def get_comfy_deploy_script(script_id: int):
    try:
        return {"script": comfy_deploy_service.get_script(script_id)}
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.patch("/api/comfy-deploy/scripts/{script_id}")
def patch_comfy_deploy_script(script_id: int, payload: dict[str, Any] = Body(...)):
    try:
        script = comfy_deploy_service.update_script_meta(
            script_id,
            name=payload.get("name") if "name" in payload else None,
            notes=payload.get("notes") if "notes" in payload else None,
            last_deploy_url=payload.get("last_deploy_url") if "last_deploy_url" in payload else None,
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return {"script": script}


@router.delete("/api/comfy-deploy/scripts/{script_id}")
def delete_comfy_deploy_script(script_id: int):
    try:
        comfy_deploy_service.delete_script(script_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return {"ok": True, "message": "已从台账移除该脚本（磁盘原文件未删除）"}


# ------------------------------------------------------------------
# 脚本解析、Diff 预览、可视保存、源码读写与备份回滚
# ------------------------------------------------------------------
@router.get("/api/comfy-deploy/scripts/{script_id}/parsed")
def get_comfy_deploy_script_parsed(script_id: int):
    try:
        return comfy_deploy_service.get_script_parsed(script_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.post("/api/comfy-deploy/scripts/{script_id}/preview-diff")
def preview_comfy_deploy_visual_diff(script_id: int, payload: dict[str, Any] = Body(...)):
    try:
        return comfy_deploy_service.preview_visual_update(script_id, _extract_updates(payload))
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.post("/api/comfy-deploy/scripts/{script_id}/save-visual")
def save_comfy_deploy_visual(script_id: int, payload: dict[str, Any] = Body(...)):
    try:
        return comfy_deploy_service.save_visual_update(
            script_id,
            _extract_updates(payload),
            expected_hash=str(payload.get("expected_hash") or ""),
            expected_mtime=payload.get("expected_mtime"),
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/scripts/{script_id}/source")
def get_comfy_deploy_script_source(script_id: int):
    try:
        return comfy_deploy_service.get_script_source(script_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.put("/api/comfy-deploy/scripts/{script_id}/source")
@router.post("/api/comfy-deploy/scripts/{script_id}/source")
def save_comfy_deploy_script_source(script_id: int, payload: dict[str, Any] = Body(...)):
    if "source" not in payload:
        return error_response(ComfyDeployServiceError("missing_source", "缺少 source 源码字段", 400))
    try:
        return comfy_deploy_service.save_raw_source(
            script_id,
            payload["source"],
            expected_hash=str(payload.get("expected_hash") or ""),
            expected_mtime=payload.get("expected_mtime"),
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/scripts/{script_id}/backups")
def list_comfy_deploy_backups(script_id: int):
    try:
        return {"backups": comfy_deploy_service.list_backups(script_id)}
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/scripts/{script_id}/backups/{backup_id}/diff")
def diff_comfy_deploy_backup(script_id: int, backup_id: str):
    try:
        return comfy_deploy_service.diff_backup(script_id, backup_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.post("/api/comfy-deploy/scripts/{script_id}/backups/{backup_id}/rollback")
def rollback_comfy_deploy_backup(
    script_id: int,
    backup_id: str,
    payload: dict[str, Any] | None = Body(default=None),
):
    body = payload if isinstance(payload, dict) else {}
    try:
        return comfy_deploy_service.rollback_backup(
            script_id,
            backup_id,
            expected_hash=str(body.get("expected_hash") or ""),
            expected_mtime=body.get("expected_mtime"),
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)


# ------------------------------------------------------------------
# 作业调度、查询、取消与 SSE 实时日志流
# ------------------------------------------------------------------
@router.post("/api/comfy-deploy/scripts/{script_id}/jobs")
def create_comfy_deploy_script_job(script_id: int, payload: dict[str, Any] = Body(...)):
    action = str(payload.get("action") or "").strip()
    try:
        job = comfy_deploy_service.create_script_job(
            script_id,
            action,
            force_download=bool(payload.get("force_download", False)),
            url=str(payload.get("url") or ""),
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content={"job": job})


@router.get("/api/comfy-deploy/jobs")
def list_comfy_deploy_jobs(
    script_id: int | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
):
    return {"jobs": comfy_deploy_service.list_jobs(script_id=script_id, limit=limit)}


@router.get("/api/comfy-deploy/jobs/{job_id}")
def get_comfy_deploy_job(job_id: int):
    job = comfy_deploy_service.get_job(job_id)
    if job is None:
        return error_response(ComfyDeployServiceError("job_not_found", f"作业不存在（ID={job_id}）", 404))
    return {"job": job}


@router.get("/api/comfy-deploy/jobs/{job_id}/logs")
def get_comfy_deploy_job_logs(job_id: int, tail: int = Query(default=0, ge=0, le=20000)):
    try:
        return comfy_deploy_service.get_job_log_text(job_id, tail=tail)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.post("/api/comfy-deploy/jobs/{job_id}/cancel")
def cancel_comfy_deploy_job(job_id: int):
    try:
        job = comfy_deploy_service.cancel_job(job_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return {"job": job, "message": "已发送作业取消信号"}


@router.get("/api/comfy-deploy/jobs/{job_id}/stream")
async def stream_comfy_deploy_job_logs(
    job_id: int,
    request: Request,
    after_seq: int = Query(default=0, ge=0),
):
    initial_job = comfy_deploy_service.get_job(job_id)
    if initial_job is None:
        return error_response(ComfyDeployServiceError("job_not_found", f"作业不存在（ID={job_id}）", 404))

    # EventSource 自动重连发送 Last-Event-ID；手动订阅仍可使用 after_seq。
    try:
        after_seq = max(after_seq, int(request.headers.get("last-event-id", "0")))
    except ValueError:
        pass

    async def event_generator():
        yield _format_sse("status", {"job": initial_job})
        channel = comfy_deploy_service.get_job_channel(job_id)

        if channel is None:
            # 历史作业（如服务重启后）直接从磁盘日志回放
            log_payload = comfy_deploy_service.get_job_log_text(job_id)
            for idx, line in enumerate(log_payload["lines"], start=1):
                if idx <= after_seq:
                    continue
                if await request.is_disconnected():
                    return
                yield _format_sse("log", {"seq": idx, "line": line})
            final_job = comfy_deploy_service.get_job(job_id) or initial_job
            yield _format_sse("done", {"job": final_job})
            return

        cursor = after_seq
        last_ping = time.monotonic()
        while True:
            if await request.is_disconnected():
                return
            entries, closed = await asyncio.to_thread(channel.read_after, cursor, 0.25)
            if entries and entries[0][0] > cursor + 1:
                # 慢订阅者落后于环缓冲时从磁盘补齐，不静默丢弃中间日志。
                log_payload = await asyncio.to_thread(comfy_deploy_service.get_job_log_text, job_id)
                for seq, line in enumerate(log_payload["lines"], start=1):
                    if cursor < seq < entries[0][0]:
                        if await request.is_disconnected():
                            return
                        yield _format_sse("log", {"seq": seq, "line": line})
            for seq, line in entries:
                cursor = seq
                yield _format_sse("log", {"seq": seq, "line": line})
            if closed:
                final_job = comfy_deploy_service.get_job(job_id) or initial_job
                yield _format_sse("done", {"job": final_job})
                return
            now = time.monotonic()
            if now - last_ping >= 10.0:
                last_ping = now
                yield _format_sse("ping", {"ts": int(time.time())})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/api/comfy-deploy/scripts/{script_id}/app-logs/stream")
async def stream_comfy_deploy_app_logs(script_id: int, request: Request):
    try:
        session = comfy_deploy_service.open_app_log_stream(script_id)
    except ComfyDeployServiceError as exc:
        return error_response(exc)

    async def event_generator():
        seq = 0
        last_ping = time.monotonic()
        try:
            yield _format_sse("ready", {"script_id": script_id, "app_name": session.app_name})
            while True:
                if await request.is_disconnected():
                    return
                state, line = await asyncio.to_thread(session.next_line, 0.2)
                if state == "line" and line is not None:
                    seq += 1
                    yield _format_sse("log", {"seq": seq, "line": line})
                elif state == "eof":
                    yield _format_sse("end", {"message": "应用日志流已结束"})
                    return
                else:
                    now = time.monotonic()
                    if now - last_ping >= 10.0:
                        last_ping = now
                        yield _format_sse("ping", {"ts": int(time.time())})
        finally:
            session.close()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ------------------------------------------------------------------
# 云端状态、Volume 文件与 Profile 管理
# ------------------------------------------------------------------
@router.get("/api/comfy-deploy/apps")
def list_comfy_deploy_apps():
    try:
        return {"apps": comfy_deploy_service.list_apps()}
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/billing")
def get_comfy_deploy_billing(cycle: str = Query(default="this month")):
    try:
        return comfy_deploy_service.get_billing(cycle)
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/containers")
def list_comfy_deploy_containers(app_id: str = Query(default="")):
    try:
        return {"containers": comfy_deploy_service.list_containers(app_id=app_id)}
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/volumes")
def list_comfy_deploy_volumes():
    try:
        return {"volumes": comfy_deploy_service.list_volumes()}
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.get("/api/comfy-deploy/volumes/{volume_name}/files")
def list_comfy_deploy_volume_files(volume_name: str, path: str = Query(default="/")):
    try:
        files = comfy_deploy_service.list_volume_files(volume_name, path)
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return {"volume_name": volume_name, "path": path, "files": files}


@router.post("/api/comfy-deploy/volumes/{volume_name}/put")
def put_comfy_deploy_volume_local_path(volume_name: str, payload: dict[str, Any] = Body(...)):
    try:
        script_id_raw = payload.get("script_id")
        script_id = int(script_id_raw) if script_id_raw is not None and str(script_id_raw).strip() != "" else None
        job = comfy_deploy_service.create_volume_put_job(
            volume_name=volume_name,
            local_path=str(payload.get("local_path") or ""),
            remote_path=str(payload.get("remote_path") or "/"),
            force=bool(payload.get("force", True)),
            script_id=script_id,
        )
    except (ValueError, TypeError):
        return error_response(ComfyDeployServiceError("invalid_script_id", "script_id 必须为整数", 400))
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content={"job": job})


@router.post("/api/comfy-deploy/volumes/{volume_name}/upload")
async def upload_comfy_deploy_volume_file(
    volume_name: str,
    file: UploadFile = File(...),
    remote_path: str = Form("/"),
    force: bool = Form(True),
    script_id: int | None = Form(None),
):
    try:
        job = await comfy_deploy_service.create_volume_upload_job(
            file,
            volume_name=volume_name,
            remote_path=remote_path,
            force=force,
            script_id=script_id,
        )
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content={"job": job})


@router.post("/api/comfy-deploy/volumes/{volume_name}/rm")
def remove_comfy_deploy_volume_file(volume_name: str, payload: dict[str, Any] = Body(...)):
    try:
        script_id_raw = payload.get("script_id")
        script_id = int(script_id_raw) if script_id_raw is not None and str(script_id_raw).strip() != "" else None
        job = comfy_deploy_service.create_volume_rm_job(
            volume_name=volume_name,
            remote_path=str(payload.get("remote_path") or ""),
            recursive=bool(payload.get("recursive", False)),
            script_id=script_id,
        )
    except (ValueError, TypeError):
        return error_response(ComfyDeployServiceError("invalid_script_id", "script_id 必须为整数", 400))
    except ComfyDeployServiceError as exc:
        return error_response(exc)
    return JSONResponse(status_code=202, content={"job": job})


@router.get("/api/comfy-deploy/profiles")
def list_comfy_deploy_profiles():
    try:
        return comfy_deploy_service.list_profiles()
    except ComfyDeployServiceError as exc:
        return error_response(exc)


@router.post("/api/comfy-deploy/profiles/activate")
def activate_comfy_deploy_profile(payload: dict[str, Any] = Body(...)):
    try:
        return comfy_deploy_service.activate_profile(str(payload.get("profile") or ""))
    except ComfyDeployServiceError as exc:
        return error_response(exc)
