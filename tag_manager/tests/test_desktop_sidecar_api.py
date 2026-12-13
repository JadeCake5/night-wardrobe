"""M0 后端契约：独立数据库、临时前端产物与真实导航脚本验证。"""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

from fastapi.testclient import TestClient

from tag_manager import app as app_module
from tag_manager import comfy_deploy_routes, db, run


class SidecarArgumentsTests(unittest.TestCase):
    def setUp(self) -> None:
        env_patch = patch.dict(os.environ, {
            "WARDROBE_HOST": "", "WARDROBE_PORT": "", "WARDROBE_NO_RELOAD": "",
        })
        env_patch.start()
        self.addCleanup(env_patch.stop)

    def test默认监听本地且保留热重载(self) -> None:
        args = run.parse_args([])
        self.assertEqual(("127.0.0.1", 8765, False), (args.host, args.port, args.no_reload))

    def test环境变量提供默认值且命令行优先(self) -> None:
        with patch.dict(os.environ, {
            "WARDROBE_HOST": "localhost", "WARDROBE_PORT": "9988", "WARDROBE_NO_RELOAD": "true",
        }):
            args = run.parse_args([])
            self.assertEqual(("localhost", 9988, True), (args.host, args.port, args.no_reload))
            args = run.parse_args(["--host", "127.0.0.1", "--port", "12345", "--no-reload"])
            self.assertEqual(("127.0.0.1", 12345, True), (args.host, args.port, args.no_reload))

    def test布尔环境值兼容大小写及空白(self) -> None:
        for value in ("1", "true", "yes", " TRUE ", "Yes"):
            with self.subTest(value=value), patch.dict(os.environ, {"WARDROBE_NO_RELOAD": value}):
                self.assertTrue(run.parse_args([]).no_reload)
        for value in ("0", "false", "no", "", "其他"):
            with self.subTest(value=value), patch.dict(os.environ, {"WARDROBE_NO_RELOAD": value}):
                self.assertFalse(run.parse_args([]).no_reload)
                self.assertTrue(run.parse_args(["--no-reload"]).no_reload)

    def test端口上下界合法(self) -> None:
        for port in (1, 65535):
            self.assertEqual(port, run.parse_args(["--port", str(port)]).port)

    def test命令行和环境中的非法端口均中文报错(self) -> None:
        for value in ("0", "65536", "-1", "abc", "12.5"):
            for source in ("命令行", "环境"):
                with self.subTest(value=value, source=source):
                    stderr = io.StringIO()
                    with patch.dict(os.environ, {"WARDROBE_PORT": value if source == "环境" else ""}):
                        with redirect_stderr(stderr), self.assertRaises(SystemExit) as ctx:
                            run.parse_args([] if source == "环境" else ["--port", value])
                    self.assertEqual(2, ctx.exception.code)
                    self.assertIn("端口必须", stderr.getvalue())

    def test显式端口可覆盖非法环境默认值(self) -> None:
        with patch.dict(os.environ, {"WARDROBE_PORT": "错误"}):
            self.assertEqual(9000, run.parse_args(["--port", "9000"]).port)

    def test关闭重载直接传入应用实例(self) -> None:
        with patch.object(run.uvicorn, "run") as serve:
            run.main(["--host", "localhost", "--port", "9999", "--no-reload"])
        serve.assert_called_once_with(app_module.app, host="localhost", port=9999, reload=False)

    def test默认仍通过导入字符串热重载(self) -> None:
        with patch.object(run.uvicorn, "run") as serve:
            run.main([])
        serve.assert_called_once_with(
            "tag_manager.app:app", host="127.0.0.1", port=8765,
            reload=True, reload_dirs=[str(run.PACKAGE_DIR)],
        )

    def test目录名不固定时仍可通过脚本启动入口(self) -> None:
        result = subprocess.run(
            [sys.executable, str(Path(run.__file__)), "--help"],
            cwd=tempfile.gettempdir(), capture_output=True, encoding="utf-8", timeout=20,
        )
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("--no-reload", result.stdout)


