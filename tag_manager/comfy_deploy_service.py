from __future__ import annotations

import hashlib
import json
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import AbstractContextManager
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Callable

from fastapi import UploadFile

from .comfy_deploy_parser import (
    ComfyDeployParseError,
    apply_visual_updates,
    generate_unified_diff,
    parse_script,
    render_default_template,
    validate_python_syntax,
)
from .db import BASE_DIR, connect
from .llm import BROWSER_USER_AGENT
from .manga_service import CONFIG_PATH as MANGA_CONFIG_PATH
from .manga_service import load_config as load_manga_config

COMFY_DEPLOY_DIR = BASE_DIR / "comfy_deploy"
COMFY_DEPLOY_CONFIG_PATH = BASE_DIR / "comfy_deploy_config.json"
UPLOAD_CHUNK_SIZE = 1024 * 1024

DEFAULT_CONFIG: dict[str, Any] = {
    "modal_bin": "",
    "proxy": "",
    "warmup_timeout_sec": 60,
    "warmup_retries": 6,
    "max_backups_per_script": 30,
    "monthly_credit_limit_usd": 30.0,
}

ACTION_LABELS: dict[str, str] = {
    "deploy": "部署应用",
    "deploy_force": "强制重建部署",
    "run_download": "预下载模型",
    "stop": "停止应用",
    "warmup": "预热唤醒",
    "volume_put": "上传到 Volume",
    "volume_rm": "删除 Volume 文件",
}

STATUS_LABELS: dict[str, str] = {
    "queued": "排队中",
    "running": "执行中",
    "succeeded": "已完成",
    "failed": "执行失败",
    "cancelled": "已取消",
    "interrupted": "已中断",
}

# stop 允许随时抢占取消在途作业以紧急止损，不纳入脚本互斥动作集合
EXCLUSIVE_SCRIPT_ACTIONS = frozenset({"deploy", "deploy_force", "run_download"})
PENDING_STATUSES = ("queued", "running")
TERMINAL_STATUSES = frozenset({"succeeded", "failed", "cancelled", "interrupted"})

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07")
MODAL_URL_RE = re.compile(r"https://[A-Za-z0-9._-]+\.modal\.run(?:/[^\s'\"<>)\]]*)?")
SAFE_IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
BOX_BORDER_RE = re.compile(r"^[\s┏━┳┓┗┻┛┡╇┩─┼┌┐└┘├┤┬┴═╔╗╚╝╠╣╦╩+\-|┃║]+$")

ConnectFactory = Callable[[], AbstractContextManager[sqlite3.Connection]]


class ComfyDeployServiceError(RuntimeError):
    """ComfyApp 部署服务统一业务异常。"""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 400,
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}


def strip_ansi(text: str) -> str:
    """清除终端输出的 ANSI 颜色与控制转义序列。"""
    return ANSI_ESCAPE_RE.sub("", str(text or ""))


def extract_modal_urls(text: str) -> list[str]:
    """从日志文本中提取全部 *.modal.run 访问地址。"""
    cleaned = strip_ansi(text)
    urls: list[str] = []
    for match in MODAL_URL_RE.finditer(cleaned):
        candidate = match.group(0).rstrip(".,;:")
        if candidate and candidate not in urls:
            urls.append(candidate)
    return urls


def select_preferred_modal_url(urls: list[str]) -> str:
    """按优先级从多个 *.modal.run 候选中优选 ComfyUI Web UI 访问地址。"""
    deduped: list[str] = []
    for raw in urls or []:
        candidate = str(raw or "").strip()
        if candidate and candidate not in deduped:
            deduped.append(candidate)
    if not deduped:
        return ""

    parsed_candidates: list[tuple[str, str]] = [
        (candidate, (urllib.parse.urlsplit(candidate).hostname or "").lower())
        for candidate in deduped
    ]

    # 优先级 1：显式 Web UI 端点（含 -ui. / -comfyui-ui. / -web.，且不含 -generate. / -api.）
    for candidate, host in parsed_candidates:
        if (
            host.endswith(".modal.run")
            and any(tag in host for tag in ("-ui.", "-comfyui-ui.", "-web."))
            and not any(tag in host for tag in ("-generate.", "-api."))
        ):
            return candidate

    # 优先级 2：排除非 UI POST/API 端点后的第一个 *.modal.run
    for candidate, host in parsed_candidates:
        if host.endswith(".modal.run") and not any(
            tag in host for tag in ("-generate.", "-api.", "-predict.", "-webhook.")
        ):
            return candidate

    # 优先级 3：全部候选均为非 UI 端点时回退返回第一个
    return parsed_candidates[0][0]


def _norm_path_key(path: Path | str) -> str:
    """在 Windows 下统一规范路径大小写用于台账去重比较。"""
    try:
        resolved = str(Path(path).resolve())
    except OSError:
        resolved = str(Path(path))
    return os.path.normcase(resolved)


def _safe_script_filename(filename: str) -> str:
    raw = str(filename or "").strip()
    if not raw:
        raise ComfyDeployServiceError("invalid_filename", "脚本文件名不能为空")
    if "/" in raw or "\\" in raw or raw.startswith(".") or re.match(r"^[A-Za-z]:", raw):
        raise ComfyDeployServiceError("invalid_filename", "脚本文件名不能包含路径分隔符或驱动器前缀")
    stem = Path(raw).stem if Path(raw).suffix.lower() == ".py" else raw
    stem = re.sub(r'[\\/:*?"<>|\s]+', "_", stem).strip("._")
    if not stem:
        raise ComfyDeployServiceError("invalid_filename", "脚本文件名不合法")
    return f"{stem}.py"


def _safe_upload_filename(filename: str) -> str:
    normalized = str(filename or "").replace("\\", "/")
    name = normalized.rsplit("/", 1)[-1].strip()
    name = re.sub(r'[\\/:*?"<>|]+', "_", name).strip()
    if not name or name in (".", ".."):
        return "upload.bin"
    return name


def _validate_identifier(value: str, field_label: str, code: str) -> str:
    cleaned = str(value or "").strip()
    if not cleaned or not SAFE_IDENTIFIER_RE.match(cleaned):
        raise ComfyDeployServiceError(
            code,
            f"{field_label}格式不合法，仅允许字母、数字、点、下划线和连字符，且不能以连字符开头",
        )
    return cleaned


def _validate_remote_path(remote_path: str, *, allow_root: bool) -> str:
    cleaned = str(remote_path or "").strip().replace("\\", "/")
    if not cleaned:
        if allow_root:
            return "/"
        raise ComfyDeployServiceError("invalid_remote_path", "远端路径不能为空")
    if cleaned.startswith("-"):
        raise ComfyDeployServiceError("invalid_remote_path", "远端路径不能以连字符开头")
    if "\n" in cleaned or "\r" in cleaned:
        raise ComfyDeployServiceError("invalid_remote_path", "远端路径包含非法换行符")
    parts = [p for p in cleaned.split("/") if p]
    if any(p == ".." for p in parts):
        raise ComfyDeployServiceError("invalid_remote_path", "远端路径不允许包含 .. 越级分段")
    if not allow_root and (not parts or parts == ["."]):
        raise ComfyDeployServiceError("invalid_remote_path", "禁止对 Volume 根目录执行删除操作")
    return cleaned


def _build_default_http_opener(proxy: str) -> urllib.request.OpenerDirector:
    if proxy:
        return urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": proxy, "https": proxy})
        )
    return urllib.request.build_opener()


def _parse_cli_table(raw_text: str) -> list[dict[str, str]]:
    """当低版本 Modal CLI 不支持 --json 时，回退解析 Unicode 框线表或空格分列表。"""
    cleaned = strip_ansi(raw_text)
    lines = [line.rstrip() for line in cleaned.splitlines() if line.strip()]
    if not lines:
        return []

    # 优先解析带竖线（┃ / │ / ║ / |）的 Rich 表格
    pipe_rows: list[list[str]] = []
    for line in lines:
        if BOX_BORDER_RE.match(line):
            continue
        sep = ""
        for candidate in ("┃", "│", "║", "|"):
            if candidate in line:
                sep = candidate
                break
        if not sep:
            continue
        stripped = line.strip()
        if stripped.startswith(sep):
            stripped = stripped[1:]
        if stripped.endswith(sep):
            stripped = stripped[:-1]
        cells = [cell.strip() for cell in stripped.split(sep)]
        if any(cells):
            pipe_rows.append(cells)

    if len(pipe_rows) >= 2:
        headers = pipe_rows[0]
        result: list[dict[str, str]] = []
        for row in pipe_rows[1:]:
            item: dict[str, str] = {}
            for idx, key in enumerate(headers):
                if not key:
                    continue
                item[key] = row[idx] if idx < len(row) else ""
            if any(item.values()):
                result.append(item)
        return result

    # 兜底：按连续两个及以上空格分列
    ws_rows = [re.split(r"\s{2,}", line.strip()) for line in lines if not BOX_BORDER_RE.match(line)]
    ws_rows = [r for r in ws_rows if len(r) >= 2]
    if len(ws_rows) >= 2:
        headers = ws_rows[0]
        result = []
        for row in ws_rows[1:]:
            item = {headers[i]: (row[i] if i < len(row) else "") for i in range(len(headers)) if headers[i]}
            if any(item.values()):
                result.append(item)
        return result
    return []


def _ci_get(row: dict[str, Any], *candidates: str, default: Any = "") -> Any:
    """大小写与空格/下划线不敏感地读取 Modal CLI JSON/表格行字段。"""
    normalized_map = {
        re.sub(r"[\s_-]+", "", str(k).lower()): v
        for k, v in row.items()
    }
    for cand in candidates:
        key = re.sub(r"[\s_-]+", "", cand.lower())
        if key in normalized_map and normalized_map[key] is not None:
            return normalized_map[key]
    return default


def _normalize_app_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "app_id": str(_ci_get(row, "App ID", "app_id", "id")),
        "name": str(_ci_get(row, "Description", "Name", "app_name", "name")),
        "state": str(_ci_get(row, "State", "status", "state")),
        "tasks": _ci_get(row, "Tasks", "tasks", default=0),
        "created_at": str(_ci_get(row, "Created at", "created_at", "Created")),
        "stopped_at": str(_ci_get(row, "Stopped at", "stopped_at")),
        "raw": row,
    }


def _normalize_container_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "container_id": str(_ci_get(row, "Container ID", "container_id", "id")),
        "app_id": str(_ci_get(row, "App ID", "app_id")),
        "app_name": str(_ci_get(row, "App Name", "Description", "app_name", "name")),
        "state": str(_ci_get(row, "State", "status", "state")),
        "start_time": str(_ci_get(row, "Start Time", "Created at", "start_time")),
        "raw": row,
    }


def _normalize_volume_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": str(_ci_get(row, "Name", "Volume Name", "name")),
        "created_at": str(_ci_get(row, "Created at", "Created", "created_at")),
        "raw": row,
    }


def _normalize_volume_file_row(row: dict[str, Any], remote_path: str = "/") -> dict[str, Any]:
    filename = str(_ci_get(row, "Filename", "Path", "Name", "filename", "path"))
    base = remote_path.strip("/")
    relative = filename.strip("/")
    if filename.startswith("/") or (base and (relative == base or relative.startswith(base + "/"))):
        full_path = "/" + relative
    else:
        full_path = "/" + "/".join(part for part in (base, relative) if part)
    raw_type = str(_ci_get(row, "Type", "type")).lower()
    entry_type = "dir" if raw_type in ("dir", "directory", "folder") else "file"
    return {
        "filename": relative.rsplit("/", 1)[-1],
        "path": full_path,
        "type": entry_type,
        "size": str(_ci_get(row, "Size", "size")),
        "modified_at": str(_ci_get(row, "Created/Modified", "Modified", "Changed at", "modified_at")),
        "raw": row,
    }


