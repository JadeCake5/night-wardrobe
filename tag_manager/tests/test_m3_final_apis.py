"""M3 收尾契约：隔离数据库、漫画存储和前端产物，不触发应用启动。"""

from __future__ import annotations

import asyncio
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.requests import Request

from tag_manager import app as app_module
from tag_manager import db, manga_routes, update_routes, video_decrypt_routes
from tag_manager.manga_composer import RESIZE_LABELS, RESIZE_STRATEGIES
from tag_manager.manga_service import MangaService, MangaServiceError
from tag_manager.update_service import GithubUpdateService
from tag_manager.video_decrypt_service import VideoDecryptServiceError


class M3FinalApiTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db_path = self.root / "测试.sqlite3"
        db.init_db(self.db_path)
        self.connect = lambda: db.connect(self.db_path)
        self.enterContext(patch.object(app_module, "connect", self.connect))
        self.service = MangaService(storage_root=self.root / "漫画", config_path=self.root / "配置.json",
                                    connect_factory=self.connect)
        self.service.update_config({"output_dir": str(self.root / "输出")})
        self.enterContext(patch.object(manga_routes, "manga_service", self.service))
        self.dist = self.root / "前端构建"
        self.dist.mkdir()
        self.enterContext(patch.object(app_module, "_app_dist_dir", return_value=self.dist))
        self.client = TestClient(app_module.app)
        self.addCleanup(self.client.close)

    def request(self, method, path, status=200, **kwargs):
        response = self.client.request(method, path, **kwargs)
        self.assertEqual(status, response.status_code, response.text)
        return response.json()

    def save_settings(self, **updates):
        return self.request("PUT", "/api/llm/settings", json=updates)["settings"]

    def test视频状态透传运行环境和任务且保留查询接口(self):
        service = video_decrypt_routes.video_decrypt_service
        for jobs in ([], [{"id": 7, "status": "running"}]):
            with self.subTest(jobs=jobs), patch.object(service, "inspect_runtime", return_value={"available": True}), \
                    patch.object(service, "list_jobs", return_value=jobs):
                self.assertEqual({"runtime": {"available": True}, "jobs": jobs},
                                 self.request("GET", "/api/video-decrypt/state"))
        with patch.object(service, "get_job", return_value={"id": 7}):
            self.assertEqual({"id": 7}, self.request("GET", "/api/video-decrypt/jobs/7"))

    def test漫画状态包含配置任务和有序尺寸策略(self):
        with self.connect() as conn:
            conn.execute("INSERT INTO manga_jobs(title) VALUES ('漫画任务')")
        state = self.request("GET", "/api/manga/state")
        self.assertEqual(self.service.get_config(), state["config"])
        self.assertEqual(self.service.list_jobs(), state["jobs"])
        self.assertEqual([{"key": key, "label": RESIZE_LABELS[key]} for key in RESIZE_STRATEGIES],
                         state["resize_strategies"])
        job = self.request("GET", f"/api/manga/jobs/{state['jobs'][0]['id']}")
        self.assertEqual("漫画任务", job["title"])

    def test漫画配置完整保存局部更新和边界值(self):
        body = {"output_dir": str(self.root / "新输出"), "proxy": " http://localhost:7890 ",
                "domains": "a.invalid, b.invalid", "duration_ms": 10, "cover_duration_ms": 60000,
                "loop": 9999, "resize": "crop"}
        result = self.request("PUT", "/api/manga/config", json=body)
        self.assertTrue(result["ok"])
        config = result["config"]
        self.assertEqual(["a.invalid", "b.invalid"], config["domains"])
        self.assertEqual("http://localhost:7890", config["proxy"])
        self.assertEqual((10, 60000, 9999, "crop"), tuple(config[key] for key in
                         ("duration_ms", "cover_duration_ms", "loop", "resize")))
        for directory in (self.service.inbox_dir, self.root / "新输出/pdf", self.root / "新输出/apng"):
            self.assertTrue(directory.is_dir())
        updates = {"proxy": "", "domains": [" c.invalid ", ""], "duration_ms": 60000,
                   "cover_duration_ms": 10, "loop": 0}
        changed = self.request("PUT", "/api/manga/config", json=updates)["config"]
        self.assertEqual({**config, **updates, "domains": ["c.invalid"]}, changed)
        self.assertEqual(changed, self.request("PUT", "/api/manga/config", json={})["config"])

    def test漫画无效配置返回四百且不落盘(self):
        before = self.service.config_path.read_bytes()
        bodies = [[], None, {"unknown": 1}, {"output_dir": None}, {"proxy": 1}, {"domains": [1]},
                  {"domains": {}}, {"resize": "未知"}, {"duration_ms": True}, {"duration_ms": "500"},
                  {"duration_ms": 9}, {"cover_duration_ms": 60001}, {"loop": -1}, {"loop": 10000}]
        for body in bodies:
            with self.subTest(body=body):
                result = self.request("PUT", "/api/manga/config", 400, json=body)
                self.assertEqual({"code", "message"}, set(result["error"]))
        self.request("PUT", "/api/manga/config", 400, content="{", headers={"Content-Type": "application/json"})
        self.assertEqual(before, self.service.config_path.read_bytes())

    def test漫画保存与存储失败返回统一错误(self):
        cases = (("update_config", MangaServiceError("保存失败", "配置无法保存", 500), "保存失败"),
                 ("update_config", OSError("无法写入"), "config_save_failed"),
                 ("ensure_storage", OSError("无法创建目录"), "config_save_failed"))
        for method, error, code in cases:
            with self.subTest(method=method, code=code), patch.object(self.service, method, side_effect=error):
                result = self.request("PUT", "/api/manga/config", 400, json={})
                self.assertEqual(code, result["error"]["code"])

    def test漫画删除同时清理记录和产物(self):
        work = self.service.storage_root / "任务"
        work.mkdir(parents=True)
        output = self.root / "输出/产物.pdf"
        output.parent.mkdir()
        output.write_bytes(b"%PDF")
        with self.connect() as conn:
            job_id = conn.execute("INSERT INTO manga_jobs(status, work_dir, output_path) VALUES (?, ?, ?)",
                                  ("succeeded", "任务", str(output))).lastrowid
        self.assertEqual({"ok": True, "deleted_id": job_id},
                         self.request("DELETE", f"/api/manga/jobs/{job_id}"))
        self.assertIsNone(self.service.get_job(job_id))
        self.assertFalse(output.exists())
        self.assertFalse(work.exists())

    def test漫画删除不存在或运行中保留对应错误码(self):
        result = self.request("DELETE", "/api/manga/jobs/999", 404)
        self.assertEqual("job_missing", result["error"]["code"])
        with self.connect() as conn:
            job_id = conn.execute("INSERT INTO manga_jobs(status) VALUES ('running')").lastrowid
        result = self.request("DELETE", f"/api/manga/jobs/{job_id}", 409)
        self.assertEqual("job_busy", result["error"]["code"])
        self.assertEqual("running", self.service.get_job(job_id)["status"])

    def test对话配置默认结构与密钥脱敏(self):
        settings = self.request("GET", "/api/llm/settings")
        self.assertEqual({"base_url", "model", "default_system_prompt", "copilot_enabled", "has_key"}, set(settings))
        self.assertFalse(settings["has_key"])
        self.assertIsInstance(settings["copilot_enabled"], bool)
        settings = self.save_settings(api_key="私密测试值")
        self.assertTrue(settings["has_key"])
        self.assertNotIn("私密测试值", str(settings))
        self.assertEqual(settings, self.request("GET", "/api/llm/settings"))

    def test对话配置局部更新空白密钥保留且与助手独立(self):
        with self.connect() as conn:
            copilot = dict(conn.execute("SELECT * FROM copilot_llm_settings WHERE id=1").fetchone())
        settings = self.save_settings(base_url=" https://example.invalid/v1 ", api_key="旧密钥",
                                      model="模型", default_system_prompt="系统提示", copilot_enabled=False)
        for update in ({}, {"api_key": None}, {"api_key": ""}, {"api_key": " \t\n"}):
            self.assertEqual(settings, self.save_settings(**update))
            with self.connect() as conn:
                self.assertEqual("旧密钥", conn.execute("SELECT api_key FROM llm_settings WHERE id=1").fetchone()[0])
        self.save_settings(api_key=" 新密钥 ", model="新模型")
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM llm_settings WHERE id=1").fetchone()
            self.assertEqual(("新密钥", "新模型", "https://example.invalid/v1", "系统提示", 0),
                             tuple(row[key] for key in ("api_key", "model", "base_url", "default_system_prompt", "copilot_enabled")))
            self.assertEqual(copilot, dict(conn.execute("SELECT * FROM copilot_llm_settings WHERE id=1").fetchone()))

    def test对话配置错误类型不能覆盖已存设置(self):
        before = self.save_settings(api_key="旧密钥", model="模型")
        for body in ([], None, {"base_url": None}, {"model": []}, {"default_system_prompt": 1},
                     {"api_key": 123}, {"api_key": False}, {"copilot_enabled": "false"}):
            with self.subTest(body=body):
                self.request("PUT", "/api/llm/settings", 400, json=body)
        self.request("PUT", "/api/llm/settings", 400, content="{", headers={"Content-Type": "application/json"})
        self.assertEqual(before, self.request("GET", "/api/llm/settings"))
        with self.connect() as conn:
            self.assertEqual("旧密钥", conn.execute("SELECT api_key FROM llm_settings WHERE id=1").fetchone()[0])

    def test快捷对话拒绝空消息并使用已存配置(self):
        self.save_settings(base_url="https://example.invalid/v1", api_key="密钥", model="模型",
                           default_system_prompt="系统提示")
        with patch.object(app_module, "chat_completion", return_value="回答") as chat:
            for body in ([], None, {}, {"message": ""}, {"message": " \n"}, {"message": None}, {"message": 7}):
                self.request("POST", "/api/llm/chat", 400, json=body)
            self.request("POST", "/api/llm/chat", 400, content="{", headers={"Content-Type": "application/json"})
            chat.assert_not_called()
            self.assertEqual({"ok": True, "answer": "回答"},
                             self.request("POST", "/api/llm/chat", json={"message": "你好"}))
            chat.assert_called_once_with("https://example.invalid/v1", "密钥", "模型", "系统提示", "你好")

    def test快捷对话异常返回五百且脱敏密钥(self):
        self.save_settings(api_key="私密测试值")
        with patch.object(app_module, "chat_completion", side_effect=RuntimeError("请求失败：私密测试值")):
            result = self.request("POST", "/api/llm/chat", 500, json={"message": "你好"})
        self.assertEqual({"error": "请求失败：***"}, result)

    def test首页未构建回退构建后默认使用新界面(self):
        response = self.client.get("/")
        self.assertEqual(200, response.status_code)
        self.assertIn("module-card", response.text)
        (self.dist / "index.html").mkdir()
        self.assertIn("module-card", self.client.get("/").text)
        (self.dist / "index.html").rmdir()
        (self.dist / "index.html").write_text("<!doctype html><h1>新版界面</h1>", encoding="utf-8")
        with patch.object(app_module, "connect", side_effect=AssertionError("新首页不应查询旧首页数据")):
            for query in ("", "?legacy=0", "?embed=0"):
                response = self.client.get("/" + query)
                self.assertEqual(200, response.status_code)
                self.assertIn("新版界面", response.text)
                self.assertEqual("no-cache", response.headers["cache-control"])

    def test首页兼容参数在请求与直接调用时都能回退(self):
        (self.dist / "index.html").write_text("新版界面", encoding="utf-8")
        for query in ("legacy=1", "embed=1", "legacy=1&embed=1"):
            response = self.client.get("/?" + query)
            self.assertEqual(200, response.status_code)
            self.assertIn("module-card", response.text)
            self.assertNotIn("新版界面", response.text)
            self.assertEqual("embed=1" in query, '<body class="is-embedded">' in response.text)
            request = Request({"type": "http", "method": "GET", "path": "/", "query_string": query.encode(), "headers": []})
            self.assertEqual("index.html", app_module.index(request).template.name)
        request = Request({"type": "http", "method": "GET", "path": "/", "query_string": b"", "headers": []})
        for values in ({"legacy": "1"}, {"embed": "1"}):
            self.assertEqual("index.html", app_module.index(request, **values).template.name)

    def test视频与漫画下载同时支持原路径与api前缀双挂路由(self):
        mp4_file = self.root / "sample.mp4"
        mp4_file.write_bytes(b"\x00\x00\x00\x18ftypmp42")
        vd_service = video_decrypt_routes.video_decrypt_service
        with patch.object(vd_service, "get_download", return_value=(mp4_file, "out.mp4")):
            for route in ("/video-decrypt/jobs/7/download", "/api/video-decrypt/jobs/7/download"):
                resp = self.client.get(route)
                self.assertEqual(200, resp.status_code)
                self.assertEqual(b"\x00\x00\x00\x18ftypmp42", resp.content)
        with patch.object(vd_service, "get_download", side_effect=VideoDecryptServiceError("job_missing", "任务不存在", 404)):
            for route in ("/video-decrypt/jobs/99/download", "/api/video-decrypt/jobs/99/download"):
                self.assertEqual("job_missing", self.request("GET", route, 404)["error"]["code"])

        pdf_file = self.root / "输出/漫画.pdf"
        pdf_file.parent.mkdir(parents=True, exist_ok=True)
        pdf_file.write_bytes(b"%PDF-1.4-test")
        with self.connect() as conn:
            job_id = conn.execute(
                "INSERT INTO manga_jobs(status, format, output_path, title) VALUES ('succeeded', 'pdf', ?, '测试漫画')",
                (str(pdf_file),),
            ).lastrowid
        for route in (f"/manga/jobs/{job_id}/download", f"/api/manga/jobs/{job_id}/download"):
            resp = self.client.get(route)
            self.assertEqual(200, resp.status_code)
            self.assertEqual(b"%PDF-1.4-test", resp.content)
        for route in ("/manga/jobs/999/download", "/api/manga/jobs/999/download"):
            self.assertEqual("job_missing", self.request("GET", route, 404)["error"]["code"])

    def test快捷对话使用线程池非阻塞且支持自定义system_prompt(self):
        self.save_settings(
            base_url="https://example.invalid/v1",
            api_key="密钥",
            model="模型",
            default_system_prompt="默认系统提示",
        )
        seen_threads: list[int] = []

        def fake_chat(base_url, api_key, model, sys_prompt, msg):
            seen_threads.append(threading.get_ident())
            return f"{sys_prompt}|{msg}"

        with patch.object(app_module, "chat_completion", side_effect=fake_chat) as chat, \
                patch.object(app_module.asyncio, "to_thread", wraps=asyncio.to_thread) as to_thread_spy:
            res_custom = self.request("POST", "/api/llm/chat", json={"message": "你好", "system_prompt": "自定义角色提示"})
            self.assertEqual("自定义角色提示|你好", res_custom["answer"])
            self.assertEqual(1, to_thread_spy.call_count)
            self.assertTrue(seen_threads)

            for blank in ("", "   ", None):
                res_fallback = self.request("POST", "/api/llm/chat", json={"message": "测试", "system_prompt": blank})
                self.assertEqual("默认系统提示|测试", res_fallback["answer"])

            self.request("POST", "/api/llm/chat", 400, json={"message": "测试", "system_prompt": 123})
            self.assertEqual(4, chat.call_count)

    def test工坊Copilot未单独配置时自动继承全局LLM且独立配置优先(self):
        self.save_settings(
            base_url="https://global-llm.invalid/v1",
            api_key="全局私密密钥",
            model="global-model",
            default_system_prompt="全局提示词",
        )
        public = self.request("GET", "/api/copilot/settings")
        self.assertEqual("https://global-llm.invalid/v1", public["base_url"])
        self.assertEqual("global-model", public["model"])
        self.assertTrue(public["has_key"])
        self.assertNotIn("全局私密密钥", str(public))

        captured: dict = {}
        seq = 0

        def fake_generate(_req, **kwargs):
            nonlocal seq
            seq += 1
            captured.update(kwargs)
            return {"id": f"s-{seq}", "action": "diagnose", "summary": "继承成功", "diagnostics": [], "operations": [], "stages": []}

        copilot_payload = {
            "action": "diagnose",
            "instruction": "",
            "context": {"positive": "1girl", "negative": "lowres", "recipe": {}, "enabled_contexts": ["positive"]},
        }
        with patch.object(app_module, "generate_suggestion", side_effect=fake_generate):
            res = self.request("POST", "/api/workshop/copilot", json=copilot_payload)
        self.assertEqual("继承成功", res["summary"])
        self.assertEqual("https://global-llm.invalid/v1", captured["base_url"])
        self.assertEqual("全局私密密钥", captured["api_key"])
        self.assertEqual("global-model", captured["model"])

        # 当工坊 Copilot 单独配置完整 base_url 与 api_key 后，优先使用独立配置
        self.request("POST", "/api/copilot/settings", json={
            "base_url": "https://copilot-only.invalid/v1",
            "api_key": "助手专属密钥",
            "model": "copilot-model",
        })
        captured.clear()
        with patch.object(app_module, "generate_suggestion", side_effect=fake_generate):
            self.request("POST", "/api/workshop/copilot", json=copilot_payload)
        self.assertEqual("https://copilot-only.invalid/v1", captured["base_url"])
        self.assertEqual("助手专属密钥", captured["api_key"])
        self.assertEqual("copilot-model", captured["model"])

    def test在线更新并发互斥返回409且成功后立即清空检查缓存(self):
        entered = threading.Event()
        release = threading.Event()

        class _SlowUpdateService:
            current_version = "1.28.0"

            def check(self):
                return {"status": "behind", "current_version": "1.28.0", "remote_version": "1.29.0"}

            def apply(self):
                entered.set()
                release.wait(timeout=5.0)
                return {"ok": True, "updated_count": 1, "updated_files": ["a.py"], "message": "已更新，请手动重启"}

        svc = _SlowUpdateService()
        update_routes._update_cache["result"] = {"status": "behind"}
        update_routes._update_cache["timestamp"] = 9999999999.0

        first_holder: dict = {}

        def _run_first():
            with TestClient(app_module.app) as c1:
                first_holder["resp"] = c1.post("/api/update/apply")

        with patch.object(update_routes, "_build_service", return_value=svc):
            t = threading.Thread(target=_run_first)
            t.start()
            self.assertTrue(entered.wait(timeout=3.0))
            conflict = self.request("POST", "/api/update/apply", 409)
            self.assertEqual("update_in_progress", conflict["error"]["code"])
            release.set()
            t.join(timeout=5.0)

        self.assertEqual(200, first_holder["resp"].status_code)
        self.assertIsNone(update_routes._update_cache["result"])
        self.assertEqual(0.0, update_routes._update_cache["timestamp"])


if __name__ == "__main__":
    unittest.main()
