from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path


class ComfyDeployRuntimeTests(unittest.TestCase):
    def test_执行真实页面脚本验证版本隔离重连和SPA资源释放(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "前端运行验收需要本机已安装的 Node.js")
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run(
            [node, str(root / "tests" / "comfy_deploy_runtime.cjs"), str(root / "templates" / "comfy_deploy.html")],
            capture_output=True, encoding="utf-8", timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("前端运行验收通过", result.stdout)