def _normalize_profile_rows(rows: list[dict[str, Any]], current_profile: str) -> list[dict[str, Any]]:
    profiles: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        name = str(_ci_get(row, "Profile", "Name", "profile", "name")).strip()
        if not name or name in seen:
            continue
        seen.add(name)
        active_raw = _ci_get(row, "Active", "active", default="")
        if isinstance(active_raw, bool):
            active = active_raw
        else:
            active_str = str(active_raw).strip().lower()
            active = active_str in ("true", "yes", "1", "✓", "✔", "*", "active") or (
                bool(current_profile) and name == current_profile
            )
        profiles.append(
            {
                "name": name,
                "active": active,
                "workspace": str(_ci_get(row, "Workspace", "workspace")),
                "raw": row,
            }
        )
    if current_profile and current_profile not in seen:
        profiles.insert(0, {"name": current_profile, "active": True, "workspace": "", "raw": {}})
    return profiles


def _terminate_process(proc: Any, grace_sec: float = 2.0) -> None:
    """安全终止托管子进程：先 terminate，超时再 kill，静默兜底异常。"""
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return
    # Windows 的 CLI 启动器可能派生 Python 子进程，必须回收整棵进程树。
    if os.name == "nt" and isinstance(getattr(proc, "pid", None), int):
        try:
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                capture_output=True, timeout=grace_sec + 2,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        proc.terminate()
    except Exception:
        pass
    try:
        proc.wait(timeout=grace_sec)
        return
    except Exception:
        pass
    try:
        proc.kill()
    except Exception:
        pass
    try:
        proc.wait(timeout=1.0)
    except Exception:
        pass


