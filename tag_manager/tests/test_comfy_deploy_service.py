from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import zipfile
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from tag_manager import app as app_module
from tag_manager import comfy_deploy_routes
from tag_manager import db
from tag_manager.comfy_deploy_service import (
    EXCLUSIVE_SCRIPT_ACTIONS,
    ComfyDeployService,
    ComfyDeployServiceError,
    extract_modal_urls,
    select_preferred_modal_url,
    _terminate_process,
)
from tag_manager.tests.test_comfy_deploy_parser import (
    DUAL_GROUP_FIXTURE_CRLF,
    SINGLE_GROUP_DICT_FIXTURE,
)
from tag_manager.update_service import GithubUpdateService, PROTECTED_ENTRIES, _is_protected


# 测试运行时拼接虚构主机名，不将任何可访问的部署链接固化进夹具。
MODAL_TEST_URL = "https://" + "example-demo--comfy-ui" + ".modal" + ".run"


def _fake_modal_url(subdomain: str) -> str:
    return "https://" + subdomain + ".example.modal" + ".run"


class _FakeCompletedProcess:
    def __init__(self, returncode: int = 0, stdout: str = "", stderr: str = "") -> None:
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class _FakeStream:
    """可受控逐行吐出日志并支持取消立即解除阻塞的模拟 stdout 管道。"""

    def __init__(self, lines: list[str], *, block_after: int | None = None) -> None:
        self._lines = list(lines)
        self._index = 0
        self._block_after = block_after
        self._release = threading.Event()
        self._closed = False

    def release(self) -> None:
        self._release.set()

    def readline(self) -> str:
        if self._closed:
            return ""
        if self._block_after is not None and self._index == self._block_after:
            self._release.wait(timeout=5.0)
            if self._closed:
                return ""
        if self._index >= len(self._lines):
            return ""
        line = self._lines[self._index]
        self._index += 1
        return line

    def close(self) -> None:
        self._closed = True
        self._release.set()


class _FakePopen:
    def __init__(
        self,
        lines: list[str],
        *,
        returncode: int = 0,
        block_after: int | None = None,
    ) -> None:
        self.stdout = _FakeStream(lines, block_after=block_after)
        self._returncode = returncode
        self._finished = threading.Event()
        self.terminated = False
        self.killed = False
        if block_after is None:
            self._finished.set()

    def poll(self):
        return self._returncode if self._finished.is_set() else None

    def terminate(self) -> None:
        self.terminated = True
        self._returncode = -15
        self._finished.set()
        self.stdout.close()

    def kill(self) -> None:
        self.killed = True
        self._returncode = -9
        self._finished.set()
        self.stdout.close()

    def wait(self, timeout: float | None = None) -> int:
        self._finished.wait(timeout=timeout)
        return self._returncode