@unittest.skipUnless(os.name == "nt", "启动脚本仅适用于 Windows")
class DesktopLauncherTests(unittest.TestCase):
    def run_launcher(self, root: Path, fail: str = "") -> tuple[subprocess.CompletedProcess, list[str]]:
        target = root / "中文 空格!与&括号(测试)"
        desktop = target / "desktop"
        desktop.mkdir(parents=True)
        (desktop / "package.json").write_text("{}", encoding="utf-8")
        launcher = target / "start_desktop.bat"
        shutil.copyfile(Path(run.__file__).parent / "start_desktop.bat", launcher)
        tools = root / "工具"
        tools.mkdir()
        (tools / "npm.cmd").write_text(
            '@echo off\necho %*>>"%M0_BAT_LOG%"\n'
            'if "%M0_BAT_FAIL%"=="%1" exit /b 9\n'
            'if "%M0_BAT_FAIL%"=="%2" exit /b 9\n'
            'if "%2"=="start" if defined ELECTRON_RUN_AS_NODE exit /b 10\n'
            'exit /b 0\n', encoding="utf-8", newline="\r\n",
        )
        log = root / "启动步骤.txt"
        env = dict(os.environ, PATH=str(tools) + os.pathsep + os.environ.get("PATH", ""),
                   M0_BAT_LOG=str(log), M0_BAT_FAIL=fail, ELECTRON_RUN_AS_NODE="1")
        result = subprocess.run(
            ["cmd", "/d", "/c", "start_desktop.bat"], cwd=target, env=env,
            input="\n", capture_output=True, encoding="utf-8", errors="replace", timeout=20,
        )
        return result, log.read_text(encoding="utf-8").splitlines() if log.exists() else []

    def test特殊路径下完成依赖安装构建及启动(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            result, calls = self.run_launcher(Path(temp))
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertEqual(["ci --no-audit --no-fund", "run build", "run start"], calls)

    def test安装构建或启动失败均返回失败码且不越过失败步骤(self) -> None:
        for step, expected in (("ci", 1), ("build", 2), ("start", 3)):
            with self.subTest(step=step), tempfile.TemporaryDirectory() as temp:
                result, calls = self.run_launcher(Path(temp), step)
                self.assertEqual(9, result.returncode, result.stdout + result.stderr)
                self.assertEqual(expected, len(calls))


class DesktopApiTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="wardrobe_sidecar_test_")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db_path = self.root / "test.sqlite3"
        db.init_db(self.db_path)
        connect_patch = patch.object(app_module, "connect", lambda: db.connect(self.db_path))
        connect_patch.start()
        self.addCleanup(connect_patch.stop)
        # 不在真实 static/app 中写入任何测试产物，也不触发应用启动扫描。
        self.dist = self.root / "bundle"
        self.dist.mkdir()
        dist_patch = patch.object(app_module, "_app_dist_dir", return_value=self.dist)
        dist_patch.start()
        self.addCleanup(dist_patch.stop)
        self.client = TestClient(app_module.app)
        self.addCleanup(self.client.close)

    def build_bundle(self) -> None:
        (self.dist / "index.html").write_text("<!doctype html><h1>测试统一前端</h1>", encoding="utf-8")
        (self.dist / "assets").mkdir()
        (self.dist / "assets" / "main.js").write_text("window.ready = true;", encoding="utf-8")

    def dashboard(self) -> dict:
        response = self.client.get("/api/dashboard")
        self.assertEqual(200, response.status_code, response.text)
        return response.json()

    def test健康检查包含进程时间数据库及构建状态(self) -> None:
        response = self.client.get("/api/health")
        self.assertEqual(200, response.status_code)
        data = response.json()
        self.assertTrue(data["ok"])
        self.assertEqual("ok", data["status"])
        self.assertEqual(app_module.app.version, data["version"])
        self.assertEqual(os.getpid(), data["pid"])
        self.assertTrue(data["db_ready"])
        self.assertFalse(data["app_bundle_ready"])
        self.assertIsInstance(data["uptime_seconds"], float)
        self.assertGreaterEqual(data["uptime_seconds"], 0)
        self.assertEqual(timezone.utc, datetime.fromisoformat(data["started_at"].replace("Z", "+00:00")).tzinfo)
        self.build_bundle()
        later = self.client.get("/api/health").json()
        self.assertTrue(later["app_bundle_ready"])
        self.assertEqual(data["started_at"], later["started_at"])
        self.assertGreaterEqual(later["uptime_seconds"], data["uptime_seconds"])

    def test数据库不可用时健康检查降级且不泄露异常(self) -> None:
        with patch.object(app_module, "connect", side_effect=sqlite3.OperationalError("私密路径")):
            response = self.client.get("/api/health")
        self.assertEqual(200, response.status_code)
        self.assertFalse(response.json()["db_ready"])
        self.assertNotIn("私密路径", response.text)

    def test运行时长采用单调时钟且不为负数(self) -> None:
        with patch.object(app_module.time, "monotonic", return_value=100.25), patch.object(
            app_module, "_SERVER_STARTED_MONOTONIC", 90.0,
        ):
            self.assertEqual(10.25, json.loads(app_module.api_health().body)["uptime_seconds"])
        with patch.object(app_module, "_SERVER_STARTED_MONOTONIC", float("inf")):
            self.assertEqual(0.0, self.client.get("/api/health").json()["uptime_seconds"])

    def test空库返回完整兼容字段(self) -> None:
        data = self.dashboard()
        self.assertEqual(app_module.app.version, data["version"])
        self.assertEqual({key: 0 for key in (
            "tags", "characters", "recipes", "gallery", "workflows", "loras", "comfy_scripts",
        )}, data["counts"])
        self.assertEqual({key: 0 for key in (
            "tags", "characters", "recipes", "images", "workflows", "loras", "comfy_scripts",
        )}, data["stats"])
        for key in ("recent_gallery", "recent_images", "recent_characters", "recent_recipes", "recent_jobs"):
            self.assertEqual([], data[key])

    def test总览计数排序上限字段白名单及敏感数据隔离(self) -> None:
        with db.connect(self.db_path) as conn:
            for i in range(10):
                # 前两条时间较新，其余同一时间，验证时间优先和 ID 次序。
                stamp = "2026-12-02" if i < 2 else "2026-12-01"
                conn.execute("INSERT INTO tags(tag) VALUES (?)", (f"标签{i}",))
                conn.execute("INSERT INTO characters(name, notes, updated_at) VALUES (?, ?, ?)",
                             (f"角色{i}", "私密备注", stamp))
                conn.execute("INSERT INTO recipes(name, type, notes, updated_at) VALUES (?, ?, ?, ?)",
                             (f"配方{i}", "scene", "私密备注", stamp))
                conn.execute("INSERT INTO gallery_images(path, title, metadata_json, created_at) VALUES (?, ?, ?, ?)",
                             (f"子目录/图 {i}#.png", f"图片{i}", "私密元数据", stamp))
                conn.execute("INSERT INTO comfy_deploy_jobs(action, status, log_path, created_at) VALUES (?, ?, ?, ?)",
                             ("deploy", "succeeded", "C:/私密/作业.log", stamp))
            conn.execute("INSERT INTO workflows(path) VALUES ('C:/私密/工作流.json')")
            conn.execute("INSERT INTO lora_cards(name, filename) VALUES ('模型', 'C:/私密/模型.safetensors')")
            conn.execute("INSERT INTO comfy_deploy_scripts(name, file_path) VALUES ('脚本', 'C:/私密/脚本.py')")
            conn.execute("UPDATE llm_settings SET api_key='私密密钥' WHERE id=1")
        data = self.dashboard()
        self.assertEqual({"tags": 10, "characters": 10, "recipes": 10, "gallery": 10,
                          "workflows": 1, "loras": 1, "comfy_scripts": 1}, data["counts"])
        self.assertEqual({("images" if k == "gallery" else k): v for k, v in data["counts"].items()}, data["stats"])
        self.assertEqual(data["recent_gallery"], data["recent_images"])
        for key, fields in {
            "recent_gallery": {"id", "title", "path", "url", "created_at"},
            "recent_characters": {"id", "name", "category", "updated_at"},
            "recent_recipes": {"id", "name", "category", "updated_at"},
            "recent_jobs": {"id", "script_id", "action", "status", "created_at"},
        }.items():
            self.assertEqual([2, 1, 10, 9, 8, 7, 6, 5], [item["id"] for item in data[key]])
            for item in data[key]:
                self.assertEqual(fields, set(item))
        self.assertEqual("", data["recent_characters"][0]["category"])
        self.assertEqual("scene", data["recent_recipes"][0]["category"])
        self.assertEqual("/gallery-files/" + quote("子目录/图 1#.png"), data["recent_images"][0]["url"])
        self.assertNotIn("私密", json.dumps(data, ensure_ascii=False))

    def test异常图库路径脱敏而正常路径编码(self) -> None:
        bad_paths = ("C:/私密/a.png", "C:\\私密\\a.png", "/私密/a.png", "\\\\私密\\a.png",
                     "../私密/a.png", "a/../../私密.png", "a\x00.png")
        with db.connect(self.db_path) as conn:
            for path in bad_paths:
                conn.execute("INSERT INTO gallery_images(path) VALUES (?)", (path,))
        for item in self.dashboard()["recent_images"]:
            self.assertEqual("", item["path"])
            self.assertEqual("", item["url"])
        with db.connect(self.db_path) as conn:
            conn.execute("INSERT INTO gallery_images(path) VALUES (?)", ("子目录\\图 片%.png",))
        item = self.dashboard()["recent_images"][0]
        self.assertEqual("子目录/图 片%.png", item["path"])
        self.assertEqual("/gallery-files/" + quote(item["path"]), item["url"])

    def test老库缺少可选部署表时降级(self) -> None:
        with db.connect(self.db_path) as conn:
            conn.execute("DROP TABLE comfy_deploy_jobs")
            conn.execute("DROP TABLE comfy_deploy_scripts")
        data = self.dashboard()
        self.assertEqual(0, data["stats"]["comfy_scripts"])
        self.assertEqual([], data["recent_jobs"])

    def test统计不吞掉非缺表错误(self) -> None:
        conn = sqlite3.connect(self.db_path)
        conn.close()
        with self.assertRaises(sqlite3.ProgrammingError):
            app_module._safe_table_count(conn, "tags")

    def test未构建所有前端路径返回中文提示(self) -> None:
        for path in ("/app", "/app/", "/app/recipes", "/app/assets/main.js"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(503, response.status_code)
                self.assertIn("尚未构建", response.text)
                self.assertIn("cd desktop &amp;&amp; npm run build", response.text)

    def test前端首页静态资源及路由回退(self) -> None:
        self.build_bundle()
        for path in ("/app", "/app/", "/app/recipes/1", "/app/assets/", "/app/不存在.js"):
            response = self.client.get(path)
            self.assertEqual(200, response.status_code)
            self.assertIn("测试统一前端", response.text)
            self.assertEqual("no-cache", response.headers["cache-control"])
        response = self.client.get("/app/assets/main.js")
        self.assertEqual(200, response.status_code)
        self.assertEqual("window.ready = true;", response.text)
        self.assertIn("javascript", response.headers["content-type"])

    def test路径解析拒绝越界盘符空字节及绝对路径(self) -> None:
        self.build_bundle()
        (self.root / "secret.txt").write_text("私密文件", encoding="utf-8")
        for path in ("../secret.txt", "assets/../../secret.txt", "..\\secret.txt", "C:/secret.txt",
                     "C:secret.txt", "/secret.txt", "\\\\host\\share", "assets/main.js:stream", "a\x00.js", ".", ""):
            with self.subTest(path=path):
                self.assertIsNone(app_module._resolve_app_asset(self.dist, path))
        for path in ("%2e%2e/secret.txt", "..%5csecret.txt", "C%3A/secret.txt", "a%00.js", "%2Fsecret.txt"):
            response = self.client.get("/app/" + path)
            self.assertEqual(200, response.status_code)
            self.assertIn("测试统一前端", response.text)
            self.assertNotIn("私密文件", response.text)

    def test解析后越界和文件系统错误均回退(self) -> None:
        outside = self.root / "secret.txt"
        outside.write_text("私密文件", encoding="utf-8")
        with patch.object(Path, "resolve", side_effect=[self.dist, outside]):
            self.assertIsNone(app_module._resolve_app_asset(self.dist, "link.txt"))
        for error in (OSError("无法读取"), ValueError("非法路径"), RuntimeError("循环链接")):
            with patch.object(Path, "resolve", side_effect=error):
                self.assertIsNone(app_module._resolve_app_asset(self.dist, "a.js"))

    def test嵌入页面保留样式版本且普通页面不嵌入(self) -> None:
        for query, embedded in (("", False), ("?embed=0", False), ("?embed=1", True)):
            response = self.client.get("/update" + query)
            self.assertEqual(200, response.status_code)
            self.assertEqual(embedded, '<body class="is-embedded">' in response.text)
            self.assertIn('/static/style.css?v=98', response.text)
        css = (Path(app_module.BASE_DIR) / "static/style.css").read_text(encoding="utf-8")
        self.assertRegex(css, r"body\.is-embedded \.app-sidebar\s*\{\s*display: none !important;")
        self.assertRegex(css, r"body\.is-embedded \.app-main\s*\{\s*padding-left: 20px;\s*max-width: none;")

    def test桌面来源跨域请求及所有写方法预检(self) -> None:
        for origin in ("null", "http://127.0.0.1:5173", "http://localhost:65535"):
            for path in ("/api/health", "/api/dashboard"):
                response = self.client.get(path, headers={"Origin": origin})
                self.assertEqual(200, response.status_code)
                self.assertEqual("*", response.headers["access-control-allow-origin"])
            for method in ("GET", "POST", "PUT", "PATCH", "DELETE"):
                response = self.client.options("/api/v1/tags", headers={
                    "Origin": origin, "Access-Control-Request-Method": method,
                    "Access-Control-Request-Headers": "Content-Type,Last-Event-ID",
                })
                self.assertEqual(200, response.status_code)
                self.assertEqual("*", response.headers["access-control-allow-origin"])
                self.assertIn(method, response.headers["access-control-allow-methods"])
                self.assertIn("Last-Event-ID", response.headers["access-control-allow-headers"])

    def test真实SSE路由支持桌面跨域(self) -> None:
        service = comfy_deploy_routes.comfy_deploy_service
        with patch.object(service, "get_job", return_value={"id": 1, "status": "succeeded"}), \
                patch.object(service, "get_job_channel", return_value=None), \
                patch.object(service, "get_job_log_text", return_value={"lines": ["测试日志"]}):
            for origin in ("null", "http://127.0.0.1:5173", "http://localhost:65535"):
                response = self.client.get("/api/comfy-deploy/jobs/1/stream", headers={"Origin": origin})
                self.assertEqual(200, response.status_code)
                self.assertEqual("*", response.headers["access-control-allow-origin"])
                self.assertIn("text/event-stream", response.headers["content-type"])
                self.assertIn("event: log", response.text)
                self.assertIn("event: done", response.text)


class EmbeddedNavigationTests(unittest.TestCase):
    def test执行真实导航脚本保留参数且不影响外链和普通模式(self) -> None:
        node = shutil.which("node")
        self.assertIsNotNone(node, "导航运行测试需要本机 Node.js")
        template = (Path(app_module.BASE_DIR) / "templates/base.html").read_text(encoding="utf-8")
        script = re.search(r"<script>(.*?)</script>", template, re.S).group(1)
        harness = r"""
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
async function check(embedded) {
  const handlers = {}, calls = [], pushes = [];
  const classes = new Set();
  const classList = {contains: x => classes.has(x), add: x => classes.add(x), remove() {}, toggle() {}};
  const element = key => ({classList, style: {}, querySelectorAll: () => [], hasAttribute: () => false,
    addEventListener: (name, fn) => {handlers[key + ':' + name] = fn;}, removeEventListener() {},
    getAttributeNames: () => [], setAttribute() {}, removeAttribute() {}, innerHTML: ''});
  const nav = element('nav'), main = element('main'), overlay = element('overlay'), brand = element('brand');
  let currentUrl = new URL('http://localhost:8765/update' + (embedded ? '?embed=1' : ''));
  const location = {get href() {return currentUrl.href;}, set href(value) {currentUrl = new URL(value, currentUrl);},
    get origin() {return currentUrl.origin;}, get pathname() {return currentUrl.pathname;}, get search() {return currentUrl.search;}};
  const document = {body: {classList}, querySelector: s => s === '[data-main-nav]' ? nav : s === 'main' ? main : brand,
    getElementById: () => overlay, addEventListener: (name, fn) => {handlers['document:' + name] = fn;}};
  const window = {addEventListener: (name, fn) => {handlers['window:' + name] = fn;}, dispatchEvent() {}, scrollTo() {}};
  const context = {document, window, location, URL, URLSearchParams, AbortController, Event,
    sessionStorage: {getItem: () => null, setItem() {}},
    requestAnimationFrame: fn => fn(), history: {pushState: (_a, _b, url) => pushes.push(url)},
    fetch: async url => {calls.push(url); return {ok: true, text: async () => '<main></main>'};},
    DOMParser: class {parseFromString() {return {querySelector: () => main};}}};
  vm.runInNewContext(source, context);
  const link = (href, attrs = {}) => {
    const url = new URL(href, location.href);
    return {href: url.href, pathname: url.pathname, search: url.search, hash: url.hash, target: attrs.target || '',
      getAttribute: () => href, hasAttribute: name => !!attrs[name]};
  };
  const event = a => ({target: {closest: () => a}, button: 0, defaultPrevented: false,
    preventDefault() {this.defaultPrevented = true;}});
  const settle = () => new Promise(resolve => setImmediate(resolve));
  handlers['nav:click'](event(link('/recipes?q=1#结果')));
  await settle();
  const expected = '/recipes?q=1' + (embedded ? '&embed=1' : '') + '#%E7%BB%93%E6%9E%9C';
  assert.equal(new URL(calls[0], location.href).pathname + new URL(calls[0], location.href).search + new URL(calls[0], location.href).hash, expected);
  assert.equal(pushes.length, 1);
  handlers['brand:click'](event(link('/')));
  await settle();
  assert.equal(calls[1], embedded ? '/?embed=1' : '/');
  for (const href of ['/characters?x=1#卡片', 'recipes?x=2', 'http://localhost:8765/gallery']) {
    const e = event(link(href));
    handlers['document:click'](e);
    assert.equal(e.defaultPrevented, embedded);
    if (embedded) assert.equal(new URL(location.href).searchParams.get('embed'), '1');
  }
  for (const href of ['https://example.invalid/a', '//example.invalid/a', '/static/a.js', '/api/health', '/gallery-files/a.png', '#片段']) {
    const e = event(link(href));
    handlers['document:click'](e);
    assert.equal(e.defaultPrevented, false);
  }
  for (const attrs of [{download: true}, {target: '_blank'}]) {
    const e = event(link('/recipes', attrs));
    handlers['document:click'](e);
    assert.equal(e.defaultPrevented, false);
  }
  const full = event(link('/update', {'data-full-load': true}));
  handlers['nav:click'](full);
  assert.equal(full.defaultPrevented, embedded);
  if (embedded) assert.equal(location.search, '?embed=1');
  context.fetch = async () => ({ok: false});
  handlers['nav:click'](event(link('/tags')));
  await settle();
  assert.equal(location.pathname, '/tags');
  assert.equal(location.search, embedded ? '?embed=1' : '');
}
(async () => {await check(true); await check(false); console.log('嵌入导航运行验证通过');})()
  .catch(error => {console.error(error); process.exitCode = 1;});
"""
        result = subprocess.run([node, "-e", harness], input=json.dumps(script),
                                capture_output=True, encoding="utf-8", timeout=20)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("嵌入导航运行验证通过", result.stdout)


if __name__ == "__main__":
    unittest.main()