class _JobLogChannel:
    """单个作业的内存日志广播通道，支持多 SSE 订阅端按序号增量读取。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._entries: deque[tuple[int, str]] = deque(maxlen=2000)
        self._seq = 0
        self._closed = False

    def append(self, line: str) -> int:
        with self._cond:
            self._seq += 1
            self._entries.append((self._seq, line))
            self._cond.notify_all()
            return self._seq

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

    @property
    def is_closed(self) -> bool:
        with self._lock:
            return self._closed

    def read_after(self, after_seq: int, wait_timeout: float = 0.25) -> tuple[list[tuple[int, str]], bool]:
        with self._cond:
            if after_seq < self._seq:
                return [entry for entry in self._entries if entry[0] > after_seq], self._closed
            if self._closed:
                return [], True
            self._cond.wait(timeout=wait_timeout)
            if after_seq < self._seq:
                return [entry for entry in self._entries if entry[0] > after_seq], self._closed
            return [], self._closed


class LiveAppLogSession:
    """独立只读的 `modal app logs -f` 托管流会话，负责后台读取与断连进程回收。"""

    def __init__(self, proc: Any, app_name: str, on_close: Callable[[Any], None]) -> None:
        self.proc = proc
        self.app_name = app_name
        self._on_close = on_close
        self._queue: queue.Queue[str | None] = queue.Queue(maxsize=2048)
        self._closed = threading.Event()
        self._reader_done = threading.Event()
        self._reader_thread = threading.Thread(
            target=self._read_loop,
            name=f"应用日志-{app_name}",
            daemon=True,
        )
        self._reader_thread.start()

    def _read_loop(self) -> None:
        stdout = getattr(self.proc, "stdout", None)
        try:
            if stdout is not None:
                for raw_line in iter(stdout.readline, ""):
                    if self._closed.is_set():
                        break
                    text = strip_ansi(raw_line).rstrip("\r\n")
                    try:
                        self._queue.put_nowait(text)
                    except queue.Full:
                        # 队列满时丢弃最旧一行防止阻塞子进程 stdout 管道
                        try:
                            self._queue.get_nowait()
                        except queue.Empty:
                            pass
                        try:
                            self._queue.put_nowait(text)
                        except queue.Full:
                            pass
        except Exception as exc:
            if not self._closed.is_set():
                try:
                    self._queue.put_nowait(f"[日志流异常] {exc}")
                except queue.Full:
                    pass
        finally:
            self._reader_done.set()
            try:
                self._queue.put(None, timeout=0.5)
            except queue.Full:
                pass

    def next_line(self, timeout: float = 0.25) -> tuple[str, str | None]:
        """
        非阻塞轮询下一条日志。

        返回状态元组：
        - ("line", text): 读取到一条新日志
        - ("eof", None): 子进程已结束或会话关闭
        - ("timeout", None): 本次等待暂无新日志（供外层检测客户端断连或发心跳）
        """
        if self._closed.is_set():
            return "eof", None
        try:
            item = self._queue.get(timeout=timeout)
        except queue.Empty:
            return ("eof", None) if self._reader_done.is_set() else ("timeout", None)
        if item is None:
            return "eof", None
        return "line", item

    def close(self) -> None:
        if self._closed.is_set():
            return
        self._closed.set()
        _terminate_process(self.proc)
        stdout = getattr(self.proc, "stdout", None)
        if stdout is not None:
            try:
                stdout.close()
            except Exception:
                pass
        self._on_close(self.proc)
        if self._reader_thread is not threading.current_thread():
            self._reader_thread.join(timeout=2.0)


class ComfyDeployService:
    """ComfyApp 自动部署脚本管理与 Modal CLI 作业编排核心服务。"""

    def __init__(
        self,
        *,
        storage_root: Path = COMFY_DEPLOY_DIR,
        config_path: Path = COMFY_DEPLOY_CONFIG_PATH,
        manga_config_path: Path = MANGA_CONFIG_PATH,
        discovery_parent_dir: Path | None = None,
        connect_factory: ConnectFactory = connect,
        which_fn: Callable[[str], str | None] = shutil.which,
        subprocess_run: Callable[..., Any] = subprocess.run,
        subprocess_popen: Callable[..., Any] = subprocess.Popen,
        http_opener_factory: Callable[[str], Any] | None = None,
        sleep_fn: Callable[[float], None] | None = None,
        system_proxies_fn: Callable[[], dict[str, str]] | None = None,
        container_probe_fn: Callable[[], list[dict[str, Any]]] | None = None,
    ) -> None:
        self.storage_root = Path(storage_root)
        self.scripts_dir = self.storage_root / "scripts"
        self.backups_dir = self.storage_root / "backups"
        self.logs_dir = self.storage_root / "logs"
        self.uploads_dir = self.storage_root / "uploads"
        self.config_path = Path(config_path)
        self.manga_config_path = Path(manga_config_path)
        self.discovery_parent_dir = (
            Path(discovery_parent_dir) if discovery_parent_dir is not None else BASE_DIR.parent
        )
        self.connect_factory = connect_factory
        self._which = which_fn
        self._subprocess_run = subprocess_run
        self._subprocess_popen = subprocess_popen
        self._http_opener_factory = http_opener_factory or _build_default_http_opener
        self._sleep_fn = sleep_fn
        self._system_proxies_fn = system_proxies_fn or urllib.request.getproxies
        self._container_probe_fn = container_probe_fn or self.list_containers

        self._executor: ThreadPoolExecutor | None = None
        self._executor_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._script_locks: dict[int, threading.Lock] = {}
        self._active_script_jobs: dict[int, int] = {}
        self._job_channels: dict[int, _JobLogChannel] = {}
        self._running_procs: dict[int, Any] = {}
        self._cancel_events: dict[int, threading.Event] = {}
        self._live_log_procs: set[Any] = set()
        self._live_log_sessions: set[LiveAppLogSession] = set()
        self._shutting_down = False

    def ensure_storage(self) -> None:
        self.scripts_dir.mkdir(parents=True, exist_ok=True)
        self.backups_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)

    def _ensure_executor(self) -> ThreadPoolExecutor:
        with self._executor_lock:
            if self._executor is None:
                self._executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="Comfy部署")
            return self._executor

    def _get_script_lock(self, script_id: int) -> threading.Lock:
        with self._state_lock:
            lock = self._script_locks.get(script_id)
            if lock is None:
                lock = threading.Lock()
                self._script_locks[script_id] = lock
            return lock

    # ------------------------------------------------------------------
    # 生命周期管理
    # ------------------------------------------------------------------
    def startup(self) -> int:
        """应用启动时初始化受管目录，并将异常残留的 queued/running 作业标记为 interrupted。"""
        self.ensure_storage()
        with self._state_lock:
            self._shutting_down = False
        with self.connect_factory() as conn:
            cursor = conn.execute(
                """
                UPDATE comfy_deploy_jobs
                SET status='interrupted',
                    error_code='interrupted',
                    error_message='应用重启导致部署作业中断，请确认云端状态后重新发起',
                    completed_at=CURRENT_TIMESTAMP,
                    updated_at=CURRENT_TIMESTAMP
                WHERE status IN (?, ?)
                """,
                PENDING_STATUSES,
            )
            return int(cursor.rowcount or 0)

    def shutdown(self) -> None:
        """应用关闭时终止所有托管中的作业子进程与实时应用日志子进程。"""
        with self._state_lock:
            self._shutting_down = True
            cancel_events = list(self._cancel_events.values())
            job_procs = list(self._running_procs.values())
            live_procs = list(self._live_log_procs)
            self._live_log_procs.clear()
            live_sessions = list(self._live_log_sessions)
        for event in cancel_events:
            event.set()
        for proc in job_procs:
            _terminate_process(proc, grace_sec=1.0)
        for proc in live_procs:
            _terminate_process(proc, grace_sec=1.0)
        for session in live_sessions:
            session.close()

        with self._executor_lock:
            executor = self._executor
            self._executor = None
        if executor is not None:
            # 已排队作业仍需走取消终结流程，以释放脚本互斥锁及上传中转文件。
            executor.shutdown(wait=True, cancel_futures=False)

    # ------------------------------------------------------------------
    # 配置文件读写（默认代理继承 manga_service.load_config）
    # ------------------------------------------------------------------
    def load_config(self) -> dict[str, Any]:
        config = dict(DEFAULT_CONFIG)
        has_explicit_proxy = False
        if self.config_path.is_file():
            try:
                raw = json.loads(self.config_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    has_explicit_proxy = "proxy" in raw
                    for key in DEFAULT_CONFIG:
                        if key in raw and raw[key] is not None:
                            config[key] = raw[key]
            except (OSError, ValueError):
                pass

        if not has_explicit_proxy:
            try:
                manga_cfg = load_manga_config(self.manga_config_path)
                inherited_proxy = str(manga_cfg.get("proxy") or "").strip()
                if inherited_proxy:
                    config["proxy"] = inherited_proxy
            except Exception:
                pass

        config["modal_bin"] = str(config.get("modal_bin") or "").strip()
        config["proxy"] = str(config.get("proxy") or "").strip()
        config["warmup_timeout_sec"] = self._clamp_int(config.get("warmup_timeout_sec"), 60, 5, 300)
        config["warmup_retries"] = self._clamp_int(config.get("warmup_retries"), 6, 1, 30)
        config["max_backups_per_script"] = self._clamp_int(config.get("max_backups_per_script"), 30, 1, 200)
        try:
            config["monthly_credit_limit_usd"] = self._parse_credit_limit(config["monthly_credit_limit_usd"])
        except ComfyDeployServiceError:
            config["monthly_credit_limit_usd"] = 30.0
        return config

    def save_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ComfyDeployServiceError("invalid_config", "配置内容必须为 JSON 对象")
        current = self.load_config()
        if "modal_bin" in payload:
            modal_bin = str(payload["modal_bin"] or "").strip()
            if "\n" in modal_bin or "\r" in modal_bin:
                raise ComfyDeployServiceError("invalid_config", "modal_bin 不能包含换行符")
            current["modal_bin"] = modal_bin
        if "proxy" in payload:
            proxy = str(payload["proxy"] or "").strip()
            if "\n" in proxy or "\r" in proxy:
                raise ComfyDeployServiceError("invalid_config", "代理地址不能包含换行符")
            current["proxy"] = proxy
        if "warmup_timeout_sec" in payload:
            current["warmup_timeout_sec"] = self._parse_int_range(
                payload["warmup_timeout_sec"], "预热单次超时（秒）", 5, 300
            )
        if "warmup_retries" in payload:
            current["warmup_retries"] = self._parse_int_range(
                payload["warmup_retries"], "预热重试次数", 1, 30
            )
        if "max_backups_per_script" in payload:
            current["max_backups_per_script"] = self._parse_int_range(
                payload["max_backups_per_script"], "单脚本最大备份数", 1, 200
            )

        if "monthly_credit_limit_usd" in payload:
            current["monthly_credit_limit_usd"] = self._parse_credit_limit(payload["monthly_credit_limit_usd"])

        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(current, ensure_ascii=False, indent=2) + "\n"
        self._atomic_write_text(self.config_path, serialized)
        return current

    @staticmethod
    def _parse_credit_limit(value: Any) -> float:
        try:
            if isinstance(value, bool):
                raise ValueError
            amount = Decimal(str(value))
            if not amount.is_finite() or not 0 <= amount <= 100000:
                raise ValueError
        except (InvalidOperation, ValueError, TypeError) as exc:
            raise ComfyDeployServiceError("invalid_config", "月度额度上限必须为 0 到 100000 之间的数值", 400) from exc
        return float(amount)

    @staticmethod
    def _clamp_int(value: Any, default: int, min_val: int, max_val: int) -> int:
        try:
            parsed = int(value)
        except (TypeError, ValueError):
            return default
        return max(min_val, min(max_val, parsed))

    @staticmethod
    def _parse_int_range(value: Any, label: str, min_val: int, max_val: int) -> int:
        if isinstance(value, bool):
            raise ComfyDeployServiceError("invalid_config", f"{label}必须为整数")
        try:
            parsed = int(value)
        except (TypeError, ValueError) as exc:
            raise ComfyDeployServiceError("invalid_config", f"{label}必须为整数") from exc
        if parsed < min_val or parsed > max_val:
            raise ComfyDeployServiceError("invalid_config", f"{label}必须在 {min_val} 到 {max_val} 之间")
        return parsed

    # ------------------------------------------------------------------
    # Modal CLI 三级探测、环境变量与环境自检
    # ------------------------------------------------------------------
    def resolve_modal_command(self, config: dict[str, Any] | None = None) -> tuple[list[str], str, str]:
        """按「配置 modal_bin → shutil.which('modal') → [sys.executable, '-m', 'modal']」解析 CLI 命令。"""
        cfg = config if config is not None else self.load_config()
        configured = str(cfg.get("modal_bin") or "").strip()
        if configured:
            candidate = Path(configured)
            if candidate.is_file():
                resolved = str(candidate.resolve())
                return [resolved], resolved, "config"
            found = self._which(configured)
            if found:
                return [found], found, "config"
            raise ComfyDeployServiceError(
                "modal_bin_not_found",
                f"配置的 Modal CLI 路径不存在或不可执行：{configured}",
                503,
            )

        found_in_path = self._which("modal")
        if found_in_path:
            return [found_in_path], found_in_path, "path"

        return [sys.executable, "-m", "modal"], f"{sys.executable} -m modal", "python_module"

    def build_subprocess_env(
        self,
        config: dict[str, Any] | None = None,
        extra_env: dict[str, str] | None = None,
    ) -> dict[str, str]:
        """构造统一子进程环境变量：强制 UTF-8、去颜色、宽列输出并注入代理。"""
        cfg = config if config is not None else self.load_config()
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["NO_COLOR"] = "1"
        env["RICH_NO_COLOR"] = "1"
        env["COLUMNS"] = "200"
        proxy = str(cfg.get("proxy") or "").strip()
        if proxy:
            env["HTTP_PROXY"] = proxy
            env["HTTPS_PROXY"] = proxy
            env["http_proxy"] = proxy
            env["https_proxy"] = proxy
        if extra_env:
            env.update(extra_env)
        return env

    def inspect_environment(self) -> dict[str, Any]:
        """探测本机 Modal CLI 可用性、版本、当前 Profile 与可用 Profile 列表。"""
        config = self.load_config()
        env = self.build_subprocess_env(config)
        try:
            cmd_prefix, resolved_display, source = self.resolve_modal_command(config)
        except ComfyDeployServiceError as exc:
            return {
                "available": False,
                "modal_command": [],
                "modal_bin_resolved": "",
                "modal_source": "missing",
                "modal_version": "",
                "current_profile": "",
                "profiles": [],
                "config": config,
                "message": exc.message,
            }

        try:
            ver_res = self._subprocess_run(
                [*cmd_prefix, "--version"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                timeout=12,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            return {
                "available": False,
                "modal_command": cmd_prefix,
                "modal_bin_resolved": resolved_display,
                "modal_source": source,
                "modal_version": "",
                "current_profile": "",
                "profiles": [],
                "config": config,
                "message": f"无法执行 Modal CLI（{resolved_display}）：{exc}",
            }

        if ver_res.returncode != 0:
            err_text = strip_ansi((ver_res.stderr or ver_res.stdout or "").strip())
            return {
                "available": False,
                "modal_command": cmd_prefix,
                "modal_bin_resolved": resolved_display,
                "modal_source": source,
                "modal_version": "",
                "current_profile": "",
                "profiles": [],
                "config": config,
                "message": f"Modal CLI 探测失败：{err_text or f'退出码 {ver_res.returncode}'}",
            }

        raw_ver = strip_ansi((ver_res.stdout or ver_res.stderr or "").strip())
        ver_match = re.search(r"(\d+\.\d+(?:\.\d+)?[^\s]*)", raw_ver)
        modal_version = ver_match.group(1) if ver_match else raw_ver

        # 读取当前 profile
        current_profile = ""
        try:
            cur_res = self._subprocess_run(
                [*cmd_prefix, "profile", "current"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                timeout=12,
            )
            if cur_res.returncode == 0:
                lines = [l.strip() for l in strip_ansi(cur_res.stdout or "").splitlines() if l.strip()]
                if lines:
                    current_profile = lines[-1]
        except (OSError, subprocess.SubprocessError):
            pass

        # 读取 profile 列表（优先 --json，不兼容则回退表格解析）
        profiles: list[dict[str, Any]] = []
        try:
            rows = self._run_modal_table_command(
                cmd_prefix,
                env,
                json_args=["profile", "list", "--json"],
                plain_args=["profile", "list"],
                timeout=15,
            )
            profiles = _normalize_profile_rows(rows, current_profile)
        except ComfyDeployServiceError:
            if current_profile:
                profiles = [{"name": current_profile, "active": True, "workspace": "", "raw": {}}]

        if not current_profile:
            for item in profiles:
                if item.get("active"):
                    current_profile = str(item["name"])
                    break

        msg = f"Modal CLI {modal_version} 就绪"
        if current_profile:
            msg += f"（当前 Profile：{current_profile}）"

        return {
            "available": True,
            "modal_command": cmd_prefix,
            "modal_bin_resolved": resolved_display,
            "modal_source": source,
            "modal_version": modal_version,
            "current_profile": current_profile,
            "profiles": profiles,
            "config": config,
            "message": msg,
        }

    def _run_modal_table_command(
        self,
        cmd_prefix: list[str],
        env: dict[str, str],
        *,
        json_args: list[str],
        plain_args: list[str],
        timeout: int = 25,
    ) -> list[dict[str, Any]]:
        """执行 Modal 列表查询命令：优先 `--json`，遇到不支持或非 JSON 输出时自动回退表格解析。"""
        try:
            res = self._subprocess_run(
                [*cmd_prefix, *json_args],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise ComfyDeployServiceError("modal_timeout", "调用 Modal CLI 超时，请检查网络或代理设置", 504) from exc
        except OSError as exc:
            raise ComfyDeployServiceError("modal_exec_failed", f"启动 Modal CLI 失败：{exc}", 503) from exc

        if res.returncode == 0:
            raw_out = strip_ansi(res.stdout or "").strip()
            if not raw_out:
                return []
            try:
                parsed = json.loads(raw_out)
                if isinstance(parsed, list):
                    return [item for item in parsed if isinstance(item, dict)]
                if isinstance(parsed, dict):
                    for key in ("items", "data", "results"):
                        if isinstance(parsed.get(key), list):
                            return [item for item in parsed[key] if isinstance(item, dict)]
                    return [parsed]
            except ValueError:
                table_rows = _parse_cli_table(raw_out)
                if table_rows:
                    return table_rows
                # 非空且无法解析的输出需要重新请求文本格式，不能误报空列表。

        combined_err = strip_ansi((res.stderr or "") + "\n" + (res.stdout or "")).strip()
        unsupported_json = any(
            marker in combined_err.lower()
            for marker in ("no such option", "unrecognized", "unknown option", "unexpected extra argument")
        )
        if res.returncode != 0 and not unsupported_json:
            raise ComfyDeployServiceError(
                "modal_cli_failed",
                f"Modal CLI 执行失败：{combined_err or f'退出码 {res.returncode}'}",
                502,
            )

        # 回退纯文本表格输出
        try:
            fallback_res = self._subprocess_run(
                [*cmd_prefix, *plain_args],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                timeout=timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise ComfyDeployServiceError("modal_timeout", "调用 Modal CLI 超时，请检查网络或代理设置", 504) from exc
        except OSError as exc:
            raise ComfyDeployServiceError("modal_exec_failed", f"启动 Modal CLI 失败：{exc}", 503) from exc

        if fallback_res.returncode != 0:
            err_msg = strip_ansi((fallback_res.stderr or fallback_res.stdout or "").strip())
            raise ComfyDeployServiceError(
                "modal_cli_failed",
                f"Modal CLI 执行失败：{err_msg or f'退出码 {fallback_res.returncode}'}",
                502,
            )
        return _parse_cli_table(fallback_res.stdout or "")

    # ------------------------------------------------------------------
    # 脚本台账 CRUD 与上级目录候选发现
    # ------------------------------------------------------------------
    def _read_script_file(self, path: Path) -> tuple[str, str, float, int]:
        """以原始字节读取脚本，保留 CRLF/LF 行尾并返回 (源码文本, sha256, mtime, size)。"""
        if not path.is_file():
            raise ComfyDeployServiceError("file_missing", f"脚本文件不存在：{path}", 404)
        try:
            raw_bytes = path.read_bytes()
            stat = path.stat()
        except OSError as exc:
            raise ComfyDeployServiceError("file_read_failed", f"读取脚本文件失败：{exc}", 500) from exc

        file_hash = hashlib.sha256(raw_bytes).hexdigest()
        try:
            if raw_bytes.startswith(b"\xef\xbb\xbf"):
                text = raw_bytes[3:].decode("utf-8")
            else:
                text = raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ComfyDeployServiceError("invalid_encoding", f"脚本文件不是有效的 UTF-8 编码：{exc}", 400) from exc
        return text, file_hash, float(stat.st_mtime), int(stat.st_size)

    def _atomic_write_text(self, path: Path, text: str, *, expected_hash: str = "") -> tuple[str, float, int]:
        """同目录临时文件 + os.replace 原子写回（UTF-8 无 BOM，精确保留原始换行符）。"""
        data = text.encode("utf-8")
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
        try:
            with tmp_path.open("wb") as handle:
                handle.write(data)
                handle.flush()
                try:
                    os.fsync(handle.fileno())
                except OSError:
                    pass
            if expected_hash:
                _source, current_hash, current_mtime, _size = self._read_script_file(path)
                self._check_optimistic_lock(current_hash, current_mtime, expected_hash)
            os.replace(tmp_path, path)
            stat = path.stat()
        except OSError as exc:
            tmp_path.unlink(missing_ok=True)
            raise ComfyDeployServiceError("file_write_failed", f"原子写入文件失败：{exc}", 500) from exc
        finally:
            tmp_path.unlink(missing_ok=True)
        return hashlib.sha256(data).hexdigest(), float(stat.st_mtime), int(stat.st_size)

    def _get_script_row(self, script_id: int) -> sqlite3.Row:
        with self.connect_factory() as conn:
            row = conn.execute("SELECT * FROM comfy_deploy_scripts WHERE id=?", (script_id,)).fetchone()
        if row is None:
            raise ComfyDeployServiceError("script_not_found", f"脚本记录不存在（ID={script_id}）", 404)
        return row

    def _public_script(self, row: sqlite3.Row, *, active_job_id: int | None = None) -> dict[str, Any]:
        file_path = Path(str(row["file_path"]))
        file_exists = file_path.is_file()
        file_mtime = 0.0
        file_size = 0
        if file_exists:
            try:
                st = file_path.stat()
                file_mtime = float(st.st_mtime)
                file_size = int(st.st_size)
            except OSError:
                file_exists = False
        try:
            managed_root = self.scripts_dir.resolve()
            is_managed = managed_root in file_path.resolve().parents
        except OSError:
            is_managed = False
        script_id = int(row["id"])
        if active_job_id is None:
            with self._state_lock:
                active_job_id = self._active_script_jobs.get(script_id)
        return {
            "id": script_id,
            "name": str(row["name"]),
            "file_path": str(row["file_path"]),
            "app_name": str(row["app_name"] or ""),
            "volume_name": str(row["volume_name"] or ""),
            "gpu_type": str(row["gpu_type"] or ""),
            "last_deploy_url": str(row["last_deploy_url"] or ""),
            "last_deploy_at": str(row["last_deploy_at"] or ""),
            "notes": str(row["notes"] or ""),
            "created_at": str(row["created_at"] or ""),
            "updated_at": str(row["updated_at"] or ""),
            "file_exists": file_exists,
            "file_mtime": file_mtime,
            "file_size": file_size,
            "is_managed": is_managed,
            "active_job_id": active_job_id,
            "is_busy": active_job_id is not None,
        }

    def list_scripts(self) -> list[dict[str, Any]]:
        with self.connect_factory() as conn:
            rows = conn.execute("SELECT * FROM comfy_deploy_scripts ORDER BY id ASC").fetchall()
        return [self._public_script(row) for row in rows]

    def get_script(self, script_id: int) -> dict[str, Any]:
        return self._public_script(self._get_script_row(script_id))

    def discover_candidate_scripts(self) -> list[dict[str, Any]]:
        """发现上级目录中候选的 Modal 部署脚本（优先 ../comfyapp.py 与 ../comfyapp_shared.py）。"""
        parent = self.discovery_parent_dir
        if not parent.is_dir():
            return []

        with self.connect_factory() as conn:
            existing_rows = conn.execute("SELECT id, file_path FROM comfy_deploy_scripts").fetchall()
        registered_map = {_norm_path_key(r["file_path"]): int(r["id"]) for r in existing_rows}

        preferred_names = ("comfyapp.py", "comfyapp_shared.py")
        candidate_paths: list[Path] = []
        seen_keys: set[str] = set()

        for fname in preferred_names:
            p = parent / fname
            if p.is_file():
                key = _norm_path_key(p)
                seen_keys.add(key)
                candidate_paths.append(p)

        # 同时发现上级目录直属的其余含 modal.App( 的 .py 脚本
        try:
            for p in sorted(parent.glob("*.py")):
                if not p.is_file():
                    continue
                key = _norm_path_key(p)
                if key in seen_keys:
                    continue
                try:
                    snippet = p.read_bytes()[:65536].decode("utf-8", errors="ignore")
                except OSError:
                    continue
                if "modal.App(" in snippet or "modal.Volume.from_name(" in snippet:
                    seen_keys.add(key)
                    candidate_paths.append(p)
        except OSError:
            pass

        results: list[dict[str, Any]] = []
        for path in candidate_paths:
            resolved = str(path.resolve())
            norm_key = _norm_path_key(resolved)
            app_name = ""
            volume_name = ""
            gpu_type = ""
            parse_ok = False
            try:
                source, _h, _m, _s = self._read_script_file(path)
                parsed = parse_script(source)
                app_name = str(parsed["scalars"].get("app_name") or "")
                volume_name = str(parsed["scalars"].get("volume_name") or "")
                gpu_type = str(parsed["scalars"].get("gpu_type") or "")
                parse_ok = True
            except (ComfyDeployServiceError, ComfyDeployParseError):
                pass
            script_id = registered_map.get(norm_key)
            results.append(
                {
                    "filename": path.name,
                    "file_path": resolved,
                    "suggested_name": app_name or path.stem,
                    "app_name": app_name,
                    "volume_name": volume_name,
                    "gpu_type": gpu_type,
                    "parse_ok": parse_ok,
                    "registered": script_id is not None,
                    "script_id": script_id,
                }
            )
        return results

    def register_script(self, file_path: str, *, name: str = "", notes: str = "") -> dict[str, Any]:
        """将本机已有部署脚本路径登记到台账。"""
        raw = str(file_path or "").strip()
        if not raw:
            raise ComfyDeployServiceError("empty_path", "请提供脚本文件路径")
        target = Path(raw)
        if not target.is_file():
            raise ComfyDeployServiceError("file_missing", f"脚本文件不存在：{raw}", 404)
        if target.suffix.lower() != ".py":
            raise ComfyDeployServiceError("invalid_extension", "仅支持登记 .py 部署脚本文件")
        resolved = str(target.resolve())
        norm_key = _norm_path_key(resolved)

        with self.connect_factory() as conn:
            existing = conn.execute("SELECT id, file_path FROM comfy_deploy_scripts").fetchall()
            for row in existing:
                if _norm_path_key(row["file_path"]) == norm_key:
                    raise ComfyDeployServiceError(
                        "script_exists",
                        f"该脚本路径已登记在台账中（ID={row['id']}）",
                        409,
                    )

        source, _h, _m, _s = self._read_script_file(Path(resolved))
        app_name = ""
        volume_name = ""
        gpu_type = ""
        try:
            parsed = parse_script(source)
            app_name = str(parsed["scalars"].get("app_name") or "")
            volume_name = str(parsed["scalars"].get("volume_name") or "")
            gpu_type = str(parsed["scalars"].get("gpu_type") or "")
        except ComfyDeployParseError:
            pass

        display_name = str(name or "").strip() or app_name or Path(resolved).stem
        with self.connect_factory() as conn:
            cursor = conn.execute(
                """
                INSERT INTO comfy_deploy_scripts
                    (name, file_path, app_name, volume_name, gpu_type, notes)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (display_name, resolved, app_name, volume_name, gpu_type, str(notes or "").strip()),
            )
            script_id = int(cursor.lastrowid)
        return self.get_script(script_id)

    def create_script_from_template(
        self,
        *,
        name: str = "",
        filename: str = "",
        app_name: str = "my-comfyui-app",
        volume_name: str = "my-comfyui-model-cache",
        gpu_type: str = "L4",
        timeout_seconds: int = 3600,
        scaledown_window_seconds: int = 300,
        notes: str = "",
    ) -> dict[str, Any]:
        """基于脱敏公开模板在受管目录新建脚本并登记台账。"""
        self.ensure_storage()
        clean_app = str(app_name or "").strip() or "my-comfyui-app"
        safe_name = _safe_script_filename(filename or f"{clean_app}.py")
        target = (self.scripts_dir / safe_name).resolve()
        if self.scripts_dir.resolve() not in target.parents:
            raise ComfyDeployServiceError("invalid_filename", "脚本路径超出受管目录范围")
        if target.exists():
            raise ComfyDeployServiceError("file_exists", f"受管脚本已存在：{safe_name}", 409)

        try:
            source = render_default_template(
                app_name=clean_app,
                volume_name=volume_name,
                gpu_type=gpu_type,
                timeout_seconds=timeout_seconds,
                scaledown_window_seconds=scaledown_window_seconds,
            )
        except ComfyDeployParseError as exc:
            raise ComfyDeployServiceError(exc.code, exc.message, 400) from exc

        self._atomic_write_text(target, source)
        try:
            return self.register_script(
                str(target),
                name=str(name or "").strip() or clean_app,
                notes=notes,
            )
        except Exception:
            target.unlink(missing_ok=True)
            raise

    def update_script_meta(
        self,
        script_id: int,
        *,
        name: str | None = None,
        notes: str | None = None,
        last_deploy_url: str | None = None,
    ) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        new_name = str(row["name"]) if name is None else str(name).strip()
        if not new_name:
            raise ComfyDeployServiceError("invalid_name", "脚本显示名称不能为空")
        new_notes = str(row["notes"] or "") if notes is None else str(notes).strip()
        new_url = str(row["last_deploy_url"] or "") if last_deploy_url is None else str(last_deploy_url).strip()
        if new_url and not new_url.startswith(("http://", "https://")):
            raise ComfyDeployServiceError("invalid_url", "部署访问链接必须以 http:// 或 https:// 开头")

        with self.connect_factory() as conn:
            conn.execute(
                """
                UPDATE comfy_deploy_scripts
                SET name=?, notes=?, last_deploy_url=?, updated_at=CURRENT_TIMESTAMP
                WHERE id=?
                """,
                (new_name, new_notes, new_url, script_id),
            )
        return self.get_script(script_id)

    def delete_script(self, script_id: int) -> None:
        """删除脚本台账记录；绝不删除磁盘上的外部或受管原文件。"""
        with self._get_script_lock(script_id):
            self._get_script_row(script_id)
            self._ensure_script_not_running_job(script_id)
            with self.connect_factory() as conn:
                conn.execute("DELETE FROM comfy_deploy_scripts WHERE id=?", (script_id,))

    def _sync_script_parsed_meta(self, script_id: int, parsed: dict[str, Any]) -> None:
        scalars = parsed.get("scalars") or {}
        app_name = str(scalars.get("app_name") or "")
        volume_name = str(scalars.get("volume_name") or "")
        gpu_type = str(scalars.get("gpu_type") or "")
        with self.connect_factory() as conn:
            conn.execute(
                """
                UPDATE comfy_deploy_scripts
                SET app_name=?, volume_name=?, gpu_type=?, updated_at=CURRENT_TIMESTAMP
                WHERE id=?
                """,
                (app_name, volume_name, gpu_type, script_id),
            )

    # ------------------------------------------------------------------
    # 脚本解析、Diff 预览、乐观锁原子写回、备份滚动与回滚
    # ------------------------------------------------------------------
    def _ensure_script_not_running_job(self, script_id: int) -> None:
        with self._state_lock:
            active_id = self._active_script_jobs.get(script_id)
        if active_id is not None:
            raise ComfyDeployServiceError(
                "script_busy",
                f"该脚本正在执行作业 #{active_id}，为避免配置与云端构建不一致，请等待完成或先取消",
                409,
            )

    @staticmethod
    def _check_optimistic_lock(
        current_hash: str,
        current_mtime: float,
        expected_hash: str = "",
        expected_mtime: float | None = None,
    ) -> None:
        clean_hash = str(expected_hash or "").strip()
        if clean_hash and clean_hash != current_hash:
            raise ComfyDeployServiceError(
                "conflict",
                "脚本文件已被外部修改，请先刷新最新内容后再保存",
                409,
                details={"current_hash": current_hash, "current_mtime": current_mtime},
            )
        if not clean_hash and expected_mtime is not None:
            try:
                exp = float(expected_mtime)
            except (TypeError, ValueError):
                exp = -1.0
            if abs(exp - current_mtime) > 1e-3:
                raise ComfyDeployServiceError(
                    "conflict",
                    "脚本文件修改时间已变化，请先刷新最新内容后再保存",
                    409,
                    details={"current_hash": current_hash, "current_mtime": current_mtime},
                )

    def _script_backup_dir(self, script_id: int) -> Path:
        return self.backups_dir / f"script_{script_id}"

    def _create_backup(self, script_id: int, raw_bytes: bytes) -> dict[str, Any]:
        backup_dir = self._script_backup_dir(script_id)
        backup_dir.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(raw_bytes).hexdigest()
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        backup_name = f"{stamp}_{digest[:8]}.py"
        backup_path = backup_dir / backup_name
        backup_path.write_bytes(raw_bytes)

        max_keep = self.load_config()["max_backups_per_script"]
        existing = sorted((p for p in backup_dir.glob("*.py") if p.is_file()), key=lambda p: p.name, reverse=True)
        for stale in existing[max_keep:]:
            stale.unlink(missing_ok=True)

        stat = backup_path.stat()
        return {
            "backup_id": backup_name,
            "size": int(stat.st_size),
            "hash": digest,
            "created_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        }

    def get_script_parsed(self, script_id: int) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        path = Path(str(row["file_path"]))
        source, file_hash, file_mtime, file_size = self._read_script_file(path)
        try:
            parsed = parse_script(source)
        except ComfyDeployParseError as exc:
            raise ComfyDeployServiceError(
                exc.code,
                exc.message,
                422,
                details={"lineno": exc.lineno, "offset": exc.offset},
            ) from exc
        self._sync_script_parsed_meta(script_id, parsed)
        backups = self.list_backups(script_id)
        return {
            "script": self.get_script(script_id),
            "file_hash": file_hash,
            "file_mtime": file_mtime,
            "file_size": file_size,
            "backups_count": len(backups),
            "parsed": parsed,
        }

    def get_script_source(self, script_id: int) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        path = Path(str(row["file_path"]))
        source, file_hash, file_mtime, file_size = self._read_script_file(path)
        syntax_ok = True
        syntax_error = ""
        try:
            validate_python_syntax(source)
        except ComfyDeployParseError as exc:
            syntax_ok = False
            syntax_error = exc.message
        return {
            "script": self._public_script(row),
            "source": source,
            "file_hash": file_hash,
            "file_mtime": file_mtime,
            "file_size": file_size,
            "syntax_ok": syntax_ok,
            "syntax_error": syntax_error,
        }

    def preview_visual_update(self, script_id: int, updates: dict[str, Any]) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        path = Path(str(row["file_path"]))
        source, file_hash, file_mtime, _size = self._read_script_file(path)
        try:
            new_source, diff_info = apply_visual_updates(
                source,
                updates,
                from_label=f"{path.name} (当前)",
                to_label=f"{path.name} (修改预览)",
            )
            parsed_preview = parse_script(new_source)
        except ComfyDeployParseError as exc:
            raise ComfyDeployServiceError(
                exc.code,
                exc.message,
                400,
                details={"lineno": exc.lineno, "offset": exc.offset},
            ) from exc
        return {
            "file_hash": file_hash,
            "file_mtime": file_mtime,
            **diff_info,
            "parsed_preview": parsed_preview,
        }

    def save_visual_update(
        self,
        script_id: int,
        updates: dict[str, Any],
        *,
        expected_hash: str = "",
        expected_mtime: float | None = None,
    ) -> dict[str, Any]:
        lock = self._get_script_lock(script_id)
        with lock:
            self._ensure_script_not_running_job(script_id)
            row = self._get_script_row(script_id)
            path = Path(str(row["file_path"]))
            source, current_hash, current_mtime, _size = self._read_script_file(path)
            self._check_optimistic_lock(current_hash, current_mtime, expected_hash, expected_mtime)

            try:
                new_source, diff_info = apply_visual_updates(
                    source,
                    updates,
                    from_label=f"{path.name} (改前)",
                    to_label=f"{path.name} (改后)",
                )
                parsed_after = parse_script(new_source)
            except ComfyDeployParseError as exc:
                raise ComfyDeployServiceError(
                    exc.code,
                    exc.message,
                    400,
                    details={"lineno": exc.lineno, "offset": exc.offset},
                ) from exc

            if not diff_info["has_changes"]:
                return {
                    "changed": False,
                    "script": self.get_script(script_id),
                    "file_hash": current_hash,
                    "file_mtime": current_mtime,
                    "backup": None,
                    "diff": diff_info,
                    "parsed": parsed_after,
                    "message": "配置未发生变化，未写入文件",
                }

            backup = self._create_backup(script_id, path.read_bytes())
            new_hash, new_mtime, new_size = self._atomic_write_text(path, new_source, expected_hash=current_hash)
            self._sync_script_parsed_meta(script_id, parsed_after)
            return {
                "changed": True,
                "script": self.get_script(script_id),
                "file_hash": new_hash,
                "file_mtime": new_mtime,
                "file_size": new_size,
                "backup": backup,
                "diff": diff_info,
                "parsed": parsed_after,
                "message": f"配置已保存并自动备份（{backup['backup_id']}）",
            }

    def save_raw_source(
        self,
        script_id: int,
        source: str,
        *,
        expected_hash: str = "",
        expected_mtime: float | None = None,
    ) -> dict[str, Any]:
        if not isinstance(source, str):
            raise ComfyDeployServiceError("invalid_source", "源码内容必须为字符串")
        # 强制语法校验
        try:
            validate_python_syntax(source)
        except ComfyDeployParseError as exc:
            raise ComfyDeployServiceError(
                exc.code,
                exc.message,
                400,
                details={"lineno": exc.lineno, "offset": exc.offset},
            ) from exc

        lock = self._get_script_lock(script_id)
        with lock:
            self._ensure_script_not_running_job(script_id)
            row = self._get_script_row(script_id)
            path = Path(str(row["file_path"]))
            current_source, current_hash, current_mtime, _size = self._read_script_file(path)
            self._check_optimistic_lock(current_hash, current_mtime, expected_hash, expected_mtime)

            diff_info = generate_unified_diff(
                current_source,
                source,
                from_label=f"{path.name} (改前)",
                to_label=f"{path.name} (改后)",
            )
            if not diff_info["has_changes"]:
                return {
                    "changed": False,
                    "script": self.get_script(script_id),
                    "file_hash": current_hash,
                    "file_mtime": current_mtime,
                    "backup": None,
                    "diff": diff_info,
                    "message": "源码未发生变化，未写入文件",
                }

            backup = self._create_backup(script_id, path.read_bytes())
            new_hash, new_mtime, new_size = self._atomic_write_text(path, source, expected_hash=current_hash)
            parsed_after = parse_script(source)
            self._sync_script_parsed_meta(script_id, parsed_after)
            return {
                "changed": True,
                "script": self.get_script(script_id),
                "file_hash": new_hash,
                "file_mtime": new_mtime,
                "file_size": new_size,
                "backup": backup,
                "diff": diff_info,
                "parsed": parsed_after,
                "message": f"源码已保存并自动备份（{backup['backup_id']}）",
            }

    def _resolve_backup_path(self, script_id: int, backup_id: str) -> Path:
        raw = str(backup_id or "").strip()
        if not raw or "/" in raw or "\\" in raw or ".." in raw or not raw.endswith(".py"):
            raise ComfyDeployServiceError("invalid_backup_id", "备份标识不合法", 400)
        backup_dir = self._script_backup_dir(script_id).resolve()
        target = (backup_dir / raw).resolve()
        if backup_dir not in target.parents or not target.is_file():
            raise ComfyDeployServiceError("backup_not_found", f"未找到指定备份：{raw}", 404)
        return target

    def list_backups(self, script_id: int) -> list[dict[str, Any]]:
        self._get_script_row(script_id)
        backup_dir = self._script_backup_dir(script_id)
        if not backup_dir.is_dir():
            return []
        files = sorted((p for p in backup_dir.glob("*.py") if p.is_file()), key=lambda p: p.name, reverse=True)
        items: list[dict[str, Any]] = []
        for p in files:
            try:
                raw_bytes = p.read_bytes()
                st = p.stat()
            except OSError:
                continue
            items.append(
                {
                    "backup_id": p.name,
                    "size": int(st.st_size),
                    "hash": hashlib.sha256(raw_bytes).hexdigest(),
                    "created_at": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                }
            )
        return items

    def diff_backup(self, script_id: int, backup_id: str) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        backup_path = self._resolve_backup_path(script_id, backup_id)
        current_path = Path(str(row["file_path"]))
        current_source, current_hash, current_mtime, _s = self._read_script_file(current_path)
        backup_source, backup_hash, _bm, _bs = self._read_script_file(backup_path)
        diff_info = generate_unified_diff(
            current_source,
            backup_source,
            from_label=f"{current_path.name} (当前)",
            to_label=f"{backup_id} (目标备份)",
        )
        return {
            "backup_id": backup_id,
            "backup_hash": backup_hash,
            "current_hash": current_hash,
            "current_mtime": current_mtime,
            **diff_info,
        }

    def rollback_backup(
        self,
        script_id: int,
        backup_id: str,
        *,
        expected_hash: str = "",
        expected_mtime: float | None = None,
    ) -> dict[str, Any]:
        lock = self._get_script_lock(script_id)
        with lock:
            self._ensure_script_not_running_job(script_id)
            row = self._get_script_row(script_id)
            backup_path = self._resolve_backup_path(script_id, backup_id)
            current_path = Path(str(row["file_path"]))
            current_source, current_hash, current_mtime, _s = self._read_script_file(current_path)
            self._check_optimistic_lock(current_hash, current_mtime, expected_hash, expected_mtime)

            backup_source, _bh, _bm, _bs = self._read_script_file(backup_path)
            try:
                validate_python_syntax(backup_source)
            except ComfyDeployParseError as exc:
                raise ComfyDeployServiceError(
                    exc.code,
                    f"目标备份文件存在语法错误，已拒绝回滚：{exc.message}",
                    400,
                ) from exc

            # 回滚前先将当前版本备份，防止误回滚丢失改动
            pre_rollback_backup = self._create_backup(script_id, current_path.read_bytes())
            new_hash, new_mtime, new_size = self._atomic_write_text(current_path, backup_source, expected_hash=current_hash)
            parsed_after = parse_script(backup_source)
            self._sync_script_parsed_meta(script_id, parsed_after)
            diff_info = generate_unified_diff(
                current_source,
                backup_source,
                from_label=f"{current_path.name} (回滚前)",
                to_label=f"{current_path.name} (回滚后)",
            )
            return {
                "rolled_back_to": backup_id,
                "pre_rollback_backup": pre_rollback_backup,
                "script": self.get_script(script_id),
                "file_hash": new_hash,
                "file_mtime": new_mtime,
                "file_size": new_size,
                "diff": diff_info,
                "parsed": parsed_after,
                "message": f"已回滚至备份 {backup_id}（当前版本已另存为 {pre_rollback_backup['backup_id']}）",
            }

    # ------------------------------------------------------------------
    # 后台作业调度、取消与 SSE 实时日志流
    # ------------------------------------------------------------------
    def _public_job(self, row: sqlite3.Row) -> dict[str, Any]:
        action = str(row["action"])
        status = str(row["status"])
        try:
            args_obj = json.loads(row["args_json"] or "{}")
            if not isinstance(args_obj, dict):
                args_obj = {}
        except ValueError:
            args_obj = {}
        return {
            "id": int(row["id"]),
            "script_id": int(row["script_id"]) if row["script_id"] is not None else None,
            "action": action,
            "action_label": ACTION_LABELS.get(action, action),
            "status": status,
            "status_label": STATUS_LABELS.get(status, status),
            "command": str(row["command"] or ""),
            "args": args_obj,
            "exit_code": row["exit_code"],
            "result_url": str(row["result_url"] or ""),
            "error_code": str(row["error_code"] or ""),
            "error_message": str(row["error_message"] or ""),
            "created_at": str(row["created_at"] or ""),
            "started_at": str(row["started_at"] or ""),
            "completed_at": str(row["completed_at"] or ""),
            "updated_at": str(row["updated_at"] or ""),
            "can_cancel": status in PENDING_STATUSES,
            "is_terminal": status in TERMINAL_STATUSES,
        }

    def get_job(self, job_id: int) -> dict[str, Any] | None:
        with self.connect_factory() as conn:
            row = conn.execute("SELECT * FROM comfy_deploy_jobs WHERE id=?", (job_id,)).fetchone()
        return self._public_job(row) if row else None

    def list_jobs(self, *, script_id: int | None = None, limit: int = 50) -> list[dict[str, Any]]:
        safe_limit = max(1, min(int(limit), 200))
        with self.connect_factory() as conn:
            if script_id is not None:
                rows = conn.execute(
                    "SELECT * FROM comfy_deploy_jobs WHERE script_id=? ORDER BY id DESC LIMIT ?",
                    (script_id, safe_limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM comfy_deploy_jobs ORDER BY id DESC LIMIT ?",
                    (safe_limit,),
                ).fetchall()
        return [self._public_job(row) for row in rows]

    def get_job_log_text(self, job_id: int, *, tail: int = 0) -> dict[str, Any]:
        with self.connect_factory() as conn:
            row = conn.execute("SELECT * FROM comfy_deploy_jobs WHERE id=?", (job_id,)).fetchone()
        if row is None:
            raise ComfyDeployServiceError("job_not_found", f"作业不存在（ID={job_id}）", 404)
        log_path = self._resolve_log_path(str(row["log_path"] or ""))
        lines: list[str] = []
        if log_path is not None and log_path.is_file():
            try:
                text = log_path.read_text(encoding="utf-8", errors="replace")
                lines = text.split("\n")
                if lines and lines[-1] == "":
                    lines.pop()
            except OSError:
                lines = []
        if tail > 0 and len(lines) > tail:
            lines = lines[-tail:]
        return {
            "job": self._public_job(row),
            "lines": lines,
            "text": "\n".join(lines),
            "total_lines": len(lines),
        }

    def _resolve_log_path(self, relative_log: str) -> Path | None:
        if not relative_log:
            return None
        root = self.storage_root.resolve()
        target = (root / Path(relative_log)).resolve()
        if target == root or root not in target.parents:
            return None
        return target

    def create_script_job(
        self,
        script_id: int,
        action: str,
        *,
        force_download: bool = False,
        url: str = "",
    ) -> dict[str, Any]:
        """针对指定脚本创建后台作业：deploy / deploy_force / run_download / stop / warmup。"""
        if action not in ("deploy", "deploy_force", "run_download", "stop", "warmup"):
            raise ComfyDeployServiceError("invalid_action", f"不支持的脚本作业动作：{action}")

        lock = self._get_script_lock(script_id)
        with lock:
            return self._create_script_job_locked(
                script_id,
                action,
                force_download=force_download,
                url=url,
            )

    def _create_script_job_locked(
        self,
        script_id: int,
        action: str,
        *,
        force_download: bool = False,
        url: str = "",
    ) -> dict[str, Any]:
        row = self._get_script_row(script_id)
        script_path = Path(str(row["file_path"]))
        config = self.load_config()
        args: dict[str, Any] = {}
        command_display = ""
        cmd_list: list[str] = []
        extra_env: dict[str, str] = {}

        if action in ("deploy", "deploy_force", "run_download"):
            if not script_path.is_file():
                raise ComfyDeployServiceError("file_missing", f"脚本文件不存在：{script_path}", 404)
            source, _h, _m, _s = self._read_script_file(script_path)
            try:
                parsed = parse_script(source)
            except ComfyDeployParseError as exc:
                raise ComfyDeployServiceError(
                    exc.code,
                    f"脚本存在语法错误，已阻止执行：{exc.message}",
                    400,
                    details={"lineno": exc.lineno, "offset": exc.offset},
                ) from exc
            self._sync_script_parsed_meta(script_id, parsed)

            if action == "run_download" and not parsed.get("has_run_download"):
                raise ComfyDeployServiceError(
                    "run_download_missing",
                    "当前脚本未定义 run_download 函数，无法执行模型预下载",
                    400,
                )

            cmd_prefix, _disp, _src = self.resolve_modal_command(config)
            if action == "deploy":
                cmd_list = [*cmd_prefix, "deploy", str(script_path)]
                command_display = " ".join(cmd_list)
            elif action == "deploy_force":
                # Modal 1.5+ 通过环境变量 MODAL_FORCE_BUILD=1 忽略镜像缓存强制重建
                cmd_list = [*cmd_prefix, "deploy", str(script_path)]
                extra_env["MODAL_FORCE_BUILD"] = "1"
                command_display = f"MODAL_FORCE_BUILD=1 {' '.join(cmd_list)}"
            else:
                cmd_list = [*cmd_prefix, "run", f"{script_path}::run_download"]
                if force_download:
                    if not parsed.get("run_download_supports_force"):
                        raise ComfyDeployServiceError("force_download_unsupported", "该脚本的下载函数不支持强制下载参数")
                    cmd_list.append("--force-download")
                args["force_download"] = bool(force_download)
                command_display = " ".join(cmd_list)

        elif action == "stop":
            app_name = str(row["app_name"] or "").strip()
            if not app_name and script_path.is_file():
                try:
                    src, _h, _m, _s = self._read_script_file(script_path)
                    app_name = str(parse_script(src)["scalars"].get("app_name") or "").strip()
                except (ComfyDeployServiceError, ComfyDeployParseError):
                    app_name = ""
            if not app_name:
                raise ComfyDeployServiceError("missing_app_name", "无法识别当前脚本的 Modal App 名称，不能执行停止操作")
            cmd_prefix, _disp, _src = self.resolve_modal_command(config)
            cmd_list = [*cmd_prefix, "app", "stop", "-y", app_name]
            args["app_name"] = app_name
            command_display = " ".join(cmd_list)
            # 紧急停止允许抢占：若该脚本存在排队或运行中的排他构建/下载作业，先请求取消并终止子进程
            self._preempt_script_exclusive_jobs(script_id)

        elif action == "warmup":
            target_url = str(url or "").strip() or str(row["last_deploy_url"] or "").strip()
            if not target_url:
                raise ComfyDeployServiceError(
                    "missing_deploy_url",
                    "尚无可用的部署访问地址，请先部署或手动填写预热 URL",
                )
            if not target_url.startswith(("http://", "https://")):
                raise ComfyDeployServiceError("invalid_url", "预热 URL 必须以 http:// 或 https:// 开头")
            args = {
                "url": target_url,
                "timeout_sec": config["warmup_timeout_sec"],
                "retries": config["warmup_retries"],
            }
            command_display = f"HTTP GET {target_url} (timeout={config['warmup_timeout_sec']}s, retries={config['warmup_retries']})"

        return self._enqueue_job(
            script_id=script_id,
            action=action,
            command_display=command_display,
            args=args,
            exclusive_for_script=action in EXCLUSIVE_SCRIPT_ACTIONS,
            cmd_list=cmd_list,
            extra_env=extra_env,
            cwd=script_path.parent if script_path.parent.is_dir() else None,
        )

    def create_volume_put_job(
        self,
        *,
        volume_name: str,
        local_path: str,
        remote_path: str = "/",
        force: bool = True,
        script_id: int | None = None,
        cleanup_local_after: bool = False,
    ) -> dict[str, Any]:
        """创建将本地文件/目录上传到 Modal Volume 的后台作业。"""
        clean_vol = _validate_identifier(volume_name, "Volume 名称", "invalid_volume_name")
        clean_remote = _validate_remote_path(remote_path or "/", allow_root=True)
        local_target = Path(str(local_path or "").strip())
        if not str(local_path or "").strip() or not local_target.exists():
            raise ComfyDeployServiceError("local_path_missing", f"待上传的本地路径不存在：{local_path}", 404)

        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        cmd_list = [*cmd_prefix, "volume", "put"]
        if force:
            cmd_list.append("--force")
        cmd_list.extend([clean_vol, str(local_target.resolve()), clean_remote])

        return self._enqueue_job(
            script_id=script_id,
            action="volume_put",
            command_display=" ".join(cmd_list),
            args={
                "volume_name": clean_vol,
                "local_path": str(local_target.resolve()),
                "remote_path": clean_remote,
                "force": bool(force),
            },
            exclusive_for_script=False,
            cmd_list=cmd_list,
            extra_env={},
            cwd=None,
            cleanup_paths=[local_target.resolve()] if cleanup_local_after else [],
        )

    async def create_volume_upload_job(
        self,
        upload: UploadFile,
        *,
        volume_name: str,
        remote_path: str = "/",
        force: bool = True,
        script_id: int | None = None,
    ) -> dict[str, Any]:
        """流式接收 Web 文件上传到临时中转目录，并触发 `modal volume put` 作业（完成后自动清理）。"""
        clean_vol = _validate_identifier(volume_name, "Volume 名称", "invalid_volume_name")
        clean_remote = _validate_remote_path(remote_path or "/", allow_root=True)
        safe_name = _safe_upload_filename(upload.filename or "upload.bin")
        self.ensure_storage()
        staged_dir = self.uploads_dir / uuid.uuid4().hex
        staged_dir.mkdir(parents=True, exist_ok=True)
        staged_file = staged_dir / safe_name
        size = 0
        try:
            with staged_file.open("wb") as handle:
                while True:
                    chunk = await upload.read(UPLOAD_CHUNK_SIZE)
                    if not chunk:
                        break
                    handle.write(chunk)
                    size += len(chunk)
            if size <= 0:
                raise ComfyDeployServiceError("empty_file", "上传的文件为空")
        except Exception:
            shutil.rmtree(staged_dir, ignore_errors=True)
            raise
        finally:
            await upload.close()

        # 若用户传入目录路径（以 / 结尾），直接让 modal 按原文件名放入该目录
        try:
            return self.create_volume_put_job(
                volume_name=clean_vol,
                local_path=str(staged_file),
                remote_path=clean_remote,
                force=force,
                script_id=script_id,
                cleanup_local_after=True,
            )
        except Exception:
            shutil.rmtree(staged_dir, ignore_errors=True)
            raise

    def create_volume_rm_job(
        self,
        *,
        volume_name: str,
        remote_path: str,
        recursive: bool = False,
        script_id: int | None = None,
    ) -> dict[str, Any]:
        """创建删除 Modal Volume 远端文件/目录的后台作业。"""
        clean_vol = _validate_identifier(volume_name, "Volume 名称", "invalid_volume_name")
        clean_remote = _validate_remote_path(remote_path, allow_root=False)
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        cmd_list = [*cmd_prefix, "volume", "rm"]
        if recursive:
            cmd_list.append("-r")
        cmd_list.extend([clean_vol, clean_remote])

        return self._enqueue_job(
            script_id=script_id,
            action="volume_rm",
            command_display=" ".join(cmd_list),
            args={
                "volume_name": clean_vol,
                "remote_path": clean_remote,
                "recursive": bool(recursive),
            },
            exclusive_for_script=False,
            cmd_list=cmd_list,
            extra_env={},
            cwd=None,
        )

    def _preempt_script_exclusive_jobs(self, script_id: int) -> None:
        """在发起 stop 前抢占取消该脚本排队或运行中的排他构建/下载作业。"""
        procs_to_terminate: list[Any] = []
        with self._state_lock:
            if self._shutting_down:
                return
            target_ids: set[int] = set()
            active_id = self._active_script_jobs.get(script_id)
            if active_id is not None:
                target_ids.add(active_id)
            with self.connect_factory() as conn:
                placeholders = ",".join("?" for _ in EXCLUSIVE_SCRIPT_ACTIONS)
                rows = conn.execute(
                    f"""
                    SELECT id FROM comfy_deploy_jobs
                    WHERE script_id=?
                      AND action IN ({placeholders})
                      AND status IN (?, ?)
                    """,
                    (script_id, *EXCLUSIVE_SCRIPT_ACTIONS, *PENDING_STATUSES),
                ).fetchall()
                for row in rows:
                    target_ids.add(int(row["id"]))
            for jid in target_ids:
                cancel_event = self._cancel_events.get(jid)
                if cancel_event is not None:
                    cancel_event.set()
                proc = self._running_procs.get(jid)
                if proc is not None:
                    procs_to_terminate.append(proc)
        for proc in procs_to_terminate:
            _terminate_process(proc, grace_sec=1.5)

    def _enqueue_job(
        self,
        *,
        script_id: int | None,
        action: str,
        command_display: str,
        args: dict[str, Any],
        exclusive_for_script: bool,
        cmd_list: list[str],
        extra_env: dict[str, str],
        cwd: Path | None,
        cleanup_paths: list[Path] | None = None,
    ) -> dict[str, Any]:
        self.ensure_storage()
        with self._state_lock:
            if self._shutting_down:
                raise ComfyDeployServiceError("service_stopping", "部署服务正在关闭，请稍后重试", 503)
            if exclusive_for_script and script_id is not None and script_id in self._active_script_jobs:
                running_id = self._active_script_jobs[script_id]
                raise ComfyDeployServiceError(
                    "script_job_running",
                    f"该脚本已有正在执行的作业 #{running_id}，请等待结束或先取消",
                    409,
                )

            with self.connect_factory() as conn:
                cursor = conn.execute(
                    """
                    INSERT INTO comfy_deploy_jobs
                        (script_id, action, status, command, args_json)
                    VALUES (?, ?, 'queued', ?, ?)
                    """,
                    (
                        script_id,
                        action,
                        command_display,
                        json.dumps(args, ensure_ascii=False),
                    ),
                )
                job_id = int(cursor.lastrowid)
                rel_log = f"logs/job_{job_id}.log"
                conn.execute(
                    "UPDATE comfy_deploy_jobs SET log_path=? WHERE id=?",
                    (rel_log, job_id),
                )

            channel = _JobLogChannel()
            cancel_event = threading.Event()
            self._job_channels[job_id] = channel
            self._cancel_events[job_id] = cancel_event
            if exclusive_for_script and script_id is not None:
                self._active_script_jobs[script_id] = job_id

            # 入队与关闭使用同一状态锁，避免关闭快照之后再创建新线程池。
            try:
                self._ensure_executor().submit(
                    self._run_job, job_id, script_id, action, args, cmd_list,
                    extra_env, cwd, exclusive_for_script, cleanup_paths or [],
                )
            except RuntimeError as exc:
                if exclusive_for_script and self._active_script_jobs.get(script_id) == job_id:
                    self._active_script_jobs.pop(script_id, None)
                self._cancel_events.pop(job_id, None)
                channel.close()
                with self.connect_factory() as conn:
                    conn.execute(
                        "UPDATE comfy_deploy_jobs SET status='failed', error_code='schedule_failed', "
                        "error_message='作业调度失败', completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                        (job_id,),
                    )
                raise ComfyDeployServiceError("schedule_failed", "无法调度部署作业", 503) from exc
        job = self.get_job(job_id)
        if job is None:
            raise ComfyDeployServiceError("job_missing", "作业创建后读取失败", 500)
        return job

    def _run_job(
        self,
        job_id: int,
        script_id: int | None,
        action: str,
        args: dict[str, Any],
        cmd_list: list[str],
        extra_env: dict[str, str],
        cwd: Path | None,
        exclusive_for_script: bool,
        cleanup_paths: list[Path],
    ) -> None:
        log_file_path = self.logs_dir / f"job_{job_id}.log"
        channel = self._job_channels.get(job_id)
        cancel_event = self._cancel_events.get(job_id) or threading.Event()

        def emit(line: str) -> None:
            # 磁盘行与通道序号严格一一对应，保留日志内容中的 Unicode 分隔字符。
            text = strip_ansi(line).replace("\r\n", "\n").replace("\r", "\n").rstrip("\n")
            for clean_line in text.split("\n"):
                try:
                    with log_file_path.open("a", encoding="utf-8") as log_fp:
                        log_fp.write(clean_line + "\n")
                        log_fp.flush()
                except OSError:
                    pass
                if channel is not None:
                    channel.append(clean_line)

        # 若入队后立刻被取消，则不再启动子进程
        if cancel_event.is_set():
            emit("[系统] 作业在启动前已被取消")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="cancelled",
                exit_code=-1,
                error_code="cancelled",
                error_message="用户已取消该作业",
                cleanup_paths=cleanup_paths,
            )
            return

        with self.connect_factory() as conn:
            conn.execute(
                """
                UPDATE comfy_deploy_jobs
                SET status='running', started_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
                WHERE id=? AND status='queued'
                """,
                (job_id,),
            )

        try:
            if action == "warmup":
                self._execute_warmup_job(
                    job_id,
                    script_id,
                    args,
                    emit,
                    cancel_event,
                    exclusive_for_script,
                    cleanup_paths,
                )
            else:
                self._execute_subprocess_job(
                    job_id,
                    script_id,
                    action,
                    cmd_list,
                    extra_env,
                    cwd,
                    emit,
                    cancel_event,
                    exclusive_for_script,
                    cleanup_paths,
                )
        except Exception as exc:
            emit(f"[系统错误] 作业执行异常：{exc}")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="failed",
                exit_code=-1,
                error_code="unexpected_error",
                error_message=f"作业执行异常：{exc}",
                cleanup_paths=cleanup_paths,
            )

    def _execute_subprocess_job(
        self,
        job_id: int,
        script_id: int | None,
        action: str,
        cmd_list: list[str],
        extra_env: dict[str, str],
        cwd: Path | None,
        emit: Callable[[str], None],
        cancel_event: threading.Event,
        exclusive_for_script: bool,
        cleanup_paths: list[Path],
    ) -> None:
        config = self.load_config()
        env = self.build_subprocess_env(config, extra_env=extra_env)
        if action == "deploy_force":
            emit("[系统] 已注入 MODAL_FORCE_BUILD=1，将忽略镜像缓存强制重建")
        emit(f"[命令] {' '.join(cmd_list)}")

        try:
            proc = self._subprocess_popen(
                cmd_list,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
                cwd=str(cwd) if cwd is not None else None,
                **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
            )
        except OSError as exc:
            emit(f"[错误] 无法启动子进程：{exc}")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="failed",
                exit_code=-1,
                error_code="spawn_failed",
                error_message=f"无法启动子进程：{exc}",
                cleanup_paths=cleanup_paths,
            )
            return

        with self._state_lock:
            self._running_procs[job_id] = proc
        if cancel_event.is_set():
            _terminate_process(proc)

        collected_urls: list[str] = []
        extracted_url = ""
        stdout = getattr(proc, "stdout", None)
        try:
            if stdout is not None:
                for raw_line in iter(stdout.readline, ""):
                    emit(raw_line)
                    if action in ("deploy", "deploy_force"):
                        for candidate_url in extract_modal_urls(raw_line):
                            if candidate_url not in collected_urls:
                                collected_urls.append(candidate_url)
            exit_code = int(proc.wait())
        finally:
            # stdout 解码/读取失败或 wait 异常时也必须回收，不能先移除进程登记。
            _terminate_process(proc)
            if stdout is not None:
                try:
                    stdout.close()
                except Exception:
                    pass
            with self._state_lock:
                self._running_procs.pop(job_id, None)

        if collected_urls:
            extracted_url = select_preferred_modal_url(collected_urls)

        if cancel_event.is_set():
            emit("[系统] 作业已取消并终止子进程")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="cancelled",
                exit_code=exit_code,
                result_url=extracted_url,
                error_code="cancelled",
                error_message="用户已取消该作业",
                cleanup_paths=cleanup_paths,
            )
            return

        if exit_code == 0:
            if action in ("deploy", "deploy_force") and extracted_url and script_id is not None:
                with self.connect_factory() as conn:
                    conn.execute(
                        """
                        UPDATE comfy_deploy_scripts
                        SET last_deploy_url=?, last_deploy_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
                        WHERE id=?
                        """,
                        (extracted_url, script_id),
                    )
                if len(collected_urls) > 1:
                    emit(
                        f"[系统] 检测到 {len(collected_urls)} 个 Modal 端点，已优先选择 Web UI 端点：{extracted_url}"
                    )
                else:
                    emit(f"[系统] 已自动识别部署访问地址：{extracted_url}")
            emit("[系统] 作业执行成功")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="succeeded",
                exit_code=0,
                result_url=extracted_url,
                cleanup_paths=cleanup_paths,
            )
        else:
            emit(f"[错误] 命令执行失败，退出码：{exit_code}")
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="failed",
                exit_code=exit_code,
                result_url=extracted_url,
                error_code="nonzero_exit",
                error_message=f"命令执行失败，退出码：{exit_code}",
                cleanup_paths=cleanup_paths,
            )

    def _start_warmup_container_probe(self, script_id: int | None) -> Future[str]:
        """后台只读探测；结果由预热线程消费，避免慢查询阻塞或结束后追加日志。"""
        result: Future[str] = Future()

        def probe() -> None:
            message = ""
            try:
                script = self.get_script(script_id) if script_id is not None else {}
                app_name = str(script.get("app_name") or "").strip()
                if app_name:
                    rows = self._container_probe_fn()
                    # CLI 列表默认只列运行中容器，部分版本没有状态列。
                    running = next((
                        row for row in rows
                        if row.get("app_name") == app_name
                        and str(row.get("state") or "").strip().lower() in ("", "running", "active")
                    ), None)
                    if running is None:
                        message = (
                            f"[预热诊断] 当前云端尚无「{app_name}」运行中容器，可能正在 GPU 排队冷启动"
                            "（若持续排队可考虑调大预热超时或切换 GPU 卡型）。"
                        )
                    else:
                        message = (
                            f"[预热诊断] 云端已有运行中容器（{running['container_id']}），"
                            "ComfyUI 可能仍在加载节点或服务端口。"
                        )
            except Exception:
                # 诊断失败不能改变预热重试或终态。
                pass
            result.set_result(message)

        try:
            threading.Thread(target=probe, name="预热容器诊断", daemon=True).start()
        except Exception:
            result.set_result("")
        return result

    def _execute_warmup_job(
        self,
        job_id: int,
        script_id: int | None,
        args: dict[str, Any],
        emit: Callable[[str], None],
        cancel_event: threading.Event,
        exclusive_for_script: bool,
        cleanup_paths: list[Path],
    ) -> None:
        config = self.load_config()
        url = str(args.get("url") or "")
        timeout_sec = int(args.get("timeout_sec") or config["warmup_timeout_sec"])
        retries = int(args.get("retries") or config["warmup_retries"])
        proxy = str(config.get("proxy") or "").strip()
        opener = self._http_opener_factory(proxy)

        if proxy:
            proxy_desc = f"代理：{proxy}（配置）"
        else:
            proxies = self._system_proxies_fn()
            system_proxies = list(dict.fromkeys(proxies[key] for key in ("http", "https") if proxies.get(key)))
            proxy_desc = f"系统代理：{'、'.join(system_proxies)}" if system_proxies else "直连（无配置及系统代理）"
        emit(f"[预热] 开始预热唤醒：{url}（单次超时 {timeout_sec}s，最多 {retries} 轮，{proxy_desc}）")

        last_reason = ""
        container_probe: Future[str] | None = None
        for attempt in range(1, retries + 1):
            if cancel_event.is_set():
                emit("[预热] 已取消预热任务")
                self._finalize_job(
                    job_id,
                    script_id=script_id,
                    exclusive_for_script=exclusive_for_script,
                    status="cancelled",
                    exit_code=-1,
                    error_code="cancelled",
                    error_message="用户已取消预热任务",
                    cleanup_paths=cleanup_paths,
                )
                return

            emit(f"[预热 {attempt}/{retries}] 正在发送探测请求...")
            started = time.monotonic()
            req = urllib.request.Request(url, headers={"User-Agent": BROWSER_USER_AGENT})
            try:
                with opener.open(req, timeout=timeout_sec) as resp:
                    status_code = int(getattr(resp, "status", 200))
                elapsed = time.monotonic() - started
                if status_code == 200:
                    emit(f"[预热 {attempt}/{retries}] 收到 HTTP 200（耗时 {elapsed:.1f}s），容器已就绪")
                    self._finalize_job(
                        job_id,
                        script_id=script_id,
                        exclusive_for_script=exclusive_for_script,
                        status="succeeded",
                        exit_code=0,
                        result_url=url,
                        cleanup_paths=cleanup_paths,
                    )
                    return
                last_reason = f"HTTP {status_code}"
                emit(f"[预热 {attempt}/{retries}] 收到 HTTP {status_code}（耗时 {elapsed:.1f}s），等待重试")
            except urllib.error.HTTPError as exc:
                elapsed = time.monotonic() - started
                try:
                    exc.close()
                except Exception:
                    pass
                if exc.code == 405:
                    host = (urllib.parse.urlsplit(url).hostname or "").lower()
                    if "-generate." in host:
                        hint_msg = (
                            "收到 HTTP 405（方法不允许）：当前地址疑似 POST 生成接口（-generate），"
                            "请替换为对应的 Web UI 地址（如将 -generate 改为 -ui）并保存后再预热。"
                        )
                    else:
                        hint_msg = (
                            "收到 HTTP 405（方法不允许）：当前地址不支持 GET 预热请求，"
                            "请确认填写的是 ComfyUI Web UI 地址（@modal.web_server）而非 POST API 端点。"
                        )
                    emit(f"[预热 {attempt}/{retries}]（耗时 {elapsed:.1f}s）{hint_msg}")
                    self._finalize_job(
                        job_id,
                        script_id=script_id,
                        exclusive_for_script=exclusive_for_script,
                        status="failed",
                        exit_code=1,
                        error_code="warmup_method_not_allowed",
                        error_message=hint_msg,
                        cleanup_paths=cleanup_paths,
                    )
                    return
                last_reason = f"HTTP {exc.code}"
                emit(f"[预热 {attempt}/{retries}] 收到 HTTP {exc.code}（耗时 {elapsed:.1f}s），容器可能仍在冷启动")
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                elapsed = time.monotonic() - started
                last_reason = str(exc)
                emit(f"[预热 {attempt}/{retries}] 请求未就绪（耗时 {elapsed:.1f}s）：{exc}")
                if attempt < retries and not cancel_event.is_set() and container_probe is None:
                    container_probe = self._start_warmup_container_probe(script_id)

            if attempt < retries and not cancel_event.is_set():
                if self._sleep_fn is not None:
                    self._sleep_fn(2.0)
                else:
                    cancel_event.wait(timeout=2.0)
                if container_probe is not None and container_probe.done():
                    diagnostic = container_probe.result()
                    container_probe = None
                    if diagnostic and not cancel_event.is_set():
                        emit(diagnostic)

        if cancel_event.is_set():
            self._finalize_job(
                job_id,
                script_id=script_id,
                exclusive_for_script=exclusive_for_script,
                status="cancelled",
                exit_code=-1,
                error_code="cancelled",
                error_message="用户已取消预热任务",
                cleanup_paths=cleanup_paths,
            )
            return

        emit(f"[预热] 经过 {retries} 轮尝试仍未返回 HTTP 200，最后原因：{last_reason}")
        self._finalize_job(
            job_id,
            script_id=script_id,
            exclusive_for_script=exclusive_for_script,
            status="failed",
            exit_code=1,
            error_code="warmup_failed",
            error_message=f"预热超时未就绪（共尝试 {retries} 次）：{last_reason}",
            cleanup_paths=cleanup_paths,
        )

    def _finalize_job(
        self,
        job_id: int,
        *,
        script_id: int | None,
        exclusive_for_script: bool,
        status: str,
        exit_code: int | None,
        result_url: str = "",
        error_code: str = "",
        error_message: str = "",
        cleanup_paths: list[Path] | None = None,
    ) -> None:
        with self.connect_factory() as conn:
            conn.execute(
                """
                UPDATE comfy_deploy_jobs
                SET status=?,
                    exit_code=?,
                    result_url=CASE WHEN ?!='' THEN ? ELSE result_url END,
                    error_code=?,
                    error_message=?,
                    completed_at=CURRENT_TIMESTAMP,
                    updated_at=CURRENT_TIMESTAMP
                WHERE id=?
                """,
                (status, exit_code, result_url, result_url, error_code, error_message, job_id),
            )

        with self._state_lock:
            self._running_procs.pop(job_id, None)
            self._cancel_events.pop(job_id, None)
            if exclusive_for_script and script_id is not None and self._active_script_jobs.get(script_id) == job_id:
                self._active_script_jobs.pop(script_id, None)
            channel = self._job_channels.get(job_id)

        if channel is not None:
            channel.close()

        # 仅保留最近 64 个已关闭的内存通道，防止长时间运行内存增长（历史日志均可从磁盘回放）
        with self._state_lock:
            if len(self._job_channels) > 64:
                closed_ids = sorted(
                    jid for jid, ch in self._job_channels.items() if ch.is_closed
                )
                for stale_id in closed_ids[:-64]:
                    self._job_channels.pop(stale_id, None)

        for path in cleanup_paths or []:
            try:
                if path.is_file():
                    parent = path.parent
                    path.unlink(missing_ok=True)
                    if self.uploads_dir.resolve() in parent.resolve().parents:
                        shutil.rmtree(parent, ignore_errors=True)
            except OSError:
                pass

    def cancel_job(self, job_id: int) -> dict[str, Any]:
        """取消排队中或运行中的作业，并终止其底层子进程。"""
        job = self.get_job(job_id)
        if job is None:
            raise ComfyDeployServiceError("job_not_found", f"作业不存在（ID={job_id}）", 404)
        if job["is_terminal"]:
            raise ComfyDeployServiceError("job_finished", "该作业已结束，无需取消", 409)

        with self._state_lock:
            cancel_event = self._cancel_events.get(job_id)
            proc = self._running_procs.get(job_id)
        if cancel_event is not None:
            cancel_event.set()
        if proc is not None:
            _terminate_process(proc, grace_sec=1.5)
        return self.get_job(job_id) or job

    def get_job_channel(self, job_id: int) -> _JobLogChannel | None:
        with self._state_lock:
            return self._job_channels.get(job_id)

    # ------------------------------------------------------------------
    # 独立只读实时应用日志流（modal app logs <app_name> -f）
    # ------------------------------------------------------------------
    def open_app_log_stream(self, script_id: int) -> LiveAppLogSession:
        """打开脚本对应 Modal App 的实时只读日志流会话。"""
        row = self._get_script_row(script_id)
        app_name = str(row["app_name"] or "").strip()
        if not app_name:
            script_path = Path(str(row["file_path"]))
            if script_path.is_file():
                try:
                    source, _h, _m, _s = self._read_script_file(script_path)
                    app_name = str(parse_script(source)["scalars"].get("app_name") or "").strip()
                except (ComfyDeployServiceError, ComfyDeployParseError):
                    app_name = ""
        if not app_name:
            raise ComfyDeployServiceError("missing_app_name", "未解析到脚本的 Modal App 名称，无法订阅实时应用日志")

        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        cmd_list = [*cmd_prefix, "app", "logs", app_name, "-f"]
        def _unregister(target_proc: Any) -> None:
            with self._state_lock:
                self._live_log_procs.discard(target_proc)
                self._live_log_sessions.discard(session)

        with self._state_lock:
            if self._shutting_down:
                raise ComfyDeployServiceError("service_stopping", "部署服务正在关闭，请稍后重试", 503)
            try:
                proc = self._subprocess_popen(
                    cmd_list, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    text=True, encoding="utf-8", errors="replace", bufsize=1, env=env,
                    **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
                )
            except OSError as exc:
                raise ComfyDeployServiceError("modal_exec_failed", f"启动实时应用日志进程失败：{exc}", 503) from exc
            self._live_log_procs.add(proc)
            session = LiveAppLogSession(proc, app_name, _unregister)
            self._live_log_sessions.add(session)
        return session

    # ------------------------------------------------------------------
    # 只读云端状态与 Volume / Profile 管理
    # ------------------------------------------------------------------
    def get_billing(self, cycle: str = "this month") -> dict[str, Any]:
        if cycle not in ("this month", "last month"):
            raise ComfyDeployServiceError("invalid_cycle", "账单周期必须为 this month 或 last month", 400)
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        try:
            result = self._subprocess_run(
                [*cmd_prefix, "billing", "summary", "--for", cycle, "--json"],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                env=self.build_subprocess_env(config), timeout=25,
            )
        except subprocess.TimeoutExpired as exc:
            raise ComfyDeployServiceError("modal_timeout", "查询 Modal 账单超时", 504) from exc
        except OSError as exc:
            raise ComfyDeployServiceError("modal_exec_failed", f"启动 Modal CLI 失败：{exc}", 503) from exc
        if result.returncode != 0:
            message = strip_ansi(result.stderr or result.stdout or "").strip()
            raise ComfyDeployServiceError("modal_cli_failed", f"查询 Modal 账单失败：{message or result.returncode}", 502)
        try:
            raw = json.loads(strip_ansi(result.stdout or ""), parse_float=Decimal)
            if not isinstance(raw, dict):
                raise ValueError

            def amount(value: Any) -> Decimal:
                number = Decimal(str(value))
                if not number.is_finite() or not number.is_zero() and abs(number.adjusted()) > 100:
                    raise ValueError
                return number

            def amounts(value: Any) -> dict[str, Decimal]:
                if not isinstance(value, dict):
                    raise ValueError
                return {key: amount(item) for key, item in value.items()}

            metered = amount(raw["metered_cost"])
            billed = amount(raw["billed_cost"])
            adjustments = amounts(raw["adjustments"])
            breakdown = amounts(raw["metered_cost_breakdown"])
            credits = abs(adjustments.get("credits", Decimal(0)))
            limit = Decimal(str(config["monthly_credit_limit_usd"]))
            compute = sum((breakdown.get(key, Decimal(0)) for key in ("deployed_apps", "ephemeral_apps", "llm_tokens")), Decimal(0))
            return {
                "cycle": cycle,
                "metered_cost": float(metered), "billed_cost": float(billed),
                "credits_used": float(credits), "monthly_credit_limit_usd": float(limit),
                "estimated_remaining_credits": float(max(Decimal(0), limit - credits)),
                "compute_cost": float(compute), "storage_cost": float(breakdown.get("volumes", 0)),
                "free_storage_offset": float(abs(adjustments.get("free_storage", 0))),
                "network_egress_cost": float(breakdown.get("network_egress", 0)),
                "network_egress_offset": float(abs(adjustments.get("network_egress_allowance", 0))),
                "adjustments": {key: float(value) for key, value in adjustments.items()},
                "metered_cost_breakdown": {key: float(value) for key, value in breakdown.items()},
                "fetched_at": datetime.now().astimezone().isoformat(),
            }
        except (ValueError, TypeError, KeyError, InvalidOperation, OverflowError) as exc:
            raise ComfyDeployServiceError("invalid_billing", "Modal 账单返回了无法解析的金额或数据格式", 502) from exc

    def list_apps(self) -> list[dict[str, Any]]:
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        rows = self._run_modal_table_command(
            cmd_prefix,
            env,
            json_args=["app", "list", "--json"],
            plain_args=["app", "list"],
        )
        return [_normalize_app_row(row) for row in rows]

    def list_containers(self, *, app_id: str = "") -> list[dict[str, Any]]:
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        json_args = ["container", "list", "--json"]
        plain_args = ["container", "list"]
        if str(app_id or "").strip():
            clean_id = _validate_identifier(app_id, "App ID", "invalid_app_id")
            json_args.extend(["--app-id", clean_id])
            plain_args.extend(["--app-id", clean_id])
        rows = self._run_modal_table_command(cmd_prefix, env, json_args=json_args, plain_args=plain_args)
        return [_normalize_container_row(row) for row in rows]

    def list_volumes(self) -> list[dict[str, Any]]:
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        rows = self._run_modal_table_command(
            cmd_prefix,
            env,
            json_args=["volume", "list", "--json"],
            plain_args=["volume", "list"],
        )
        return [_normalize_volume_row(row) for row in rows]

    def list_volume_files(self, volume_name: str, remote_path: str = "/") -> list[dict[str, Any]]:
        clean_vol = _validate_identifier(volume_name, "Volume 名称", "invalid_volume_name")
        clean_path = _validate_remote_path(remote_path or "/", allow_root=True)
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        rows = self._run_modal_table_command(
            cmd_prefix,
            env,
            json_args=["volume", "ls", "--json", clean_vol, clean_path],
            plain_args=["volume", "ls", clean_vol, clean_path],
        )
        return [_normalize_volume_file_row(row, clean_path) for row in rows]

    def list_profiles(self) -> dict[str, Any]:
        env_info = self.inspect_environment()
        if not env_info["available"]:
            raise ComfyDeployServiceError("modal_unavailable", env_info["message"], 503)
        return {
            "current_profile": env_info["current_profile"],
            "profiles": env_info["profiles"],
        }

    def activate_profile(self, profile_name: str) -> dict[str, Any]:
        clean_name = _validate_identifier(profile_name, "Profile 名称", "invalid_profile_name")
        config = self.load_config()
        cmd_prefix, _disp, _src = self.resolve_modal_command(config)
        env = self.build_subprocess_env(config)
        try:
            res = self._subprocess_run(
                [*cmd_prefix, "profile", "activate", clean_name],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                timeout=15,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ComfyDeployServiceError("modal_exec_failed", f"切换 Profile 失败：{exc}", 503) from exc

        if res.returncode != 0:
            err_msg = strip_ansi((res.stderr or res.stdout or "").strip())
            raise ComfyDeployServiceError(
                "profile_activate_failed",
                f"切换 Profile 失败：{err_msg or f'退出码 {res.returncode}'}",
                400,
            )
        env_info = self.inspect_environment()
        return {
            "activated": clean_name,
            "current_profile": env_info["current_profile"] or clean_name,
            "profiles": env_info["profiles"],
            "message": f"已切换至 Modal Profile：{clean_name}",
        }


comfy_deploy_service = ComfyDeployService()
