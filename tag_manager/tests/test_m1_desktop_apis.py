from __future__ import annotations

import base64
import json
import tempfile
import threading
import unittest
import urllib.error
from contextlib import nullcontext
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook

from tag_manager import db, import_magic_book, lora_parser, lora_routes, tag_api
from tag_manager.comfy_deploy_service import ComfyDeployService


class M1DesktopApiTests(unittest.TestCase):
    """仅挂载目标路由，全部数据库与预览图落入临时目录。"""

    def setUp(self) -> None:
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        self.root = Path(temp_dir.name)
        self.db_path = self.root / "测试.sqlite3"
        db.init_db(self.db_path)
        self.factory = lambda: db.connect(self.db_path)
        self.preview_dir = self.root / "预览图"
        self.preview_dir.mkdir()
        for name in ("query_lora_cards", "patch_lora_card", "delete_lora_card"):
            self.enterContext(patch.object(lora_routes, name, partial(getattr(db, name), connect_factory=self.factory)))
        self.enterContext(patch.object(lora_routes, "LORA_PREVIEW_DIR", self.preview_dir))
        self.book_path = self.root / "魔导书.xlsx"
        self.enterContext(patch.object(import_magic_book, "MAGIC_BOOK_PATH", self.book_path))
        app = FastAPI()
        app.include_router(lora_routes.router)
        app.include_router(tag_api.router)
        self.client = self.enterContext(TestClient(app))

    def create_card(self, name: str = "测试卡", **kwargs) -> int:
        return db.upsert_lora_card(name, connect_factory=self.factory, **kwargs)

    def test空库返回完整分页结构(self) -> None:
        response = self.client.get("/api/loras")
        self.assertEqual(200, response.status_code)
        self.assertEqual({
            "rows": [], "total": 0, "base_models": [], "offset": 0,
            "limit": 60, "next_offset": None, "has_more": False,
        }, response.json())

    def test头部接收上限包含前缀及编码且拒绝错误扩展名(self) -> None:
        self.assertEqual(((64 * 1024 * 1024 + 8 + 2) // 3) * 4, lora_routes.HEADER_B64_LIMIT)
        for filename, raw, expected in (
            ("测试.txt", b"", 422),
            ("测试.safetensors", (lora_routes.HEADER_BYTES_LIMIT + 1).to_bytes(8, "little"), 413),
            ("测试.safetensors", (0xffffffffffffffff).to_bytes(8, "little"), 413),
            ("测试.safetensors", b"123", 422),
        ):
            with self.subTest(filename=filename, expected=expected):
                response = self.client.post("/api/loras/parse", json={
                    "filename": filename, "header_b64": base64.b64encode(raw).decode("ascii"),
                })
                self.assertEqual(expected, response.status_code)

    def test畸形Civitai触发词返回422且不写库(self) -> None:
        with patch.object(lora_routes, "get_lora_card_by_name", return_value={"name": "隔离卡"}), \
                patch.object(lora_routes, "upsert_lora_card") as writer:
            for value in (123, 0, {"意外": "对象"}, [None], ["合法词", 3]):
                with self.subTest(value=value):
                    response = self.client.post("/api/loras/civitai", json={
                        "name": "隔离卡", "civitai_text": json.dumps({"trainedWords": value}),
                    })
                    self.assertEqual(422, response.status_code)
                    self.assertIn("字符串", response.json()["error"])
            writer.assert_not_called()

    def test词频中的非有限计数被忽略(self) -> None:
        card = lora_parser.parse_safetensors_header({"__metadata__": {
            "ss_tag_frequency": json.dumps({"数据集": {"非法": float("inf"), "有效": 3}}),
        }})
        self.assertEqual({"有效": 3}, json.loads(card["tag_frequency"]))

    def test底模分面与筛选统一去除首尾空白(self) -> None:
        self.create_card("旧库空白", base_model=" SDXL ")
        self.create_card("标准底模", base_model="SDXL")
        page = self.client.get("/api/loras", params={"base_model": "SDXL"}).json()
        self.assertEqual(2, page["total"])
        self.assertEqual([{"name": "SDXL", "count": 2}], page["base_models"])

    def test搜索覆盖名称文件名触发词和备注(self) -> None:
        ids = [self.create_card("名称命中", base_model="SDXL")]
        for index, field in enumerate(("filename", "trigger_words", "notes")):
            ids.append(self.create_card(f"卡{index}", **{field: "内容命中"}, base_model="SDXL"))
        self.create_card("不匹配", civitai_text="命中", base_model="Flux")
        page = self.client.get("/api/loras", params={"q": "命中"}).json()
        self.assertEqual(list(reversed(ids)), [row["id"] for row in page["rows"]])
        self.assertEqual(4, page["total"])
        self.assertEqual([{"name": "SDXL", "count": 4}], page["base_models"])
        for q in ("不存在", "' OR 1=1 --"):
            self.assertEqual(0, self.client.get("/api/loras", params={"q": q}).json()["total"])

    def test底模精确筛选未知与分面计数(self) -> None:
        known = self.create_card("已知", base_model="SDXL")
        self.create_card("另一底模", base_model="SDXL Turbo")
        unknown = [self.create_card("缺失"), self.create_card("解析未知", base_model="未知")]
        with self.factory() as conn:
            for name, value in (("空值", None), ("空白", "   ")):
                cursor = conn.execute("INSERT INTO lora_cards (name, base_model) VALUES (?, ?)", (name, value))
                unknown.append(cursor.lastrowid)
        page = self.client.get("/api/loras", params={"base_model": "SDXL"}).json()
        self.assertEqual([known], [row["id"] for row in page["rows"]])
        self.assertEqual({"SDXL": 1, "SDXL Turbo": 1, "__unknown__": 4},
                         {row["name"]: row["count"] for row in page["base_models"]})
        page = self.client.get("/api/loras", params={"base_model": "__unknown__"}).json()
        self.assertEqual(set(unknown), {row["id"] for row in page["rows"]})
        combined = self.client.get("/api/loras", params={"base_model": "__unknown__", "q": "解析"}).json()
        self.assertEqual(1, combined["total"])
        self.assertEqual([{"name": "__unknown__", "count": 1}], combined["base_models"])
        self.assertEqual(0, self.client.get("/api/loras", params={"base_model": "SD"}).json()["total"])

    def test分页顺序末页越界与参数范围(self) -> None:
        ids = [self.create_card(f"卡{i}") for i in range(3)]
        first = self.client.get("/api/loras", params={"limit": 2}).json()
        self.assertEqual(list(reversed(ids[1:])), [row["id"] for row in first["rows"]])
        self.assertEqual(3, first["total"])
        self.assertEqual(2, first["next_offset"])
        self.assertTrue(first["has_more"])
        last = self.client.get("/api/loras", params={"offset": 2, "limit": 2}).json()
        self.assertEqual([ids[0]], [row["id"] for row in last["rows"]])
        self.assertFalse(last["has_more"])
        self.assertIsNone(last["next_offset"])
        beyond = self.client.get("/api/loras", params={"offset": 20}).json()
        self.assertEqual([], beyond["rows"])
        self.assertEqual(3, beyond["total"])
        self.assertIsNone(beyond["next_offset"])
        for params in ({"limit": 0}, {"limit": 201}, {"offset": -1}, {"offset": "非法"}):
            with self.subTest(params=params):
                self.assertEqual(422, self.client.get("/api/loras", params=params).status_code)
        for limit in (1, 200):
            self.assertEqual(limit, self.client.get("/api/loras", params={"limit": limit}).json()["limit"])

    def test局部更新与清空文本保留未提供字段(self) -> None:
        card_id = self.create_card(filename="保留.safetensors", net_dim="32", trigger_words="旧词", notes="旧备注")
        with self.factory() as conn:
            conn.execute("UPDATE lora_cards SET updated_at='2000-01-01' WHERE id=?", (card_id,))
        response = self.client.patch(f"/api/loras/{card_id}", json={"notes": "新备注"})
        self.assertEqual(200, response.status_code)
        self.assertEqual("旧词", response.json()["card"]["trigger_words"])
        changes = {"suggested_weight": 0.5, "trigger_words": "", "base_model": "Flux", "notes": "", "civitai_text": "描述"}
        card = self.client.patch(f"/api/loras/{card_id}", json=changes).json()["card"]
        for key, value in changes.items():
            self.assertEqual(value, card[key])
        self.assertEqual("保留.safetensors", card["filename"])
        self.assertEqual("32", card["net_dim"])
        self.assertNotEqual("2000-01-01", card["updated_at"])
        self.assertEqual(card, db.get_lora_card(card_id, connect_factory=self.factory))

    def test权重边界与非法字段不会修改数据库(self) -> None:
        card_id = self.create_card()
        for value in (0.0, 3.0):
            response = self.client.patch(f"/api/loras/{card_id}", json={"suggested_weight": value})
            self.assertEqual(200, response.status_code)
            self.assertEqual(value, response.json()["card"]["suggested_weight"])
        invalid = [{}, {"suggested_weight": -0.01}, {"suggested_weight": 3.01},
                   {"suggested_weight": "NaN"}, {"suggested_weight": "Infinity"},
                   {"notes": None}, {"notes": 3}, {"name": "禁止重命名"},
                   {"notes": "不应写入", "extra": 1}]
        before = db.get_lora_card(card_id, connect_factory=self.factory)
        for payload in invalid:
            with self.subTest(payload=payload):
                self.assertEqual(422, self.client.patch(f"/api/loras/{card_id}", json=payload).status_code)
                self.assertEqual(before, db.get_lora_card(card_id, connect_factory=self.factory))
        self.assertEqual(422, self.client.patch(f"/api/loras/{card_id}").status_code)

    def test更新和删除不存在返回统一错误(self) -> None:
        for response in (self.client.patch("/api/loras/999", json={"notes": "测试"}),
                         self.client.delete("/api/loras/999")):
            self.assertEqual(404, response.status_code)
            self.assertEqual({"error": "LoRA 卡不存在"}, response.json())

    def test删除清理预览图且不影响其他卡(self) -> None:
        card_id = self.create_card()
        other_id = self.create_card("保留卡")
        image = self.preview_dir / f"{card_id}.png"
        other = self.preview_dir / f"{other_id}.png"
        image.write_bytes("预览".encode("utf-8"))
        other.write_bytes(b"keep")
        db.update_lora_card_preview(card_id, image.name, connect_factory=self.factory)
        response = self.client.delete(f"/api/loras/{card_id}")
        self.assertEqual({"ok": True, "deleted_id": card_id, "name": "测试卡"}, response.json())
        self.assertIsNone(db.get_lora_card(card_id, connect_factory=self.factory))
        self.assertFalse(image.exists())
        self.assertTrue(other.exists())

    def test删除不越界且兼容无图与旧删除路由(self) -> None:
        outside = self.root / "外部.png"
        outside.write_bytes(b"keep")
        for preview in ("../外部.png", str(outside), "不存在.png", "", "."):
            with self.subTest(preview=preview):
                card_id = self.create_card(f"测试{preview}")
                db.update_lora_card_preview(card_id, preview, connect_factory=self.factory)
                self.assertEqual(200, self.client.delete(f"/api/loras/{card_id}").status_code)
                self.assertTrue(outside.exists())
        card_id = self.create_card("旧路由")
        image = self.preview_dir / "旧.png"
        image.write_bytes(b"preview")
        db.update_lora_card_preview(card_id, image.name, connect_factory=self.factory)
        response = self.client.post(f"/loras/{card_id}/delete", follow_redirects=False)
        self.assertEqual(303, response.status_code)
        self.assertFalse(image.exists())
        self.assertEqual(303, self.client.post(f"/loras/{card_id}/delete", follow_redirects=False).status_code)

    def test魔导书缺失不调用导入器(self) -> None:
        with patch.object(import_magic_book, "import_magic_book") as importer:
            response = self.client.post("/api/v1/tag-library/import-magic-book")
        importer.assert_not_called()
        self.assertEqual(404, response.status_code)
        self.assertEqual({"detail": {"code": "magic_book_not_found",
                                    "message": "未找到魔导书文件（提示词/魔导书.xlsx）"}}, response.json())

    def test魔导书模拟导入汇总含空工作表(self) -> None:
        self.book_path.touch()
        with patch.object(import_magic_book, "import_magic_book", return_value={"2.人物": 2, "tag组合": 1, "空表": 0}) as importer:
            response = self.client.post("/api/v1/tag-library/import-magic-book")
        importer.assert_called_once_with(self.book_path)
        self.assertEqual({"ok": True, "sheets": {"2.人物": 2, "tag组合": 1, "空表": 0}, "total_imported": 3}, response.json())

    def test魔导书真实临时工作簿导入临时数据库(self) -> None:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "2.人物"
        sheet.append(["人数", "说明"])
        sheet.append(["1girl", "一名女孩"])
        groups = workbook.create_sheet("tag组合")
        groups.append(["分类", "名称", "正向词"])
        groups.append(["测试组合", "临时组合", "1girl, solo"])
        workbook.create_sheet("忽略表").append(["ignored", "不导入"])
        workbook.save(self.book_path)
        workbook.close()
        original_connect = db.connect
        with patch.object(db, "connect", lambda *a, **kw: original_connect(self.db_path)), \
                patch.object(import_magic_book, "init_db", lambda: db.init_db(self.db_path)):
            response = self.client.post("/api/v1/tag-library/import-magic-book")
        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual({"ok": True, "sheets": {"2.人物": 1, "tag组合": 1}, "total_imported": 2}, response.json())
        with self.factory() as conn:
            self.assertEqual("一名女孩", conn.execute("SELECT zh FROM tags WHERE tag='1girl'").fetchone()[0])
            self.assertEqual(1, conn.execute("SELECT COUNT(*) FROM tag_groups").fetchone()[0])
        self.book_path.unlink()

    def test魔导书导入异常仍关闭工作簿(self) -> None:
        workbook = Mock(worksheets=[SimpleNamespace(title="2.人物")])
        with patch.object(import_magic_book, "init_db"), \
                patch.object(import_magic_book, "load_workbook", return_value=workbook), \
                patch.object(import_magic_book, "import_sheet_pairs", side_effect=RuntimeError("模拟失败")):
            with self.assertRaisesRegex(RuntimeError, "模拟失败"):
                import_magic_book.import_magic_book(self.book_path)
        workbook.close.assert_called_once()


class M1WarmupDiagnosticsTests(unittest.TestCase):
    def setUp(self) -> None:
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        root = Path(temp_dir.name)
        self.opener = Mock()
        self.opener.open.side_effect = lambda *a, **kw: nullcontext(SimpleNamespace(status=200))
        self.system_proxies = Mock(return_value={})
        self.probe = Mock(return_value=[])
        self.service = ComfyDeployService(
            storage_root=root / "存储", config_path=root / "配置.json", manga_config_path=root / "漫画.json",
            connect_factory=Mock(side_effect=AssertionError("不应连接真实库")),
            subprocess_run=Mock(side_effect=AssertionError("不应执行真实命令")),
            subprocess_popen=Mock(side_effect=AssertionError("不应启动真实进程")),
            http_opener_factory=lambda proxy: self.opener, system_proxies_fn=self.system_proxies,
            container_probe_fn=self.probe, sleep_fn=self.wait_probe,
        )
        self.config = {"proxy": "", "warmup_timeout_sec": 5, "warmup_retries": 2}
        self.enterContext(patch.object(self.service, "load_config", return_value=self.config))
        self.script = self.enterContext(patch.object(self.service, "get_script", return_value={"app_name": "测试应用"}))
        self.finalize = self.enterContext(patch.object(self.service, "_finalize_job"))
        self.futures = []
        start = self.service._start_warmup_container_probe

        def capture(script_id):
            future = start(script_id)
            self.futures.append(future)
            return future

        self.start_probe = self.enterContext(patch.object(self.service, "_start_warmup_container_probe", side_effect=capture))
        self.cancel = threading.Event()
        self.logs = []

    def wait_probe(self, _seconds) -> None:
        # 测试中等待已注入的有限探测完成，消除线程调度时序对断言的影响。
        for future in self.futures:
            future.result(timeout=2)

    def run_warmup(self, script_id=1) -> None:
        self.service._execute_warmup_job(1, script_id, {"url": "https://example.invalid"},
                                         self.logs.append, self.cancel, False, [])

    def fail_then_succeed(self, error) -> None:
        self.opener.open.side_effect = [error, nullcontext(SimpleNamespace(status=200))]

    def test配置代理首行标明来源且优先于系统(self) -> None:
        self.config["proxy"] = "http://127.0.0.1:8888"
        self.run_warmup()
        self.assertIn("代理：http://127.0.0.1:8888（配置）", self.logs[0])
        self.system_proxies.assert_not_called()
        self.probe.assert_not_called()

    def test系统代理与直连三分支(self) -> None:
        for proxies, expected in (({"https": "http://127.0.0.1:8889"}, "系统代理：http://127.0.0.1:8889"),
                                  ({"http": "http://127.0.0.1:8888"}, "系统代理：http://127.0.0.1:8888"),
                                  ({"http": "甲代理", "https": "乙代理"}, "系统代理：甲代理、乙代理"),
                                  ({}, "直连（无配置及系统代理）"),
                                  ({"no": "localhost", "ftp": "忽略"}, "直连（无配置及系统代理）")):
            with self.subTest(proxies=proxies):
                self.logs.clear()
                self.system_proxies.return_value = proxies
                self.run_warmup()
                self.assertIn(expected, self.logs[0])

    def test超时无匹配运行容器提示排队(self) -> None:
        self.probe.return_value = [{"app_name": "其他应用", "state": "running", "container_id": "ta-other"},
                                   {"app_name": "测试应用", "state": "stopped", "container_id": "ta-stopped"}]
        self.fail_then_succeed(TimeoutError("模拟读超时"))
        self.run_warmup()
        self.assertIn("[预热诊断] 当前云端尚无「测试应用」运行中容器，可能正在 GPU 排队冷启动（若持续排队可考虑调大预热超时或切换 GPU 卡型）。", self.logs)
        self.probe.assert_called_once_with()
        self.assertEqual("succeeded", self.finalize.call_args.kwargs["status"])

    def test连接异常已有运行容器提示加载(self) -> None:
        self.probe.return_value = [{"app_name": "测试应用", "state": "RUNNING", "container_id": "ta-demo"}]
        self.fail_then_succeed(urllib.error.URLError("模拟连接断开"))
        self.run_warmup()
        self.assertIn("[预热诊断] 云端已有运行中容器（ta-demo），ComfyUI 可能仍在加载节点或服务端口。", self.logs)

    def test列表没有状态列仍识别运行容器(self) -> None:
        self.probe.return_value = [{"app_name": "测试应用", "container_id": "ta-demo"}]
        self.fail_then_succeed(ConnectionError("模拟连接失败"))
        self.run_warmup()
        self.assertTrue(any("已有运行中容器（ta-demo）" in line for line in self.logs))

    def test探测异常静默继续重试(self) -> None:
        self.probe.side_effect = RuntimeError("模拟列表失败")
        self.fail_then_succeed(TimeoutError("模拟超时"))
        self.run_warmup()
        self.assertFalse(any("[预热诊断]" in line for line in self.logs))
        self.assertEqual(2, self.opener.open.call_count)
        self.assertEqual("succeeded", self.finalize.call_args.kwargs["status"])

    def test无脚本或应用名不误用其他容器(self) -> None:
        for script_id in (None, 1):
            self.script.return_value = {"app_name": ""}
            self.fail_then_succeed(TimeoutError("模拟超时"))
            self.run_warmup(script_id)
        self.probe.assert_not_called()
        self.assertFalse(any("[预热诊断]" in line for line in self.logs))

    def test线程无法启动时仍可重试成功(self) -> None:
        self.fail_then_succeed(TimeoutError("模拟超时"))
        with patch("tag_manager.comfy_deploy_service.threading.Thread.start", side_effect=RuntimeError("模拟资源不足")):
            self.run_warmup()
        self.probe.assert_not_called()
        self.assertEqual("succeeded", self.finalize.call_args.kwargs["status"])

    def test脚本读取异常不影响预热(self) -> None:
        self.script.side_effect = RuntimeError("模拟脚本已删除")
        self.fail_then_succeed(TimeoutError("模拟超时"))
        self.run_warmup()
        self.probe.assert_not_called()
        self.assertEqual("succeeded", self.finalize.call_args.kwargs["status"])

    def test最后一轮失败不启动探测(self) -> None:
        self.config["warmup_retries"] = 1
        self.opener.open.side_effect = TimeoutError("模拟超时")
        self.run_warmup()
        self.start_probe.assert_not_called()
        self.assertEqual("failed", self.finalize.call_args.kwargs["status"])

    def test请求失败时已取消不启动探测(self) -> None:
        def cancelled(*args, **kwargs):
            self.cancel.set()
            raise TimeoutError("取消时超时")

        self.opener.open.side_effect = cancelled
        self.run_warmup()
        self.start_probe.assert_not_called()
        self.assertEqual("cancelled", self.finalize.call_args.kwargs["status"])

    def test取消后不输出已完成诊断(self) -> None:
        def cancel_after_probe(seconds):
            self.wait_probe(seconds)
            self.cancel.set()

        self.service._sleep_fn = cancel_after_probe
        self.fail_then_succeed(TimeoutError("模拟超时"))
        self.run_warmup()
        self.assertFalse(any("[预热诊断]" in line for line in self.logs))
        self.assertEqual("cancelled", self.finalize.call_args.kwargs["status"])

    def test慢探测不阻塞重试且结束后无迟到日志(self) -> None:
        release = threading.Event()
        finished = threading.Event()

        def slow_probe():
            release.wait(5)
            finished.set()
            return []

        self.probe.side_effect = slow_probe
        self.service._sleep_fn = lambda seconds: None
        self.config["warmup_retries"] = 3
        self.opener.open.side_effect = [TimeoutError("第一次"), TimeoutError("第二次"),
                                       nullcontext(SimpleNamespace(status=200))]
        try:
            self.run_warmup()
            self.assertFalse(finished.is_set())
            self.assertEqual(3, self.opener.open.call_count)
            self.start_probe.assert_called_once_with(1)
            self.assertEqual("succeeded", self.finalize.call_args.kwargs["status"])
            before = list(self.logs)
        finally:
            release.set()
            self.wait_probe(0)
        self.assertEqual(before, self.logs)

    def test默认探测只使用容器列表命令(self) -> None:
        self.service._container_probe_fn = self.service.list_containers
        self.service._subprocess_run = Mock(return_value=SimpleNamespace(returncode=0, stdout="[]", stderr=""))
        with patch.object(self.service, "resolve_modal_command", return_value=(["modal"], "模拟命令", "测试")), \
                patch.object(self.service, "build_subprocess_env", return_value={}):
            self.fail_then_succeed(TimeoutError("模拟超时"))
            self.run_warmup()
        self.assertEqual(["modal", "container", "list", "--json"], self.service._subprocess_run.call_args.args[0])
        self.service._subprocess_popen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
