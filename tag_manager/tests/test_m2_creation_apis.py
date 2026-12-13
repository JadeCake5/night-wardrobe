from __future__ import annotations

import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin
from starlette.staticfiles import StaticFiles

from tag_manager import app as app_module
from tag_manager import db, gallery, workflows


class M2CreationApiTests(unittest.TestCase):
    """真实路由与核心函数联测；数据库、上传和删除全部隔离。"""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db_path = self.root / "创作测试.sqlite3"
        db.init_db(self.db_path)
        original_connect = db.connect
        self.connect = lambda *args, **kwargs: original_connect(self.db_path)
        for module in (db, app_module, gallery, workflows):
            self.enterContext(patch.object(module, "connect", self.connect))
        self.enterContext(patch.object(workflows, "init_db", lambda: None))
        self.gallery_root = self.root / "图库"
        self.workflow_root = self.root / "工作流"
        for directory in (self.gallery_root, self.workflow_root):
            directory.mkdir()
        for module, name, value in (
            (gallery, "GALLERY_DIR", self.gallery_root), (workflows, "WORKFLOW_DIR", self.workflow_root),
            (app_module, "GALLERY_DIR", self.gallery_root), (app_module, "WORKFLOW_DIR", self.workflow_root),
        ):
            self.enterContext(patch.object(module, name, value))
        mount = next(route for route in app_module.app.routes if route.path == "/gallery-files")
        self.enterContext(patch.object(mount, "app", StaticFiles(directory=self.gallery_root)))
        self.client = TestClient(app_module.app)
        self.addCleanup(self.client.close)
        buffer = io.BytesIO()
        Image.new("RGB", (2, 2), "red").save(buffer, format="PNG")
        self.png = buffer.getvalue()

    def request(self, method, path, status=200, **kwargs):
        response = self.client.request(method, "/api" + path, **kwargs)
        self.assertEqual(status, response.status_code, response.text)
        result = response.json()
        if status >= 400:
            self.assertEqual({"error"}, set(result))
            self.assertEqual({"code", "message"}, set(result["error"]))
            self.assertTrue(result["error"]["message"])
        return result

    def character(self, name="角色"):
        return self.request("POST", "/characters", 201, json={"name": name, "notes": "原备注"})["character"]

    def folder(self, kind, name, parent=""):
        return self.request("POST", f"/{kind}/folders", 201, json={"name": name, "parent": parent})["folder"]

    def image(self, name="图片.png", folder=""):
        self.request("POST", "/gallery/upload", data={"folder": folder}, files={"files": (name, self.png, "image/png")})
        return self.request("GET", "/gallery", params={"folder": folder})["images"][0]

    def workflow(self, folder="", name="流程.json"):
        self.request("POST", "/workflows/upload", 201, data={"folder": folder, "title": "原标题", "category": "分类", "notes": "备注"},
                     files={"file": (name, b'{"nodes": []}', "application/json")})
        return self.request("GET", "/workflows", params={"folder": folder})["workflows"][0]

    def test角色创建部分更新清空与级联删除(self):
        row = self.character()
        self.assertEqual([], row["outfits"])
        self.assertEqual(1.0, row["lora_weight"])
        row = self.request("PATCH", f"/characters/{row['id']}", json={"lora": "测试模型", "lora_weight": 0.7, "trigger_words": "触发", "appearance": "外观"})["character"]
        self.assertEqual("原备注", row["notes"])
        self.assertEqual(0.7, row["lora_weight"])
        self.request("POST", f"/characters/{row['id']}/outfits", 201, json={"name": "外套"})
        cleared = self.request("PATCH", f"/characters/{row['id']}", json={"notes": ""})["character"]
        self.assertEqual("", cleared["notes"])
        self.assertEqual({"ok": True, "deleted_id": row["id"]}, self.request("DELETE", f"/characters/{row['id']}"))
        with self.connect() as conn:
            self.assertEqual(0, conn.execute("SELECT COUNT(*) FROM character_outfits").fetchone()[0])

    def test服装读写删除与归属检查(self):
        first, second = self.character(), self.character("另一个角色")
        row = self.request("POST", f"/characters/{first['id']}/outfits", 201, json={"name": "礼服", "tags": "dress", "notes": "服装备注"})["character"]
        outfit = row["outfits"][0]
        self.assertEqual("服装备注", outfit["notes"])
        self.request("DELETE", f"/characters/{second['id']}/outfits/{outfit['id']}", 404)
        row = self.request("DELETE", f"/characters/{first['id']}/outfits/{outfit['id']}")["character"]
        self.assertEqual([], row["outfits"])
        self.request("POST", f"/characters/{first['id']}/outfits", 400, json={"name": " "})

    def test角色非法字段重复名称及不存在(self):
        row = self.character()
        self.request("POST", "/characters", 409, json={"name": row["name"]})
        for body in ({"name": " "}, {}, {"name": []}, {"name": "测试", "lora_weight": "NaN"}):
            self.request("POST", "/characters", 400, json=body)
        for body in ({}, {"name": " "}, {"notes": None}, {"未知字段": 1}):
            self.request("PATCH", f"/characters/{row['id']}", 400, json=body)
        for method, path, body in (("PATCH", "/characters/999", {"notes": "无"}), ("DELETE", "/characters/999", None),
                                   ("POST", "/characters/999/outfits", {"name": "服装"}), ("DELETE", "/characters/999/outfits/1", None)):
            self.request(method, path, 404, **({"json": body} if body is not None else {}))

    def test配方读写排序搜索与部分更新(self):
        rows = []
        for index, field in enumerate(("name", "positive", "negative", "notes")):
            body = {"name": f"配方{index}", "type": "scene", field: "命中"}
            rows.append(self.request("POST", "/recipes", 201, json=body)["recipe"])
        result = self.request("GET", "/recipes/list", params={"type": "scene", "q": "命中"})["recipes"]
        self.assertEqual([row["id"] for row in reversed(rows)], [row["id"] for row in result])
        row = self.request("PATCH", f"/recipes/{rows[1]['id']}", json={"negative": "反向", "notes": "说明"})["recipe"]
        self.assertEqual("命中", row["positive"])
        self.assertEqual("反向", row["negative_prompt"])
        self.assertEqual([], self.request("GET", "/recipes/list", params={"type": "不存在"})["recipes"])
        self.request("DELETE", f"/recipes/{row['id']}")
        self.request("DELETE", f"/recipes/{row['id']}", 404)

    def test配方前端字段及参数完整保存和部分更新(self):
        payload = {"name": "前端配方", "type": "scene", "positive_prompt": "moonlight, (cat:1.2)",
                   "negative_prompt": "blur", "params_json": '{"steps":28,"sampler":"Euler"}', "notes": "说明"}
        row = self.request("POST", "/recipes", 201, json=payload)["recipe"]
        self.assertEqual(payload["params_json"], row["params_json"])
        self.assertEqual(payload["positive_prompt"], row["positive"])
        changed = self.request("PATCH", f"/recipes/{row['id']}", json={"negative_prompt": "", "params_json": "{}"})["recipe"]
        self.assertEqual((payload["positive_prompt"], "", "{}"),
                         (changed["positive_prompt"], changed["negative_prompt"], changed["params_json"]))

    def test配方非法输入与不存在(self):
        for body in ({"name": ""}, {"name": "配方", "type": " "}, {"name": "配方", "positive": []}):
            self.request("POST", "/recipes", 400, json=body)
        self.request("PATCH", "/recipes/999", 404, json={"notes": "无"})
        row = self.request("POST", "/recipes", 201, json={"name": "配方"})["recipe"]
        self.request("PATCH", f"/recipes/{row['id']}", 400, json={})
        self.request("PATCH", f"/recipes/{row['id']}", 400, json={"name": " "})

    def test图库上传分页搜索与旧详情和文件地址(self):
        self.image("第一张.png")
        second = self.image("第二张.png")
        folder = self.folder("gallery", "子目录")
        nested = self.image("嵌套.png", folder)
        page = self.request("GET", "/gallery", params={"limit": 1})
        self.assertEqual((2, True, 1), (page["total"], page["has_more"], page["next_offset"]))
        self.assertEqual(second["id"], page["images"][0]["id"])
        self.assertEqual(folder, page["folders"][0]["path"])
        self.assertEqual(1, page["folders"][0]["image_count"])
        self.assertFalse(page["folders"][0]["is_empty"])
        self.assertTrue(any(option["path"] == folder for option in page["folder_options"]))
        end = self.request("GET", "/gallery", params={"offset": 1, "limit": 1})
        self.assertIsNone(end["next_offset"])
        self.assertFalse(end["has_more"])
        self.assertEqual([], self.request("GET", "/gallery", params={"offset": 10})["images"])
        found = self.request("GET", "/gallery", params={"q": "嵌套"})["images"]
        self.assertEqual(nested["id"], found[0]["id"])
        self.assertEqual(self.png, self.client.get(nested["url"]).content)
        self.assertEqual(nested["id"], self.client.get(f"/api/gallery/{nested['id']}").json()["id"])
        self.assertTrue({"positive_prompt", "negative_prompt", "checkpoint", "loras", "rating", "notes", "file_size", "created_at", "updated_at"} <= nested.keys())

    def test图库批量移动删除同步文件和数据库(self):
        row = self.image()
        destination = self.folder("gallery", "目标")
        result = self.request("POST", "/gallery/images/move", json={"ids": [row["id"], row["id"]], "destination": destination})
        self.assertEqual(1, result["moved"])
        self.assertFalse((self.gallery_root / row["path"]).exists())
        moved = self.request("GET", "/gallery", params={"folder": destination})["images"][0]
        self.assertTrue((self.gallery_root / moved["path"]).exists())
        self.assertEqual(destination, moved["category"])
        self.assertEqual(1, self.request("POST", "/gallery/images/delete", json={"ids": [row["id"]]})["deleted"])
        self.assertFalse((self.gallery_root / moved["path"]).exists())
        self.request("POST", "/gallery/images/delete", 404, json={"ids": [row["id"]]})

    def test图库文件夹移动递归删除和非空冲突(self):
        source = self.folder("gallery", "来源%_")
        row = self.image(folder=source)
        target = self.folder("gallery", "目标")
        self.request("POST", "/gallery/folders/delete", 409, json={"folder": source})
        self.request("POST", "/gallery/folders/move", json={"source": source, "destination": target})
        folder = f"{target}/{source}"
        moved = self.request("GET", "/gallery", params={"folder": folder})["images"][0]
        self.assertEqual(row["id"], moved["id"])
        self.assertTrue((self.gallery_root / moved["path"]).exists())
        self.request("POST", "/gallery/folders/delete", json={"folder": target, "recursive": True})
        self.assertFalse((self.gallery_root / target).exists())
        self.assertEqual([], self.request("GET", "/gallery", params={"q": "图片"})["images"])

    def test图库扫描新增与清理缺失文件(self):
        other = self.image()
        folder = self.folder("gallery", "扫描")
        path = self.gallery_root / folder / "新图.png"
        path.write_bytes(self.png)
        self.request("POST", "/gallery/scan", json={"folder": folder})
        self.assertEqual(1, self.request("GET", "/gallery", params={"folder": folder})["total"])
        self.assertEqual(other["id"], self.request("GET", "/gallery")["images"][0]["id"])
        path.unlink()
        self.request("POST", "/gallery/scan", json={})
        self.assertEqual(0, self.request("GET", "/gallery", params={"folder": folder})["total"])

    def test图库非法输入和上传失败恢复(self):
        for params in ({"limit": 0}, {"limit": 201}, {"offset": -1}, {"limit": "非法"}, {"folder": "../越界"}):
            self.request("GET", "/gallery", 400, params=params)
        for ids in ([], ["1"], [True], [-1]):
            self.request("POST", "/gallery/images/delete", 400, json={"ids": ids})
        self.request("POST", "/gallery/upload", 400, files=[("files", ("好图.png", self.png)), ("files", ("坏图.txt", b"x"))])
        self.request("POST", "/gallery/upload", 400, files={"files": ("坏图.png", b"x")})
        self.assertEqual([], list(self.gallery_root.iterdir()))
        with patch.object(gallery, "ingest_saved_paths", side_effect=sqlite3.OperationalError("database is locked")):
            self.request("POST", "/gallery/upload", 503, files={"files": ("图片.png", self.png)})
        with patch.object(gallery, "scan_gallery", side_effect=RuntimeError("内部详情不得返回")):
            error = self.request("POST", "/gallery/scan", 500, json={})
            self.assertNotIn("内部详情不得返回", str(error))
        self.assertEqual([], list(self.gallery_root.iterdir()))
        self.assertEqual(0, self.request("GET", "/gallery")["total"])

    def test工作流上传修改下载与删除(self):
        row = self.workflow()
        changed = self.request("PATCH", f"/workflows/{row['id']}", json={"title": "新标题", "notes": ""})["workflow"]
        self.assertEqual(("新标题", "分类", ""), (changed["title"], changed["category"], changed["notes"]))
        self.assertEqual({"nodes": []}, self.client.get(changed["download_url"]).json())
        self.assertEqual({"ok": True, "deleted_id": row["id"]}, self.request("DELETE", f"/workflows/{row['id']}"))
        self.assertFalse((self.workflow_root / row["path"]).exists())
        self.assertEqual([], self.request("GET", "/workflows")["workflows"])

    def test工作流文件夹移动搜索删除与扫描不丢其他目录(self):
        outside = self.workflow(name="根目录.json")
        source = self.folder("workflows", "来源")
        row = self.workflow(folder=source)
        (self.workflow_root / source / "扫描.json").write_text('{"nodes": []}', encoding="utf-8")
        self.request("POST", "/workflows/scan", json={"folder": source})
        self.assertEqual(outside["id"], self.request("GET", "/workflows")["workflows"][0]["id"])
        self.assertEqual(2, self.request("GET", "/workflows")["folders"][0]["workflow_count"])
        self.assertEqual(2, len(self.request("GET", "/workflows", params={"q": "备注"})["workflows"]))
        self.request("POST", "/workflows/folders/delete", 409, json={"folder": source})
        target = self.folder("workflows", "目标")
        self.request("POST", "/workflows/folders/move", json={"source": source, "destination": target})
        moved = self.request("GET", "/workflows", params={"folder": f"{target}/{source}"})["workflows"]
        self.assertIn(row["id"], [item["id"] for item in moved])
        self.request("POST", "/workflows/folders/delete", json={"folder": target, "recursive": True})
        self.assertFalse((self.workflow_root / target).exists())
        self.assertEqual(1, len(self.request("GET", "/workflows", params={"q": "备注"})["workflows"]))

    def test工作流非法文件不存在与删除失败恢复(self):
        for name, content in (("流程.txt", b"{}"), ("流程.json", b"bad"), ("流程.json", b"\xff")):
            self.request("POST", "/workflows/upload", 400, files={"file": (name, content)})
        self.assertEqual([], list(self.workflow_root.iterdir()))
        with patch.object(workflows, "upsert_workflow_record", side_effect=sqlite3.OperationalError("database is locked")):
            self.request("POST", "/workflows/upload", 503, files={"file": ("失败.json", b"{}")})
        self.assertEqual([], list(self.workflow_root.iterdir()))
        self.request("PATCH", "/workflows/999", 404, json={"title": "无"})
        self.request("DELETE", "/workflows/999", 404)
        row = self.workflow()
        self.request("PATCH", f"/workflows/{row['id']}", 400, json={})
        self.request("PATCH", f"/workflows/{row['id']}", 400, json={"title": None})
        with self.connect() as conn:
            conn.execute("CREATE TRIGGER 拒绝删除 BEFORE DELETE ON workflows BEGIN SELECT RAISE(ABORT, '模拟失败'); END")
        self.request("DELETE", f"/workflows/{row['id']}", 409)
        self.assertTrue((self.workflow_root / row["path"]).exists())
        self.assertEqual(1, len(self.request("GET", "/workflows")["workflows"]))

    def test工作流下载拒绝越界且保留旧上传与导出表单(self):
        row = self.workflow()
        with self.connect() as conn:
            conn.execute("UPDATE workflows SET path='../越界.json' WHERE id=?", (row["id"],))
        self.assertEqual(400, self.client.get(row["download_url"]).status_code)
        response = self.client.post("/workflows/upload", files={"file": ("旧表单.json", b'{"nodes": []}')}, follow_redirects=False)
        self.assertEqual(303, response.status_code)
        for endpoint in ("/workflows/export", "/gallery/export"):
            response = self.client.post(endpoint)
            self.assertEqual(200, response.status_code)
            self.assertEqual("application/zip", response.headers["content-type"])

    def test图库保留特殊字符编码与文件夹非图片内容统计(self):
        folder = self.folder("gallery", "中文 #%目录")
        (self.gallery_root / folder / "说明.txt").write_text("说明", encoding="utf-8")
        row = self.image("图#%.png", folder)
        self.assertIn("%23%25", row["url"])
        self.assertEqual(self.png, self.client.get(row["url"]).content)
        entry = self.request("GET", "/gallery")["folders"][0]
        self.assertEqual((1, 1, False), (entry["tracked_file_count"], entry["other_file_count"], entry["is_empty"]))

    def test两类文件夹非法路径不存在与重名(self):
        for kind in ("gallery", "workflows"):
            with self.subTest(类型=kind):
                self.folder(kind, "已有")
                self.request("POST", f"/{kind}/folders", 409, json={"name": "已有"})
                self.request("POST", f"/{kind}/folders", 400, json={"name": "../越界"})
                self.request("POST", f"/{kind}/folders/delete", 400, json={"folder": ""})
                self.request("POST", f"/{kind}/folders/delete", 404, json={"folder": "无"})
                self.request("POST", f"/{kind}/folders/delete", 400, json={"folder": "已有", "recursive": "false"})
                self.request("POST", f"/{kind}/folders/move", 409, json={"source": "已有", "destination": "已有"})
                self.request("POST", f"/{kind}/scan", 404, json={"folder": "无"})
                self.request("POST", f"/{kind}/folders/delete", json={"folder": "已有"})

    def test工坊聚合复用旧查询且不泄露密钥(self):
        character = self.character()
        self.request("POST", "/recipes", 201, json={"name": "配方", "positive": "提示词"})
        with self.connect() as conn:
            conn.execute("INSERT INTO categories(name) VALUES ('测试分类')")
            conn.execute("UPDATE copilot_llm_settings SET api_key='测试密钥不得返回', model='测试模型' WHERE id=1")
        result = self.request("GET", "/workshop/bootstrap")
        self.assertEqual({"characters", "recipes", "categories", "copilot_settings"}, set(result))
        self.assertEqual(character["id"], result["characters"][0]["id"])
        self.assertEqual(self.client.get("/api/characters").json(), result["characters"])
        self.assertEqual(self.client.get("/api/recipes").json(), result["recipes"])
        self.assertTrue(any(row["name"] == "测试分类" for row in result["categories"]))
        self.assertTrue(result["copilot_settings"]["has_key"])
        self.assertEqual("测试模型", result["copilot_settings"]["model"])
        self.assertNotIn("api_key", result["copilot_settings"])
        self.assertNotIn("测试密钥不得返回", str(result))

    def test新接口畸形请求统一错误且旧表单保持兼容(self):
        self.request("POST", "/characters", 400, content="{", headers={"Content-Type": "application/json"})
        self.request("POST", "/gallery/upload", 400)
        self.request("POST", "/workflows/upload", 400)
        self.request("PATCH", "/characters/非法", 400, json={"notes": "无"})
        response = self.client.post("/characters/add", data={"name": "表单角色"}, follow_redirects=False)
        self.assertEqual(303, response.status_code)
        self.assertEqual("/characters", response.headers["location"])
        page = self.client.get("/api/characters/page").json()
        self.assertEqual("表单角色", page["rows"][0]["name"])

    def test工作流支持PNG提取内嵌ComfyUI元数据并拦截无元数据图片(self):
        # 1) 含内嵌 workflow JSON 的 ComfyUI PNG：提取落盘为 .json 并解析模型/LoRA/节点数
        comfy_workflow = {
            "last_node_id": 2,
            "nodes": [
                {"id": 1, "type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "illustrious_v1.safetensors"}},
                {"id": 2, "type": "LoraLoader", "inputs": {"lora_name": "style_v2.safetensors", "strength_model": 0.8}},
            ],
        }
        info_wf = PngImagePlugin.PngInfo()
        info_wf.add_text("workflow", json.dumps(comfy_workflow, ensure_ascii=False))
        buf_wf = io.BytesIO()
        Image.new("RGB", (4, 4), "blue").save(buf_wf, format="PNG", pnginfo=info_wf)

        self.request(
            "POST",
            "/workflows/upload",
            201,
            data={"title": "PNG提取工作流", "category": "测试分类"},
            files={"file": ("样张工作流.png", buf_wf.getvalue(), "image/png")},
        )
        rows = self.request("GET", "/workflows")["workflows"]
        self.assertEqual(1, len(rows))
        first = rows[0]
        self.assertEqual("样张工作流.json", first["path"])
        self.assertEqual("PNG提取工作流", first["title"])
        self.assertEqual(2, first["node_count"])
        self.assertEqual("illustrious_v1.safetensors", first["checkpoint"])
        self.assertIn("style_v2.safetensors:0.8", first["loras"])
        self.assertTrue((self.workflow_root / "样张工作流.json").is_file())
        self.assertEqual(comfy_workflow, self.client.get(first["download_url"]).json())

        # 2) 仅含内嵌 prompt JSON（API 格式）的 ComfyUI PNG：回退提取成功
        comfy_prompt = {
            "1": {"class_type": "KSampler", "inputs": {"seed": 1}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "1girl"}},
        }
        info_prompt = PngImagePlugin.PngInfo()
        info_prompt.add_text("prompt", json.dumps(comfy_prompt))
        buf_prompt = io.BytesIO()
        Image.new("RGB", (4, 4), "green").save(buf_prompt, format="PNG", pnginfo=info_prompt)
        self.request("POST", "/workflows/upload", 201, files={"file": ("仅Prompt.png", buf_prompt.getvalue(), "image/png")})
        second = next(r for r in self.request("GET", "/workflows")["workflows"] if r["path"] == "仅Prompt.json")
        self.assertEqual(2, second["node_count"])

        # 3) 不含有效 ComfyUI 工作流元数据的 PNG（纯白板 PNG / 仅含 A1111 parameters 的 PNG）返回 400 精准中文提示
        info_a1111 = PngImagePlugin.PngInfo()
        info_a1111.add_text("parameters", "1girl\nSteps: 20, Sampler: Euler a")
        buf_a1111 = io.BytesIO()
        Image.new("RGB", (4, 4), "white").save(buf_a1111, format="PNG", pnginfo=info_a1111)

        for bad_name, bad_bytes in (("无元数据.png", self.png), ("webui参数图.png", buf_a1111.getvalue())):
            err = self.request("POST", "/workflows/upload", 400, files={"file": (bad_name, bad_bytes, "image/png")})
            self.assertEqual("该 PNG 图片未内嵌 ComfyUI 工作流数据", err["error"]["message"])
            self.assertFalse((self.workflow_root / Path(bad_name).with_suffix(".json")).exists())


if __name__ == "__main__":
    unittest.main()