class _FakeHttpResponse:
    def __init__(self, status: int = 200, body: bytes = b"ok") -> None:
        self.status = status
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _parse_sse_events(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    cur_event = ""
    cur_data: list[str] = []
    for line in raw_text.splitlines():
        if line.startswith("event:"):
            cur_event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            cur_data.append(line.split(":", 1)[1].strip())
        elif line == "":
            if cur_event and cur_data:
                events.append((cur_event, json.loads("\n".join(cur_data))))
            cur_event = ""
            cur_data = []
    if cur_event and cur_data:
        events.append((cur_event, json.loads("\n".join(cur_data))))
    return events


class ComfyDeployServiceAndRoutesTests(unittest.TestCase):
    def test_账单路由科学计数法额度切换与周期(self):
        payload = {
            "metered_cost": "22.63267387", "billed_cost": "0E-8",
            "adjustments": {"credits": "-10.83000000", "plan_cost": "0E-8",
                "reservation_adjustment": "-0E-8", "network_egress_allowance": "-0.00125889",
                "free_storage": "-11.80141498"},
            "metered_cost_breakdown": {"deployed_apps": "10.81562331", "llm_tokens": "0E-8",
                "volumes": "11.80141498", "ephemeral_apps": "0.01665022", "network_egress": "0.00125889"},
        }
        self.run_handler = lambda *_args: _FakeCompletedProcess(stdout=json.dumps(payload))
        with patch.object(comfy_deploy_routes, "comfy_deploy_service", self.service):
            client = TestClient(app_module.app)
            response = client.get("/api/comfy-deploy/billing")
            self.assertEqual(response.status_code, 200)
            bill = response.json()
            self.assertEqual(bill["billed_cost"], 0)
            self.assertEqual(bill["credits_used"], 10.83)
            self.assertEqual(bill["estimated_remaining_credits"], 19.17)
            self.assertEqual(bill["compute_cost"], 10.83227353)
            self.assertEqual(bill["storage_cost"], 11.80141498)
            self.assertEqual(bill["free_storage_offset"], 11.80141498)
            self.assertEqual(bill["network_egress_offset"], 0.00125889)
            self.assertEqual(bill["adjustments"]["plan_cost"], 0)
            self.assertTrue(bill["fetched_at"])
            self.assertEqual(self.run_calls[-1][0][-5:], ["billing", "summary", "--for", "this month", "--json"])
            for limit, remaining in ((100, 89.17), (12.5, 1.67), (0, 0), (100000, 99989.17)):
                saved = client.put("/api/comfy-deploy/config", json={"monthly_credit_limit_usd": limit})
                self.assertEqual(saved.status_code, 200)
                self.assertEqual(self.service.load_config()["monthly_credit_limit_usd"], limit)
                last = client.get("/api/comfy-deploy/billing", params={"cycle": "last month"})
                self.assertEqual(last.status_code, 200)
                self.assertEqual(last.json()["estimated_remaining_credits"], remaining)
                self.assertEqual(last.json()["cycle"], "last month")
            self.assertIn("last month", self.run_calls[-1][0])
            before = len(self.run_calls)
            self.assertEqual(client.get("/api/comfy-deploy/billing", params={"cycle": "invalid"}).status_code, 400)
            self.assertEqual(len(self.run_calls), before)

    def test_账单拒绝无效金额配置与CLI错误(self):
        for invalid in (True, -1, 100001, "NaN", "Infinity", None, "oops"):
            with self.subTest(limit=invalid), self.assertRaises(ComfyDeployServiceError):
                self.service.save_config({"monthly_credit_limit_usd": invalid})
        for output in ("not json", "[]", "{}", '{"metered_cost":"NaN","billed_cost":"0","adjustments":{},"metered_cost_breakdown":{}}'):
            self.run_handler = lambda *_args, value=output: _FakeCompletedProcess(stdout=value)
            with self.subTest(output=output), self.assertRaises(ComfyDeployServiceError) as caught:
                self.service.get_billing()
            self.assertEqual(caught.exception.code, "invalid_billing")
        self.run_handler = lambda *_args: _FakeCompletedProcess(1, stderr="billing unavailable")
        with self.assertRaises(ComfyDeployServiceError) as caught:
            self.service.get_billing()
        self.assertEqual(caught.exception.status_code, 502)
        for failure, code in ((subprocess.TimeoutExpired("modal", 25), "modal_timeout"), (OSError("missing"), "modal_exec_failed")):
            with patch.object(self.service, "_subprocess_run", side_effect=failure):
                with self.assertRaises(ComfyDeployServiceError) as caught:
                    self.service.get_billing()
                self.assertEqual(caught.exception.code, code)

    def test_非互斥作业调度失败不释放其他部署作业的锁(self):
        script = self.service.register_script(str(self.dual_script_path))
        proc = _FakePopen(["准备中\n"], block_after=0)
        self.popen_factory = lambda _cmd, _kw: proc
        running = self.service.create_script_job(script["id"], "deploy")

        def fail_submit(*_args):
            raise RuntimeError("模拟线程池已关闭")

        with patch.object(self.service, "_ensure_executor", return_value=SimpleNamespace(submit=fail_submit)):
            with self.assertRaises(ComfyDeployServiceError) as ctx:
                self.service.create_script_job(script["id"], "warmup", url="https://example.invalid")
        self.assertEqual(ctx.exception.code, "schedule_failed")
        self.assertEqual(self.service._active_script_jobs.get(script["id"]), running["id"])
        failed = self.service.list_jobs()[0]
        self.assertEqual(failed["status"], "failed")
        self.assertTrue(failed["completed_at"])
        with self.assertRaises(ComfyDeployServiceError):
            self.service.delete_script(script["id"])
        self.service.cancel_job(running["id"])
        self.service.shutdown()

    def test_Windows真实本地父子进程树均被回收(self):
        if os.name != "nt":
            self.skipTest("该测试验证 Windows 进程树回收")
        import ctypes
        from ctypes import wintypes

        code = "import subprocess,sys,time; p=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)']); print(p.pid,flush=True); time.sleep(60)"
        proc = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True, creationflags=subprocess.CREATE_NO_WINDOW)
        child_handle = None
        try:
            child_pid = int(proc.stdout.readline().strip())
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel.CloseHandle.argtypes = [wintypes.HANDLE]
            child_handle = kernel.OpenProcess(0x100000, False, child_pid)
            self.assertTrue(child_handle)
            _terminate_process(proc)
            self.assertIsNotNone(proc.poll())
            self.assertEqual(kernel.WaitForSingleObject(child_handle, 2000), 0)
        finally:
            _terminate_process(proc)
            proc.stdout.close()
            if child_handle:
                kernel.CloseHandle(child_handle)

    def test_磁盘日志和内存序号对Unicode及多行消息保持一致(self):
        script = self.service.register_script(str(self.dual_script_path))
        self.popen_factory = lambda _cmd, _kw: _FakePopen(["甲\u2028乙\n丙\n", "丁\r戊\n"])
        job = self.service.create_script_job(script["id"], "deploy")
        self._wait_job_terminal(job["id"])
        self.service.shutdown()
        entries, _closed = self.service.get_job_channel(job["id"]).read_after(0)
        self.assertEqual([line for _seq, line in entries], self.service.get_job_log_text(job["id"])["lines"])
        self.assertIn("甲\u2028乙", [line for _seq, line in entries])

    def test_进程读取异常仍回收进程并释放脚本互斥(self):
        script = self.service.register_script(str(self.dual_script_path))
        proc = _FakePopen([], block_after=0)

        def broken_readline():
            raise OSError("模拟管道读取失败")

        proc.stdout.readline = broken_readline
        self.popen_factory = lambda _cmd, _kw: proc
        job = self.service.create_script_job(script["id"], "deploy")
        self.assertEqual(self._wait_job_terminal(job["id"])["status"], "failed")
        self.service.shutdown()
        self.assertTrue(proc.terminated)
        self.assertFalse(self.service._running_procs)
        self.assertFalse(self.service._active_script_jobs)

    def test_关闭服务取消运行及排队作业并清理中转与日志会话(self):
        script = self.service.register_script(str(self.dual_script_path))
        self.service._executor = ThreadPoolExecutor(max_workers=1)
        proc = _FakePopen(["准备中\n"], block_after=0)
        self.popen_factory = lambda _cmd, _kw: proc
        job = self.service.create_script_job(script["id"], "deploy")
        deadline = time.monotonic() + 3
        while job["id"] not in self.service._running_procs and time.monotonic() < deadline:
            time.sleep(0.01)
        staged = self.service.uploads_dir / "待清理" / "model.bin"
        staged.parent.mkdir(parents=True)
        staged.write_bytes(b"model")
        queued = self.service.create_volume_put_job(volume_name="demo-cache", local_path=str(staged), cleanup_local_after=True)
        session = self.service.open_app_log_stream(script["id"])
        self.service.shutdown()
        self.assertEqual(self.service.get_job(job["id"])["status"], "cancelled")
        self.assertEqual(self.service.get_job(queued["id"])["status"], "cancelled")
        self.assertFalse(staged.exists())
        self.assertFalse(self.service._cancel_events)
        self.assertFalse(self.service._active_script_jobs)
        self.assertFalse(self.service._live_log_sessions)
        self.assertFalse(session._reader_thread.is_alive())
        with self.assertRaises(ComfyDeployServiceError) as ctx:
            self.service.create_script_job(script["id"], "deploy")
        self.assertEqual(ctx.exception.code, "service_stopping")
        with self.assertRaises(ComfyDeployServiceError):
            self.service.open_app_log_stream(script["id"])

    def test_SSE环缓冲溢出磁盘补齐及LastEventID断点续传(self):
        script = self.service.register_script(str(self.dual_script_path))
        self.popen_factory = lambda _cmd, _kw: _FakePopen([f"第{i}行\n" for i in range(2100)])
        job = self.service.create_script_job(script["id"], "deploy")
        self._wait_job_terminal(job["id"])
        self.service.shutdown()
        channel = self.service.get_job_channel(job["id"])
        self.assertLessEqual(len(channel._entries), 2000)
        all_lines = self.service.get_job_log_text(job["id"])["lines"]
        with patch.object(comfy_deploy_routes, "comfy_deploy_service", self.service):
            client = TestClient(app_module.app)
            for memory in (True, False):
                if not memory:
                    self.service._job_channels.clear()
                response = client.get(f"/api/comfy-deploy/jobs/{job['id']}/stream", headers={"Last-Event-ID": "7"})
                events = _parse_sse_events(response.text)
                logs = [data for event, data in events if event == "log"]
                self.assertEqual([p["seq"] for p in logs], list(range(8, len(all_lines) + 1)))
                self.assertEqual([p["line"] for p in logs], all_lines[7:])
                self.assertIn("id: 8\n", response.text)
                self.assertEqual(events[-1][0], "done")

    def test_保存构造期间发生外部改动拒绝原子替换(self):
        script = self.service.register_script(str(self.dual_script_path))
        detail = self.service.get_script_source(script["id"])
        original_backup = self.service._create_backup
        changed = detail["source"] + "\r\n# 外部写入不得被覆盖\r\n"

        def concurrent_backup(*args):
            result = original_backup(*args)
            self.dual_script_path.write_bytes(changed.encode("utf-8"))
            return result

        with patch.object(self.service, "_create_backup", side_effect=concurrent_backup):
            with self.assertRaises(ComfyDeployServiceError) as ctx:
                self.service.save_visual_update(script["id"], {"scalars": {"gpu_type": "H100"}}, expected_hash=detail["file_hash"])
        self.assertEqual(ctx.exception.code, "conflict")
        self.assertEqual(self.dual_script_path.read_bytes(), changed.encode("utf-8"))
        self.assertFalse(list(self.dual_script_path.parent.glob("*.tmp")))

    def test_零退出码非结构化输出回退文本且不支持的强制下载不启动(self):
        def run_handler(cmd, _kwargs):
            if "--json" in cmd:
                return _FakeCompletedProcess(0, stdout="当前版本不输出 JSON")
            return _FakeCompletedProcess(0, stdout="Name  Created\ndemo-cache  today\n")

        self.run_handler = run_handler
        self.assertEqual(self.service.list_volumes()[0]["name"], "demo-cache")
        self.dual_script_path.write_bytes(DUAL_GROUP_FIXTURE_CRLF.replace("force_download: bool = False", "").encode("utf-8"))
        script = self.service.register_script(str(self.dual_script_path))
        with self.assertRaises(ComfyDeployServiceError) as ctx:
            self.service.create_script_job(script["id"], "run_download", force_download=True)
        self.assertEqual(ctx.exception.code, "force_download_unsupported")
        self.assertFalse(self.popen_calls)

    def test_Volume返回完整相对路径时不重复拼接目录(self):
        for filename in ("models/loras/demo.bin", "/models/loras/demo.bin", "demo.bin"):
            self.run_handler = lambda _cmd, _kw: _FakeCompletedProcess(0, stdout=json.dumps([{"Filename": filename, "Type": "file"}]))
            row = self.service.list_volume_files("demo-cache", "/models/loras")[0]
            self.assertEqual(row["path"], "/models/loras/demo.bin")
            self.assertEqual(row["filename"], "demo.bin")

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.db_path = self.root / "test_comfy_deploy.sqlite3"
        self.storage_root = self.root / "comfy_deploy"
        self.config_path = self.root / "comfy_deploy_config.json"
        self.manga_config_path = self.root / "manga_config.json"
        self.parent_dir = self.root / "parent_workspace"
        self.parent_dir.mkdir(parents=True, exist_ok=True)

        # 预置父目录候选脚本（脱敏夹具）
        self.dual_script_path = self.parent_dir / "comfyapp.py"
        self.dual_script_path.write_bytes(DUAL_GROUP_FIXTURE_CRLF.encode("utf-8"))
        self.shared_script_path = self.parent_dir / "comfyapp_shared.py"
        self.shared_script_path.write_bytes(SINGLE_GROUP_DICT_FIXTURE.encode("utf-8"))

        # 写入漫画配置验证代理默认继承
        self.manga_config_path.write_text(
            json.dumps({"proxy": "http://127.0.0.1:10809"}, ensure_ascii=False),
            encoding="utf-8",
        )

        # 初始化独立测试数据库
        with patch.object(db, "DB_PATH", self.db_path):
            db.init_db()

        self.run_calls: list[tuple[list[str], dict]] = []
        self.popen_calls: list[tuple[list[str], dict]] = []
        self.popen_factory = None
        self.run_handler = None
        self.http_calls: list[tuple[str, str, float]] = []
        self.http_outcomes: list[object] = []

        self.service = self._build_service()

    def tearDown(self) -> None:
        self.service.shutdown()
        self.temp_dir.cleanup()

    @contextmanager
    def _connect_db(self):
        with patch.object(db, "DB_PATH", self.db_path):
            with db.connect() as conn:
                yield conn

    def _mock_run(self, cmd: list[str], **kwargs):
        self.run_calls.append((list(cmd), dict(kwargs)))
        if self.run_handler is not None:
            return self.run_handler(cmd, kwargs)
        if "--version" in cmd:
            return _FakeCompletedProcess(0, stdout="modal client version: 1.5.3\n")
        if cmd[1:3] == ["profile", "current"]:
            return _FakeCompletedProcess(0, stdout="default-workspace\n")
        if cmd[1:3] == ["profile", "list"]:
            if "--json" in cmd:
                return _FakeCompletedProcess(
                    0,
                    stdout=json.dumps(
                        [
                            {"Profile": "default-workspace", "Active": True, "Workspace": "demo-ws"},
                            {"Profile": "backup-workspace", "Active": False, "Workspace": "demo-ws-2"},
                        ]
                    ),
                )
        if cmd[1:3] == ["profile", "activate"]:
            return _FakeCompletedProcess(0, stdout="Activated profile\n")
        if cmd[1:3] == ["app", "list"]:
            return _FakeCompletedProcess(
                0,
                stdout=json.dumps(
                    [
                        {
                            "App ID": "ap-demo001",
                            "Description": "demo-comfyapp",
                            "State": "deployed",
                            "Tasks": 1,
                            "Created at": "2026-11-29 10:00:00",
                        }
                    ]
                ),
            )
        if cmd[1:3] == ["container", "list"]:
            return _FakeCompletedProcess(
                0,
                stdout=json.dumps(
                    [
                        {
                            "Container ID": "ta-demo001",
                            "App ID": "ap-demo001",
                            "App Name": "demo-comfyapp",
                            "State": "running",
                            "Start Time": "2026-11-29 10:05:00",
                        }
                    ]
                ),
            )
        if cmd[1:3] == ["volume", "list"]:
            return _FakeCompletedProcess(
                0,
                stdout=json.dumps([{"Name": "demo-hf-cache", "Created at": "2026-11-01"}]),
            )
        if cmd[1:3] == ["volume", "ls"]:
            return _FakeCompletedProcess(
                0,
                stdout=json.dumps(
                    [
                        {"Filename": "models/demo_ckpt.safetensors", "Type": "file", "Size": "6.5 GB"},
                        {"Filename": "models/loras", "Type": "dir", "Size": "-"},
                    ]
                ),
            )
        return _FakeCompletedProcess(0, stdout="[]")

    def _mock_popen(self, cmd: list[str], **kwargs):
        self.popen_calls.append((list(cmd), dict(kwargs)))
        if self.popen_factory is not None:
            return self.popen_factory(cmd, kwargs)
        if "deploy" in cmd:
            return _FakePopen(
                [
                    "✓ Initialized. View run at https://modal.com/apps/demo/main/deployed/demo-comfyapp\n",
                    f"✓ Created web function ComfyUI.ui => {MODAL_TEST_URL}\n",
                    "✓ App deployed!\n",
                ],
                returncode=0,
            )
        return _FakePopen(["完成输出\n"], returncode=0)

    def _mock_http_opener_factory(self, proxy: str):
        parent = self

        class _Opener:
            def open(self, req, timeout=60):
                parent.http_calls.append((proxy, req.full_url, timeout))
                if not parent.http_outcomes:
                    return _FakeHttpResponse(200)
                outcome = parent.http_outcomes.pop(0)
                if isinstance(outcome, BaseException):
                    raise outcome
                return outcome

        return _Opener()

    def _build_service(self, *, which_fn=None) -> ComfyDeployService:
        return ComfyDeployService(
            storage_root=self.storage_root,
            config_path=self.config_path,
            manga_config_path=self.manga_config_path,
            discovery_parent_dir=self.parent_dir,
            connect_factory=self._connect_db,
            which_fn=which_fn or (lambda name: "/mock/bin/modal.exe" if name == "modal" else None),
            subprocess_run=self._mock_run,
            subprocess_popen=self._mock_popen,
            http_opener_factory=self._mock_http_opener_factory,
            sleep_fn=lambda _sec: None,
        )

    def _wait_job_terminal(self, job_id: int, timeout: float = 5.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            job = self.service.get_job(job_id)
            if job and job["is_terminal"]:
                return job
            time.sleep(0.02)
        self.fail(f"作业 #{job_id} 在 {timeout}s 内未进入终态")

    def test_配置继承漫画代理与保存校验(self):
        cfg = self.service.load_config()
        self.assertEqual(cfg["proxy"], "http://127.0.0.1:10809")
        self.assertEqual(cfg["warmup_timeout_sec"], 60)
        self.assertEqual(cfg["warmup_retries"], 6)
        self.assertEqual(cfg["max_backups_per_script"], 30)

        saved = self.service.save_config(
            {
                "proxy": "http://127.0.0.1:7890",
                "warmup_timeout_sec": 45,
                "warmup_retries": 4,
                "max_backups_per_script": 12,
            }
        )
        self.assertEqual(saved["proxy"], "http://127.0.0.1:7890")
        self.assertEqual(self.service.load_config()["max_backups_per_script"], 12)

        with self.assertRaises(ComfyDeployServiceError):
            self.service.save_config({"warmup_retries": 999})

    def test_Modal命令三级探测与表格回退解析(self):
        # 1) PATH 探测 + UTF-8 与代理环境注入
        env_info = self.service.inspect_environment()
        self.assertTrue(env_info["available"])
        self.assertEqual(env_info["modal_source"], "path")
        self.assertEqual(env_info["modal_version"], "1.5.3")
        self.assertEqual(env_info["current_profile"], "default-workspace")
        self.assertEqual(len(env_info["profiles"]), 2)
        last_env = self.run_calls[0][1]["env"]
        self.assertEqual(last_env["PYTHONUTF8"], "1")
        self.assertEqual(last_env["PYTHONIOENCODING"], "utf-8")
        self.assertEqual(last_env["HTTP_PROXY"], "http://127.0.0.1:10809")

        # 2) 配置 modal_bin 最高优先级
        fake_bin = self.root / "custom_modal.exe"
        fake_bin.write_bytes(b"mock")
        self.service.save_config({"modal_bin": str(fake_bin)})
        cmd_prefix, _disp, source = self.service.resolve_modal_command()
        self.assertEqual(source, "config")
        self.assertEqual(cmd_prefix, [str(fake_bin.resolve())])

        # 3) PATH 缺失时回退 python -m modal
        fallback_service = self._build_service(which_fn=lambda _name: None)
        try:
            fallback_service.save_config({"modal_bin": ""})
            cmd_prefix, _disp, source = fallback_service.resolve_modal_command()
            self.assertEqual(source, "python_module")
            self.assertEqual(cmd_prefix[1:], ["-m", "modal"])
        finally:
            fallback_service.shutdown()

        # 4) 不支持 --json 时自动回退 Unicode 框线表格解析
        self.service.save_config({"modal_bin": ""})

        def _legacy_table_handler(cmd, _kwargs):
            if "--json" in cmd:
                return _FakeCompletedProcess(2, stderr="Error: No such option: --json")
            table = (
                "┏━━━━━━━━━━━┳━━━━━━━━━━━━━━━┳━━━━━━━━━━┳━━━━━━━┓\n"
                "┃ App ID    ┃ Description   ┃ State    ┃ Tasks ┃\n"
                "┡━━━━━━━━━━━╇━━━━━━━━━━━━━━━╇━━━━━━━━━━╇━━━━━━━┩\n"
                "│ ap-old01  │ legacy-comfy  │ deployed │ 2     │\n"
                "└───────────┴───────────────┴──────────┴───────┘\n"
            )
            return _FakeCompletedProcess(0, stdout=table)

        self.run_handler = _legacy_table_handler
        apps = self.service.list_apps()
        self.assertEqual(len(apps), 1)
        self.assertEqual(apps[0]["app_id"], "ap-old01")
        self.assertEqual(apps[0]["name"], "legacy-comfy")
        self.assertEqual(apps[0]["state"], "deployed")

    def test_候选发现登记模板新建与删除不删原文件(self):
        candidates = self.service.discover_candidate_scripts()
        self.assertEqual([c["filename"] for c in candidates], ["comfyapp.py", "comfyapp_shared.py"])
        self.assertFalse(candidates[0]["registered"])

        reg = self.service.register_script(str(self.dual_script_path), name="双分组生产脚本")
        self.assertEqual(reg["app_name"], "demo-comfyapp")
        self.assertEqual(reg["volume_name"], "demo-hf-cache")
        self.assertEqual(reg["gpu_type"], "L4")

        # 重复路径拒绝登记
        with self.assertRaises(ComfyDeployServiceError) as ctx_dup:
            self.service.register_script(str(self.dual_script_path))
        self.assertEqual(ctx_dup.exception.status_code, 409)

        # 再次发现应标记已登记
        candidates_after = self.service.discover_candidate_scripts()
        self.assertTrue(candidates_after[0]["registered"])
        self.assertEqual(candidates_after[0]["script_id"], reg["id"])

        # 从公开模板新建受管脚本
        created = self.service.create_script_from_template(
            name="公开模板测试",
            filename="template_demo.py",
            app_name="template-demo-app",
            volume_name="template-demo-vol",
            gpu_type="L40S",
        )
        self.assertTrue(created["is_managed"])
        self.assertTrue(Path(created["file_path"]).is_file())

        # 删除外部台账绝不删除原文件
        self.service.delete_script(reg["id"])
        self.assertTrue(self.dual_script_path.is_file())

    def test_乐观锁冲突语法拦截备份滚动与一键回滚(self):
        self.service.save_config({"max_backups_per_script": 2})
        reg = self.service.register_script(str(self.dual_script_path))
        script_id = reg["id"]
        detail = self.service.get_script_parsed(script_id)
        initial_hash = detail["file_hash"]

        # 1) 语法错误源码必须拦截且不写入文件、不生成脏备份
        with self.assertRaises(ComfyDeployServiceError) as ctx_syntax:
            self.service.save_raw_source(script_id, "def bad(:\n", expected_hash=initial_hash)
        self.assertEqual(ctx_syntax.exception.code, "syntax_error")
        self.assertEqual(len(self.service.list_backups(script_id)), 0)

        # 2) 连续修改 3 次，验证仅保留最近 2 份滚动备份
        res1 = self.service.save_visual_update(
            script_id, {"scalars": {"gpu_type": "A100"}}, expected_hash=initial_hash
        )
        res2 = self.service.save_visual_update(
            script_id, {"scalars": {"gpu_type": "L40S"}}, expected_hash=res1["file_hash"]
        )
        res3 = self.service.save_visual_update(
            script_id, {"scalars": {"gpu_type": "H100"}}, expected_hash=res2["file_hash"]
        )
        self.assertEqual(res3["parsed"]["scalars"]["gpu_type"], "H100")
        backups = self.service.list_backups(script_id)
        self.assertEqual(len(backups), 2)

        # 3) 乐观锁冲突（传入过期 hash）应返回 409 并附带最新 current_hash
        with self.assertRaises(ComfyDeployServiceError) as ctx_conflict:
            self.service.save_visual_update(
                script_id, {"scalars": {"gpu_type": "L4"}}, expected_hash=initial_hash
            )
        self.assertEqual(ctx_conflict.exception.status_code, 409)
        self.assertEqual(ctx_conflict.exception.code, "conflict")
        self.assertEqual(ctx_conflict.exception.details["current_hash"], res3["file_hash"])

        # 4) 查看备份 Diff 并执行回滚（回滚前会先备份当前 H100 版本）
        target_backup = backups[0]["backup_id"]
        diff_info = self.service.diff_backup(script_id, target_backup)
        self.assertTrue(diff_info["has_changes"])
        self.assertIn("H100", diff_info["diff"])

        rb = self.service.rollback_backup(script_id, target_backup, expected_hash=res3["file_hash"])
        self.assertEqual(rb["parsed"]["scalars"]["gpu_type"], "L40S")
        self.assertIsNotNone(rb["pre_rollback_backup"])

    def test_部署全动作URL提取强制重建互斥取消与重启中断恢复(self):
        dual = self.service.register_script(str(self.dual_script_path))
        shared = self.service.register_script(str(self.shared_script_path))

        # 1) deploy 自动提取 *.modal.run 并回写脚本 last_deploy_url
        deploy_job = self.service.create_script_job(dual["id"], "deploy")
        done = self._wait_job_terminal(deploy_job["id"])
        self.assertEqual(done["status"], "succeeded")
        self.assertEqual(done["result_url"], MODAL_TEST_URL)
        refreshed = self.service.get_script(dual["id"])
        self.assertEqual(refreshed["last_deploy_url"], MODAL_TEST_URL)
        logs = self.service.get_job_log_text(deploy_job["id"])
        self.assertIn(MODAL_TEST_URL, logs["text"])

        # 2) deploy_force 必须注入 MODAL_FORCE_BUILD=1
        self.popen_calls.clear()
        force_job = self.service.create_script_job(dual["id"], "deploy_force")
        self._wait_job_terminal(force_job["id"])
        self.assertEqual(self.popen_calls[-1][1]["env"].get("MODAL_FORCE_BUILD"), "1")

        # 3) run_download 对有函数的脚本成功执行，对无 run_download 的脚本拦截
        dl_job = self.service.create_script_job(dual["id"], "run_download", force_download=True)
        self._wait_job_terminal(dl_job["id"])
        self.assertIn("--force-download", self.popen_calls[-1][0])

        with self.assertRaises(ComfyDeployServiceError) as ctx_no_dl:
            self.service.create_script_job(shared["id"], "run_download")
        self.assertEqual(ctx_no_dl.exception.code, "run_download_missing")

        # 4) stop 必须传 -y 避免交互确认卡死
        stop_job = self.service.create_script_job(dual["id"], "stop")
        self._wait_job_terminal(stop_job["id"])
        self.assertEqual(self.popen_calls[-1][0][-4:], ["app", "stop", "-y", "demo-comfyapp"])

        # 5) 并发互斥与作业取消
        blocking_proc = _FakePopen(["开始构建...\n", "继续执行...\n"], block_after=1)
        self.popen_factory = lambda _cmd, _kw: blocking_proc
        running_job = self.service.create_script_job(dual["id"], "deploy")

        # 同一脚本同时不能发起第二个 deploy，也不能保存配置
        with self.assertRaises(ComfyDeployServiceError) as ctx_busy_job:
            self.service.create_script_job(dual["id"], "deploy")
        self.assertEqual(ctx_busy_job.exception.status_code, 409)
        with self.assertRaises(ComfyDeployServiceError) as ctx_busy_save:
            self.service.save_visual_update(dual["id"], {"scalars": {"gpu_type": "H100"}})
        self.assertEqual(ctx_busy_save.exception.status_code, 409)

        # 取消运行中的作业
        self.service.cancel_job(running_job["id"])
        cancelled = self._wait_job_terminal(running_job["id"])
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertTrue(blocking_proc.terminated)

        # 6) startup() 遗留 running/queued 作业标记为 interrupted
        with self._connect_db() as conn:
            conn.execute(
                "INSERT INTO comfy_deploy_jobs (script_id, action, status) VALUES (?, 'deploy', 'running')",
                (dual["id"],),
            )
            conn.execute(
                "INSERT INTO comfy_deploy_jobs (script_id, action, status) VALUES (?, 'stop', 'queued')",
                (dual["id"],),
            )
        recovered = self.service.startup()
        self.assertEqual(recovered, 2)
        jobs = self.service.list_jobs(script_id=dual["id"])
        interrupted_jobs = [j for j in jobs if j["status"] == "interrupted"]
        self.assertEqual(len(interrupted_jobs), 2)

    def test_冷启动预热代理透传分段重试与失败处理(self):
        dual = self.service.register_script(str(self.dual_script_path))
        self.service.save_config({"warmup_timeout_sec": 30, "warmup_retries": 4})

        # 前两次 503 + 超时，第三次 200 成功
        self.http_outcomes = [
            urllib.error.HTTPError(
                MODAL_TEST_URL, 503, "Cold Start", {}, io.BytesIO(b"cold start")
            ),
            TimeoutError("timed out"),
            _FakeHttpResponse(200),
        ]
        job = self.service.create_script_job(
            dual["id"], "warmup", url=MODAL_TEST_URL
        )
        done = self._wait_job_terminal(job["id"])
        self.assertEqual(done["status"], "succeeded")
        self.assertEqual(len(self.http_calls), 3)
        self.assertEqual(self.http_calls[0][0], "http://127.0.0.1:10809")
        self.assertEqual(self.http_calls[0][2], 30)

        # 全部失败进入 failed
        self.http_calls.clear()
        self.service.save_config({"warmup_retries": 2})
        self.http_outcomes = [TimeoutError("timeout 1"), TimeoutError("timeout 2")]
        fail_job = self.service.create_script_job(
            dual["id"], "warmup", url=MODAL_TEST_URL
        )
        failed = self._wait_job_terminal(fail_job["id"])
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["error_code"], "warmup_failed")

    def test_路由全链路SSE日志流断连清理与Volume上传删除(self):
        with patch.object(comfy_deploy_routes, "comfy_deploy_service", self.service):
            client = TestClient(app_module.app)

            # 1) 页面路由与环境接口
            resp_reg = client.post(
                "/api/comfy-deploy/scripts/register",
                json={"file_path": str(self.dual_script_path), "name": "路由联调脚本"},
            )
            self.assertEqual(resp_reg.status_code, 201)
            script_id = resp_reg.json()["script"]["id"]

            resp_page = client.get("/comfy-deploy")
            self.assertEqual(resp_page.status_code, 200)
            self.assertIn("路由联调脚本", resp_page.text)

            resp_env = client.get("/api/comfy-deploy/env")
            self.assertEqual(resp_env.status_code, 200)
            self.assertTrue(resp_env.json()["available"])

            # 2) 可视化 Diff 预览与保存
            parsed_resp = client.get(f"/api/comfy-deploy/scripts/{script_id}/parsed")
            self.assertEqual(parsed_resp.status_code, 200)
            file_hash = parsed_resp.json()["file_hash"]

            diff_resp = client.post(
                f"/api/comfy-deploy/scripts/{script_id}/preview-diff",
                json={"updates": {"scalars": {"gpu_type": "H100"}}},
            )
            self.assertEqual(diff_resp.status_code, 200)
            self.assertTrue(diff_resp.json()["has_changes"])

            save_resp = client.post(
                f"/api/comfy-deploy/scripts/{script_id}/save-visual",
                json={"updates": {"scalars": {"gpu_type": "H100"}}, "expected_hash": file_hash},
            )
            self.assertEqual(save_resp.status_code, 200)
            self.assertTrue(save_resp.json()["changed"])

            # 3) 作业 SSE 流 + 历史磁盘日志回放
            job_resp = client.post(
                f"/api/comfy-deploy/scripts/{script_id}/jobs",
                json={"action": "deploy"},
            )
            self.assertEqual(job_resp.status_code, 202)
            job_id = job_resp.json()["job"]["id"]
            self._wait_job_terminal(job_id)

            sse_resp = client.get(f"/api/comfy-deploy/jobs/{job_id}/stream")
            self.assertEqual(sse_resp.status_code, 200)
            events = _parse_sse_events(sse_resp.text)
            event_names = [name for name, _ in events]
            self.assertIn("status", event_names)
            self.assertIn("log", event_names)
            self.assertEqual(event_names[-1], "done")

            # 清空内存通道模拟重启后回放磁盘历史日志
            self.service._job_channels.pop(job_id, None)
            replay_resp = client.get(f"/api/comfy-deploy/jobs/{job_id}/stream")
            replay_events = _parse_sse_events(replay_resp.text)
            self.assertTrue(any(name == "log" for name, _ in replay_events))
            self.assertEqual(replay_events[-1][0], "done")

            # 4) 实时应用日志流与断连后子进程清理（绝不泄漏）
            live_proc = _FakePopen(["容器启动中...\n", "ComfyUI 端口已就绪\n"], returncode=0)
            self.popen_factory = lambda _cmd, _kw: live_proc
            app_log_resp = client.get(f"/api/comfy-deploy/scripts/{script_id}/app-logs/stream")
            self.assertEqual(app_log_resp.status_code, 200)
            app_events = _parse_sse_events(app_log_resp.text)
            self.assertEqual(app_events[0][0], "ready")
            self.assertTrue(any("ComfyUI 端口已就绪" in payload.get("line", "") for _, payload in app_events))
            self.assertEqual(len(self.service._live_log_procs), 0)

            # 模拟客户端在流持续阻塞期间提前断开，验证 finally 主动终止子进程
            hanging_proc = _FakePopen(["第1行实时日志\n", "永不抵达的第2行\n"], block_after=1)
            self.popen_factory = lambda _cmd, _kw: hanging_proc
            session = self.service.open_app_log_stream(script_id)
            self.assertEqual(len(self.service._live_log_procs), 1)
            state, line = session.next_line(timeout=1.0)
            self.assertEqual((state, line), ("line", "第1行实时日志"))
            session.close()
            self.assertTrue(hanging_proc.terminated)
            self.assertEqual(len(self.service._live_log_procs), 0)

            # 5) Apps / Containers / Volumes / Volume 文件 / 上传 / 删除 / Profile
            self.popen_factory = None
            self.assertEqual(client.get("/api/comfy-deploy/apps").json()["apps"][0]["app_id"], "ap-demo001")
            self.assertEqual(
                client.get("/api/comfy-deploy/containers").json()["containers"][0]["container_id"],
                "ta-demo001",
            )
            self.assertEqual(client.get("/api/comfy-deploy/volumes").json()["volumes"][0]["name"], "demo-hf-cache")
            vol_files = client.get("/api/comfy-deploy/volumes/demo-hf-cache/files", params={"path": "/models"}).json()
            self.assertEqual(len(vol_files["files"]), 2)

            # 本地路径直传
            local_asset = self.root / "local_lora.safetensors"
            local_asset.write_bytes(b"fake-weights-bytes")
            put_resp = client.post(
                "/api/comfy-deploy/volumes/demo-hf-cache/put",
                json={"local_path": str(local_asset), "remote_path": "/models/loras/"},
            )
            self.assertEqual(put_resp.status_code, 202)
            self._wait_job_terminal(put_resp.json()["job"]["id"])

            # Web Multipart 流式上传并自动清理中转文件
            up_resp = client.post(
                "/api/comfy-deploy/volumes/demo-hf-cache/upload",
                data={"remote_path": "/models/loras/", "force": "true"},
                files={"file": ("uploaded_lora.safetensors", io.BytesIO(b"upload-content"), "application/octet-stream")},
            )
            self.assertEqual(up_resp.status_code, 202)
            self._wait_job_terminal(up_resp.json()["job"]["id"])
            remaining_uploads = list(self.service.uploads_dir.rglob("uploaded_lora.safetensors"))
            self.assertEqual(remaining_uploads, [])

            # 删除根目录必须拦截，普通子路径允许执行
            bad_rm = client.post(
                "/api/comfy-deploy/volumes/demo-hf-cache/rm",
                json={"remote_path": "/"},
            )
            self.assertEqual(bad_rm.status_code, 400)
            ok_rm = client.post(
                "/api/comfy-deploy/volumes/demo-hf-cache/rm",
                json={"remote_path": "/models/loras/old.safetensors", "recursive": False},
            )
            self.assertEqual(ok_rm.status_code, 202)
            self._wait_job_terminal(ok_rm.json()["job"]["id"])

            # Profile 列表与切换
            self.assertEqual(client.get("/api/comfy-deploy/profiles").json()["current_profile"], "default-workspace")
            act_resp = client.post("/api/comfy-deploy/profiles/activate", json={"profile": "backup-workspace"})
            self.assertEqual(act_resp.status_code, 200)
            self.assertEqual(act_resp.json()["activated"], "backup-workspace")

    def test_应用更新保护黑名单保留部署目录与配置文件(self):
        self.assertIn("comfy_deploy", PROTECTED_ENTRIES)
        self.assertIn("comfy_deploy_config.json", PROTECTED_ENTRIES)
        self.assertTrue(_is_protected(Path("COMFY_DEPLOY/backups/mine.py")))
        self.assertTrue(_is_protected(Path("COMFY_DEPLOY_CONFIG.JSON")))

        install_dir = self.root / "fake_install"
        install_dir.mkdir()
        user_script = install_dir / "comfy_deploy" / "scripts" / "mine.py"
        user_script.parent.mkdir(parents=True, exist_ok=True)
        user_script.write_text("# 用户受管脚本", encoding="utf-8")
        user_cfg = install_dir / "comfy_deploy_config.json"
        user_cfg.write_text('{"proxy": "http://127.0.0.1:10809"}', encoding="utf-8")
        code_file = install_dir / "app.py"
        code_file.write_text("# old", encoding="utf-8")

        def _fake_download(_url: str, dest: Path, _timeout: int) -> Path:
            with zipfile.ZipFile(dest, "w") as zf:
                zf.writestr("night-wardrobe-master/tag_manager/app.py", "# new")
                zf.writestr("night-wardrobe-master/tag_manager/comfy_deploy/scripts/mine.py", "# overwritten")
                zf.writestr("night-wardrobe-master/tag_manager/comfy_deploy_config.json", '{"proxy": ""}')
            return dest

        updater = GithubUpdateService(
            base_dir=install_dir,
            current_version="1.28.0",
            download_zip=_fake_download,
        )
        result = updater.apply()
        self.assertEqual(result["updated_files"], ["app.py"])
        self.assertEqual(code_file.read_text(encoding="utf-8"), "# new")
        self.assertEqual(user_script.read_text(encoding="utf-8"), "# 用户受管脚本")
        self.assertEqual(user_cfg.read_text(encoding="utf-8"), '{"proxy": "http://127.0.0.1:10809"}')

    def test_Modal链接正则提取(self):
        sample = f"\x1b[32m✓ Created web function => {MODAL_TEST_URL}.\x1b[0m"
        self.assertEqual(extract_modal_urls(sample), [MODAL_TEST_URL])

    def test_Modal多端点优选WebUI链接(self):
        ui_url = _fake_modal_url("demo--app-comfyui-ui")
        gen_url = _fake_modal_url("demo--app-comfyui-generate")
        web_url = "HTTPS://" + "Demo--App-Web" + ".Example.Modal" + ".Run"
        plain_url = _fake_modal_url("demo--app-entry")
        api_url = _fake_modal_url("demo--app-api")
        predict_url = _fake_modal_url("demo--app-predict")
        webhook_url = _fake_modal_url("demo--app-webhook")

        # 同时出现 -ui 与 -generate 时，无论先后顺序均选 -ui
        self.assertEqual(select_preferred_modal_url([ui_url, gen_url]), ui_url)
        self.assertEqual(select_preferred_modal_url([gen_url, ui_url]), ui_url)

        # 忽略大小写匹配 -web.
        self.assertEqual(select_preferred_modal_url([gen_url, web_url]), web_url)

        # 优先级 2：排除 -generate / -api / -predict / -webhook 后选择第一个普通端点
        self.assertEqual(
            select_preferred_modal_url([gen_url, api_url, predict_url, webhook_url, plain_url]),
            plain_url,
        )

        # 单端点与全部为非 UI 端点时的回退及空列表处理
        self.assertEqual(select_preferred_modal_url([ui_url]), ui_url)
        self.assertEqual(select_preferred_modal_url([gen_url]), gen_url)
        self.assertEqual(select_preferred_modal_url([]), "")

    def test_部署日志先输出UI后输出Generate仍回写WebUI地址(self):
        ui_url = _fake_modal_url("demo--app-comfyui-ui")
        gen_url = _fake_modal_url("demo--app-comfyui-generate")
        dual = self.service.register_script(str(self.dual_script_path))

        self.popen_factory = lambda _cmd, _kw: _FakePopen(
            [
                "✓ Initialized. View run at https://modal.com/apps/demo/main/deployed/demo-comfyapp\n",
                f"✓ Created web function ComfyUI.ui => {ui_url}\n",
                f"✓ Created web function ComfyUI.generate => {gen_url}\n",
                "✓ App deployed!\n",
            ],
            returncode=0,
        )
        deploy_job = self.service.create_script_job(dual["id"], "deploy")
        done = self._wait_job_terminal(deploy_job["id"])
        self.assertEqual(done["status"], "succeeded")
        self.assertEqual(done["result_url"], ui_url)

        refreshed = self.service.get_script(dual["id"])
        self.assertEqual(refreshed["last_deploy_url"], ui_url)
        log_text = self.service.get_job_log_text(deploy_job["id"])["text"]
        self.assertIn("已优先选择 Web UI 端点", log_text)
        self.assertIn(ui_url, log_text)

    def test_预热遇到HTTP405立即失败不重试并给出精准指引(self):
        dual = self.service.register_script(str(self.dual_script_path))
        self.service.save_config({"warmup_timeout_sec": 30, "warmup_retries": 6})

        sleep_calls: list[float] = []
        self.service._sleep_fn = sleep_calls.append

        # 1) 命中 -generate 端点返回 405：仅发 1 次请求即失败，不进入后续重试
        gen_url = _fake_modal_url("demo--app-comfyui-generate")
        self.http_calls.clear()
        self.http_outcomes = [
            urllib.error.HTTPError(
                gen_url, 405, "Method Not Allowed", {}, io.BytesIO(b"method not allowed")
            ),
            _FakeHttpResponse(200),
        ]
        gen_job = self.service.create_script_job(dual["id"], "warmup", url=gen_url)
        gen_done = self._wait_job_terminal(gen_job["id"])
        self.assertEqual(gen_done["status"], "failed")
        self.assertEqual(gen_done["error_code"], "warmup_method_not_allowed")
        self.assertEqual(len(self.http_calls), 1)
        self.assertEqual(sleep_calls, [])
        expected_gen_hint = (
            "收到 HTTP 405（方法不允许）：当前地址疑似 POST 生成接口（-generate），"
            "请替换为对应的 Web UI 地址（如将 -generate 改为 -ui）并保存后再预热。"
        )
        self.assertEqual(gen_done["error_message"], expected_gen_hint)
        self.assertIn(expected_gen_hint, self.service.get_job_log_text(gen_job["id"])["text"])

        # 2) 其他非 -generate 地址返回 405：同样立即停止重试并提示检查 @modal.web_server 地址
        api_url = _fake_modal_url("demo--app-api")
        self.http_calls.clear()
        self.http_outcomes = [
            urllib.error.HTTPError(
                api_url, 405, "Method Not Allowed", {}, io.BytesIO(b"method not allowed")
            ),
        ]
        other_job = self.service.create_script_job(dual["id"], "warmup", url=api_url)
        other_done = self._wait_job_terminal(other_job["id"])
        self.assertEqual(other_done["status"], "failed")
        self.assertEqual(other_done["error_code"], "warmup_method_not_allowed")
        self.assertEqual(len(self.http_calls), 1)
        expected_other_hint = (
            "收到 HTTP 405（方法不允许）：当前地址不支持 GET 预热请求，"
            "请确认填写的是 ComfyUI Web UI 地址（@modal.web_server）而非 POST API 端点。"
        )
        self.assertEqual(other_done["error_message"], expected_other_hint)
        self.assertIn(expected_other_hint, self.service.get_job_log_text(other_job["id"])["text"])

    def test_stop移出排他集合且可抢占取消在途构建或下载作业(self):
        self.assertNotIn("stop", EXCLUSIVE_SCRIPT_ACTIONS)
        self.assertEqual(EXCLUSIVE_SCRIPT_ACTIONS, frozenset({"deploy", "deploy_force", "run_download"}))

        dual = self.service.register_script(str(self.dual_script_path))
        blocking_deploy = _FakePopen(["正在构建镜像...\n", "下载层...\n"], block_after=1)

        def _popen_router(cmd, _kw):
            if "stop" in cmd:
                return _FakePopen(["App stopped.\n"], returncode=0)
            return blocking_deploy

        self.popen_factory = _popen_router
        deploy_job = self.service.create_script_job(dual["id"], "deploy")
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline and deploy_job["id"] not in self.service._running_procs:
            time.sleep(0.01)

        # 紧急发起 stop：绝不抛 409 script_job_running，先终止在途 deploy 再成功执行 modal app stop
        stop_job = self.service.create_script_job(dual["id"], "stop")
        done_stop = self._wait_job_terminal(stop_job["id"])
        done_deploy = self._wait_job_terminal(deploy_job["id"])

        self.assertEqual(done_stop["status"], "succeeded")
        self.assertEqual(done_deploy["status"], "cancelled")
        self.assertTrue(blocking_deploy.terminated)
        self.assertTrue(
            any(call[0][-4:] == ["app", "stop", "-y", "demo-comfyapp"] for call in self.popen_calls)
        )

        # 排队态作业抢占：模拟 run_download 尚处于 queued 尚未进入执行时，发起 stop 先标记取消再执行停止
        deferred_tasks = []
        real_executor = self.service._ensure_executor()

        def _capture_first_submit(fn, *args):
            if len(deferred_tasks) == 0 and args and args[2] == "run_download":
                deferred_tasks.append((fn, args))
                return SimpleNamespace()
            return real_executor.submit(fn, *args)

        with patch.object(self.service, "_ensure_executor", return_value=SimpleNamespace(submit=_capture_first_submit)):
            queued_dl = self.service.create_script_job(dual["id"], "run_download")
            self.assertEqual(queued_dl["status"], "queued")
            stop_job_2 = self.service.create_script_job(dual["id"], "stop")

        fn, fn_args = deferred_tasks[0]
        real_executor.submit(fn, *fn_args)
        done_stop_2 = self._wait_job_terminal(stop_job_2["id"])
        done_queued_dl = self._wait_job_terminal(queued_dl["id"])
        self.assertEqual(done_stop_2["status"], "succeeded")
        self.assertEqual(done_queued_dl["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
