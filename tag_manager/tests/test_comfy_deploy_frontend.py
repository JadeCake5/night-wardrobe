from __future__ import annotations

import re
import sqlite3
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from tag_manager import app as app_module
from tag_manager import comfy_deploy_routes
from tag_manager.comfy_deploy_service import ComfyDeployService
from tag_manager.db import init_db
from tag_manager.tests.test_comfy_deploy_parser import DUAL_GROUP_FIXTURE_LF


class ComfyDeployFrontendContractTests(unittest.TestCase):
    """ComfyApp 部署管理前端工作台、样式、导航与 SPA 清理契约测试。"""

    @classmethod
    def setUpClass(cls) -> None:
        base_dir = Path(app_module.BASE_DIR)
        cls.base_html = (base_dir / "templates" / "base.html").read_text(encoding="utf-8")
        cls.deploy_html = (base_dir / "templates" / "comfy_deploy.html").read_text(encoding="utf-8")
        cls.style_css = (base_dir / "static" / "style.css").read_text(encoding="utf-8")
        cls.base_dir = base_dir

    def test_侧边栏导航入口与样式缓存版本递增(self) -> None:
        self.assertIn('href="/comfy-deploy"', self.base_html)
        self.assertIn("部署管理", self.base_html)
        self.assertIn("style.css?v=98", self.base_html)
        self.assertIn("window.__wardrobePageCleanup", self.base_html)

    def test_工作台模板包含Hero环境卡四标签与核心交互契约(self) -> None:
        required_snippets = (
            # 顶部 Hero、脚本选择器与右侧环境卡
            "data-cd-script-select",
            "data-cd-open-discover",
            "data-cd-open-register",
            "data-cd-open-create",
            "data-cd-env-card",
            "data-cd-hero-profile",
            "data-cd-hero-app",
            "data-cd-hero-gpu",
            "data-cd-stop-billing",
            # 四个子标签页
            'data-cd-tab="console"',
            'data-cd-tab="visual"',
            'data-cd-tab="source"',
            'data-cd-tab="volume"',
            'data-cd-panel="console"',
            'data-cd-panel="visual"',
            'data-cd-panel="source"',
            'data-cd-panel="volume"',
            # 控制台与 SSE 日志流
            "data-cd-log-output",
            "data-cd-autoscroll",
            "data-cd-stop-stream",
            "data-cd-start-applogs",
            "new EventSource(",
            "/api/comfy-deploy/jobs/",
            "/app-logs/stream",
            # 可视化配置、Diff 预览与乐观锁冲突提示
            "data-cd-gpu-grid",
            "data-cd-scalars-grid",
            "data-cd-node-list",
            "data-cd-models-body",
            "data-cd-preview-diff",
            "data-cd-save-visual",
            "data-cd-diff-dialog",
            "data-cd-diff-viewer",
            "data-cd-visual-conflict",
            "data-cd-source-conflict",
            "err.status === 409 && err.code === 'conflict'",
            # 源码与备份
            "data-cd-source-editor",
            "data-cd-line-gutter",
            "data-cd-backup-list",
            # Volume 与环境配置
            "data-cd-volume-select",
            "data-cd-volume-files-body",
            "data-cd-vol-put-form",
            "data-cd-vol-upload-form",
            "data-cd-config-form",
            "data-cd-profile-list",
        )
        for snippet in required_snippets:
            self.assertIn(snippet, self.deploy_html, f"模板缺少必要契约片段：{snippet}")

    def test_SPA清理钩子释放EventSource定时器与请求且表单控件无持久化id冲突(self) -> None:
        self.assertIn("if (typeof window.__wardrobePageCleanup === 'function') window.__wardrobePageCleanup();", self.deploy_html)
        self.assertIn("window.__wardrobePageCleanup = () => {", self.deploy_html)
        self.assertIn("stopLogStreams(false);", self.deploy_html)
        self.assertIn("state.jobEventSource.close()", self.deploy_html)
        self.assertIn("state.appLogEventSource.close()", self.deploy_html)
        self.assertIn("window.clearTimeout(state.pollTimer)", self.deploy_html)
        self.assertIn("state.activeControllers.forEach(", self.deploy_html)
        self.assertIn("document.removeEventListener('visibilitychange', onVisibilityChange);", self.deploy_html)
        self.assertIn("window.__wardrobePageCleanup = null;", self.deploy_html)

        # base.html 切页会自动按 id 读写 sessionStorage，本页动态表单控件严禁带 id 以防旧缓存覆盖服务端最新源码与哈希
        bad_control_id = re.search(r"<(?:input|select|textarea)\b[^>]*\bid=", self.deploy_html, re.I)
        self.assertIsNone(bad_control_id, f"动态表单控件不应声明 id：{bad_control_id.group(0) if bad_control_id else ''}")
        # base.html 的 execScripts 会重执行容器内所有 <script>，因此数据块必须使用非 script 节点承载
        self.assertNotIn('type="application/json"', self.deploy_html)

    def test_样式表包含控制台终端Diff视图与暗色标签页样式(self) -> None:
        required_selectors = (
            ".cd-page",
            ".cd-hero",
            ".cd-env-card",
            ".cd-stop-billing-btn",
            ".cd-tabs",
            ".cd-tab.is-active",
            ".cd-terminal-output",
            ".cd-log-line.is-err",
            ".cd-gpu-grid",
            ".cd-gpu-card.is-selected",
            ".cd-conflict-banner",
            ".cd-code-wrap",
            ".cd-line-gutter",
            ".cd-code-editor",
            ".cd-diff-viewer",
            ".cd-diff-line.is-add",
            ".cd-diff-line.is-del",
            ".cd-diff-line.is-hunk",
            ".cd-control-card",
            ".cd-warmup-label",
            ".cd-meta-dialog",
            ".cd-field-label-row",
            ".cd-help",
            ".cd-help-trigger",
            ".cd-help-card",
            ".cd-help-card::before",
            ".cd-help-dialog",
            ".cd-help-list",
            ".cd-help-item.is-warn",
        )
        for selector in required_selectors:
            self.assertIn(selector, self.style_css, f"style.css 缺少样式选择器：{selector}")

    def test_部署访问地址两处问号图标与详细说明浮层及样式契约(self) -> None:
        # 主控制台与编辑脚本弹窗两处复用同一问号悬浮说明组件
        self.assertIn("macro deploy_url_help(", self.deploy_html)
        self.assertIn("deploy_url_help('console', 'cdUrlHelpTipConsole')", self.deploy_html)
        self.assertIn("deploy_url_help('dialog', 'cdUrlHelpTipDialog')", self.deploy_html)
        self.assertIn('class="cd-warmup-label"', self.deploy_html)
        self.assertIn('class="folder-dialog cd-meta-dialog"', self.deploy_html)
        self.assertIn('data-cd-url-help-trigger', self.deploy_html)
        self.assertIn('role="tooltip"', self.deploy_html)
        self.assertIn('aria-describedby="{{ tip_id }}"', self.deploy_html)
        # 问号触发按钮不得退化为原生 title 属性提示
        trigger_match = re.search(r"<button\b[^>]*data-cd-url-help-trigger[^>]*>", self.deploy_html)
        self.assertIsNotNone(trigger_match, "缺少问号图标触发按钮")
        self.assertNotIn("title=", trigger_match.group(0))

        # 详细说明五段内容与占位格式示例完整存在
        required_help_snippets = (
            "部署访问地址说明",
            "它是什么",
            "@modal.web_server",
            "https://&lt;workspace&gt;--&lt;app&gt;-comfyui-ui.modal.run",
            "为什么初次登记可能为空",
            "app list",
            "部署上线",
            "强制重建镜像",
            "如何手动获取",
            "modal deploy",
            "Web Endpoints",
            "保存地址",
            "用途说明",
            "冷启动预热",
            "HTTP 200",
            "scaledown_window",
            "打开页面 ↗",
            "注意事项",
            "POST 生成接口",
            "-generate",
            "Modal Profile",
        )
        for snippet in required_help_snippets:
            self.assertIn(snippet, self.deploy_html, f"部署访问地址说明缺少关键内容：{snippet}")

        # 样式需覆盖 hover / focus-visible 触发、悬浮防断层与弹窗防裁剪
        for css_snippet in (
            ".cd-meta-dialog { overflow: visible; }",
            ".cd-help-trigger:hover",
            ".cd-help-trigger:focus-visible",
            ".cd-help:hover .cd-help-card",
            ".cd-help:focus-within .cd-help-card",
            ".cd-help-card::before",
            "user-select: text;",
        ):
            self.assertIn(css_snippet, self.style_css, f"style.css 缺少悬浮卡片关键样式：{css_snippet}")

        # 严禁在模板中泄露真实 Modal 部署域名
        self.assertEqual(re.findall(r"https://[A-Za-z0-9._-]+\.modal\.run", self.deploy_html), [])

    def test_阶段B交付文件为UTF8无BOM且无隐私链接泄露(self) -> None:
        targets = (
            self.base_dir / "templates" / "comfy_deploy.html",
            self.base_dir / "templates" / "base.html",
            self.base_dir / "static" / "style.css",
        )
        for path in targets:
            raw = path.read_bytes()
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), f"文件不应包含 UTF-8 BOM：{path.name}")
            text = raw.decode("utf-8")
            # 占位链接统一使用保留域名，不允许提交任何 Modal 部署主机。
            modal_urls = re.findall(r"https://[A-Za-z0-9._-]+\.modal\.run", text)
            self.assertEqual(modal_urls, [], f"发现部署地址：{path.name}")

    def test_后端模板和测试夹具无部署主机或非公开仓库链接(self) -> None:
        targets = [self.base_dir / name for name in (
            "comfy_deploy_parser.py", "comfy_deploy_service.py", "comfy_deploy_routes.py",
        )] + list((self.base_dir / "tests").glob("*comfy_deploy*"))
        for path in targets:
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"https://[A-Za-z0-9._-]+\.modal\.run", path.name)
            repos = re.findall(r"https://[^\s\"'<>]+\.git", text)
            for repo in repos:
                self.assertTrue(repo.startswith("https://example.invalid/") or repo == "https://github.com/ltdrdata/ComfyUI-Manager.git", f"发现未列明为公开示例的仓库链接：{path.name}")

    def test_页面SSR渲染与前端核心交互接口联调(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "test.db"

            @contextmanager
            def _connect():
                conn = sqlite3.connect(db_path)
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA foreign_keys = ON")
                try:
                    yield conn
                    conn.commit()
                finally:
                    conn.close()

            init_db(db_path)

            script_path = root / "demo_comfyapp.py"
            script_path.write_text(DUAL_GROUP_FIXTURE_LF, encoding="utf-8")

            def _fake_run(cmd, **_kwargs):
                if "--version" in cmd:
                    return SimpleNamespace(returncode=0, stdout="modal client version: 1.5.3\n", stderr="")
                if "profile" in cmd and "current" in cmd:
                    return SimpleNamespace(returncode=0, stdout="demo-profile\n", stderr="")
                if "profile" in cmd and "list" in cmd:
                    return SimpleNamespace(
                        returncode=0,
                        stdout='[{"Profile": "demo-profile", "Workspace": "demo-ws", "Active": true}]',
                        stderr="",
                    )
                return SimpleNamespace(returncode=0, stdout="[]", stderr="")

            service = ComfyDeployService(
                storage_root=root / "comfy_deploy",
                config_path=root / "comfy_deploy_config.json",
                manga_config_path=root / "manga_config.json",
                discovery_parent_dir=root,
                connect_factory=_connect,
                which_fn=lambda name: "C:/mock/modal.EXE" if name == "modal" else None,
                subprocess_run=_fake_run,
            )

            try:
                with patch.object(comfy_deploy_routes, "comfy_deploy_service", service):
                    client = TestClient(app_module.app)
                    reg = client.post(
                        "/api/comfy-deploy/scripts/register",
                        json={"file_path": str(script_path), "name": "前端工作台联调脚本"},
                    )
                    self.assertEqual(reg.status_code, 201)
                    script_id = reg.json()["script"]["id"]

                    # 页面 SSR 包含工作台容器、已登记脚本名称与初始 JSON
                    page = client.get("/comfy-deploy")
                    self.assertEqual(page.status_code, 200)
                    self.assertIn("前端工作台联调脚本", page.text)
                    self.assertIn("data-cd-bootstrap", page.text)
                    # 两处「部署访问地址」区域均渲染问号图标与详细说明浮层，且无真实域名泄露
                    self.assertEqual(len(re.findall(r"<button\b[^>]*data-cd-url-help-trigger", page.text)), 2)
                    self.assertEqual(len(re.findall(r"<div\b[^>]*data-cd-url-help-card", page.text)), 2)
                    self.assertIn('data-cd-url-help="console"', page.text)
                    self.assertIn('data-cd-url-help="dialog"', page.text)
                    self.assertIn('id="cdUrlHelpTipConsole"', page.text)
                    self.assertIn('id="cdUrlHelpTipDialog"', page.text)
                    self.assertEqual(page.text.count("https://&lt;workspace&gt;--&lt;app&gt;-comfyui-ui.modal.run"), 2)
                    self.assertEqual(re.findall(r"https://[A-Za-z0-9._-]+\.modal\.run", page.text), [])

                    # 验证预览 Diff + 乐观锁 409 冲突响应结构符合前端解析约定
                    parsed = client.get(f"/api/comfy-deploy/scripts/{script_id}/parsed").json()
                    stale_hash = parsed["file_hash"]

                    diff_resp = client.post(
                        f"/api/comfy-deploy/scripts/{script_id}/preview-diff",
                        json={"updates": {"scalars": {"gpu_type": "H100"}}},
                    )
                    self.assertEqual(diff_resp.status_code, 200)
                    diff_data = diff_resp.json()
                    self.assertTrue(diff_data["has_changes"])
                    self.assertGreater(diff_data["added_lines"], 0)
                    self.assertIn('+GPU_TYPE = "H100"', diff_data["diff"])

                    # 外部修改脚本后，携带旧哈希保存必须返回 409 conflict + details.current_hash
                    script_path.write_text(
                        script_path.read_text(encoding="utf-8") + "\n# 外部并发修改\n",
                        encoding="utf-8",
                    )
                    conflict_resp = client.post(
                        f"/api/comfy-deploy/scripts/{script_id}/save-visual",
                        json={"updates": {"scalars": {"gpu_type": "H100"}}, "expected_hash": stale_hash},
                    )
                    self.assertEqual(conflict_resp.status_code, 409)
                    err = conflict_resp.json()["error"]
                    self.assertEqual(err["code"], "conflict")
                    self.assertIn("current_hash", err["details"])
            finally:
                service.shutdown()


if __name__ == "__main__":
    unittest.main()
