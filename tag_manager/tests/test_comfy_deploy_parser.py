from __future__ import annotations

import ast
import unittest

from tag_manager.comfy_deploy_parser import (
    ComfyDeployParseError,
    DEFAULT_GPU_OPTIONS,
    GPU_PRICING,
    apply_visual_updates,
    classify_model_path,
    detect_newline,
    generate_unified_diff,
    parse_script,
    render_default_template,
    validate_python_syntax,
)


# 脱敏双分组脚本夹具（模拟 comfyapp.py 结构，含中文注释、Windows CRLF 与自定义构建函数）
DUAL_GROUP_FIXTURE_LF = '''# -*- coding: utf-8 -*-
"""示例双分组 ComfyUI 部署脚本（脱敏测试夹具）"""
import modal

# GPU 架构映射表：中文注释用于检验多字节 UTF-8 偏移准确性
_GPU_ARCH_MAP = {
    "H100": "9.0",
    "A100": "8.0",
    "L40S": "8.9",
    "L4": "8.9",
}
GPU_TYPE = "L4"  # 行尾中文注释：必须完整保留
GPU_ARCH = _GPU_ARCH_MAP[GPU_TYPE]

SAGE_VERSION = "2.2.0"
COMFYUI_COMMIT = "1111111111111111111111111111111111111111"
KJNODES_COMMIT = "2222222222222222222222222222222222222222"
KREA2EDIT_COMMIT = "3333333333333333333333333333333333333333"
ENCRYPT_VIDEO_NODE_URL = "https://example.invalid/org/demo-encrypt-node.git"

# 自定义节点列表
custom_nodes = [
    "https://example.invalid/org/ComfyUI-Manager.git",
    "https://example.invalid/org/ComfyUI-KJNodes.git",
]


def _build_or_install_sageattention(gpu_arch: str) -> None:
    """自定义构建函数：原地改写配置后必须字节级保持不变。"""
    marker = f"保留构建逻辑-{gpu_arch}-中文校验"
    assert marker.startswith("保留构建逻辑")


def _patch_comfyui_ws_heartbeat() -> None:
    """自定义 WebSocket 补丁：绝不可被意外改动。"""
    return None


vol = modal.Volume.from_name("demo-hf-cache", create_if_missing=True)
sage_wheel_vol = modal.Volume.from_name("demo-sage-wheels", create_if_missing=True)


def _download_models(force_download: bool = False):
    # 基础分组模型清单（三元组格式）
    base_model_configs = [
        # 主模型检查点
        ("https://example.invalid/models/demo_ckpt.safetensors", "demo_ckpt.safetensors", "/root/comfy/ComfyUI/models/checkpoints"),
        # 文本编码器与中文目录说明
        ("https://example.invalid/models/clip_l.safetensors", "clip_l.safetensors", "/root/comfy/ComfyUI/models/text_encoders"),
    ]

    # 扩展分组模型清单（含内部手写注释）
    h3_model_configs = [
        # 视频扩散模型（保持未改动分组注释不被破坏）
        ("https://example.invalid/models/video_dit.safetensors", "video_dit.safetensors", "/root/comfy/ComfyUI/models/diffusion_models/video"),
        ("https://example.invalid/models/demo_vae.safetensors", "demo_vae.safetensors", "/root/comfy/ComfyUI/models/vae"),
        ("https://example.invalid/models/style_lora.safetensors", "style_lora.safetensors", "/root/comfy/ComfyUI/models/loras"),
    ]
    return base_model_configs + h3_model_configs


app = modal.App(name="demo-comfyapp", image=None)


@app.function(volumes={"/cache": vol}, timeout=3600)
def run_download(force_download: bool = False):
    return _download_models(force_download=force_download)


@app.cls(
    gpu=GPU_TYPE,
    volumes={"/cache": vol},
    timeout=3600,
    scaledown_window=300,
)
class ComfyUI:
    pass
'''

DUAL_GROUP_FIXTURE_CRLF = DUAL_GROUP_FIXTURE_LF.replace("\n", "\r\n")


# 脱敏单分组字典脚本夹具（模拟 comfyapp_shared.py 结构）
SINGLE_GROUP_DICT_FIXTURE = '''"""示例单分组字典风格部署脚本（脱敏测试夹具）"""
import modal

APP_NAME = "demo-shared-comfyui"
VOLUME_NAME = "demo-shared-cache"
GPU_TYPE = "A100-40GB"
FUNCTION_TIMEOUT_SECONDS = 1800
SCALEDOWN_WINDOW_SECONDS = 180

custom_nodes = [
    "https://example.invalid/org/ComfyUI-VideoHelperSuite.git",
]

vol = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)
app = modal.App(name=APP_NAME)


def download_models():
    model_configs = [
        {
            "url": "https://example.invalid/models/shared_ckpt.safetensors",
            "filename": "shared_ckpt.safetensors",
            "comfy_path": "/root/comfy/ComfyUI/models/checkpoints",
        },
        {
            "url": "https://example.invalid/models/custom_upscaler.pth",
            "filename": "custom_upscaler.pth",
            "comfy_path": "/root/comfy/ComfyUI/models/upscale_models",
        },
    ]
    return model_configs


@app.cls(
    gpu=GPU_TYPE,
    volumes={"/cache": vol},
    timeout=FUNCTION_TIMEOUT_SECONDS,
    scaledown_window=SCALEDOWN_WINDOW_SECONDS,
)
class ComfyUI:
    pass
'''


class ComfyDeployParserTests(unittest.TestCase):
    def test_GPU官方价格显存与B300预设(self):
        rates = {
            "T4": (0.000150, 16), "L4": (0.000206, 24), "A10": (0.000275, 24),
            "A10G": (0.000275, 24), "L40S": (0.000553, 48), "A100": (0.000608, 40),
            "A100-40GB": (0.000608, 40), "A100-80GB": (0.000747, 80),
            "RTX-PRO-6000": (0.000942, 96), "H100": (0.001192, 80),
            "H200": (0.001386, 141), "B200": (0.002081, 192), "B300": (0.002497, 288),
        }
        self.assertIn("B300", DEFAULT_GPU_OPTIONS)
        parsed = parse_script('GPU_TYPE = "B300"\n')
        self.assertIn("B300", parsed["gpu_options"])
        self.assertEqual(parsed["gpu_pricing"], GPU_PRICING)
        for name, (rate, memory) in rates.items():
            with self.subTest(gpu=name):
                self.assertEqual(GPU_PRICING[name]["usd_per_second"], rate)
                self.assertEqual(GPU_PRICING[name]["memory_gb"], memory)
        self.assertEqual(GPU_PRICING["B300"]["architecture"], "sm_103")

    def test_公开模板节点清单实际接入镜像构建并可本地模拟执行(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        import tempfile
        from pathlib import Path

        tree = ast.parse(render_default_template())
        installer = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_install_custom_nodes")
        self.assertTrue(any(isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "run_function" and any(isinstance(a, ast.Name) and a.id == installer.name for a in n.args) for n in ast.walk(tree)))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dependency = root / "demo-node"
            dependency.mkdir()
            (dependency / "requirements.txt").write_text("示例依赖", encoding="utf-8")
            (dependency / "install.py").write_text("# 节点初始化", encoding="utf-8")
            runner = Mock()
            namespace = {
                "Path": lambda _path: root,
                "subprocess": SimpleNamespace(run=runner),
                "sys": SimpleNamespace(executable="测试解释器"),
                "custom_nodes": ["https://example.invalid/demo-node.git", "https://example.invalid/new-node.git", "demo-registry-node"],
            }
            exec(compile(ast.Module(body=[installer], type_ignores=[]), "公开模板节点安装测试", "exec"), namespace)
            namespace[installer.name]()
            commands = [c.args[0] for c in runner.call_args_list]
            self.assertEqual(len(commands), 4)
            self.assertEqual(commands[0][:4], ["测试解释器", "-m", "pip", "install"])
            self.assertEqual(commands[1][0], "测试解释器")
            self.assertEqual(commands[2][:2], ["git", "clone"])
            self.assertEqual(commands[3][-2:], ["demo-registry-node", "--exit-on-fail"])
            self.assertTrue(all(c.kwargs["check"] for c in runner.call_args_list))

    def test_列表增删改保留全部注释未修改条目混合格式和扩展字段(self):
        import io
        import tokenize

        source = '''# 文件头
custom_nodes = [
    # 分类说明
    "甲",  # 第一项
    "乙",  # 第二项
]
def download():
    model_configs = [
        {"url": "", "filename": "甲", "comfy_path": "models/vae", "extra": 7},  # 保留扩展字段
        (None, # 条目内部注释
         "乙", "models/loras"),
        {"url": "", "filename": "丙", "path": "models/vae"},
    ]
    return model_configs  # 未改动上下文
'''
        for newline in ("\n", "\r\n"):
            original = source.replace("\n", newline)
            result, _ = apply_visual_updates(original, {
                "custom_nodes": ["乙", "丙"],
                "model_groups": {"model_configs": [
                    {"url": "", "filename": "新甲", "path": "models/vae"},
                    {"url": "", "filename": "丙", "path": "models/vae"},
                ]},
            })
            comments = lambda text: [t.string for t in tokenize.generate_tokens(io.StringIO(text).readline) if t.type == tokenize.COMMENT]
            self.assertEqual(comments(original), comments(result))
            self.assertIn('"extra": 7', result)
            self.assertIn('{"url": "", "filename": "丙", "path": "models/vae"}', result)
            self.assertIn('return model_configs  # 未改动上下文', result)
            self.assertEqual(parse_script(result)["custom_nodes"], ["乙", "丙"])
            self.assertEqual([i["filename"] for i in parse_script(result)["model_groups"][0]["items"]], ["新甲", "丙"])
            if newline == "\r\n":
                self.assertNotIn("\n", result.replace("\r\n", ""))
            items = parse_script(original)["model_groups"][0]["items"]
            reordered, _ = apply_visual_updates(original, {"model_groups": {"model_configs": list(reversed(items))}})
            self.assertEqual(comments(original), comments(reordered))
            self.assertIn('"extra": 7', reordered)
            self.assertEqual([i["filename"] for i in parse_script(reordered)["model_groups"][0]["items"]], ["丙", "乙", "甲"])

    def test_节点列表空表单行无尾逗号重复项与重排均可往返(self):
        import itertools

        for before in ([], ["甲"], ["甲", "乙", "甲"]):
            for multiline in (False, True, "括号"):
                literal = repr(before) if not multiline else "[\n    # 必须保留\n    " + ",\n    ".join(("(" + repr(i) + ")") if multiline == "括号" else repr(i) for i in before) + "\n]"
                source = "custom_nodes = " + literal + "\n"
                for length in range(4):
                    for after in itertools.product(("甲", "乙"), repeat=length):
                        result, _ = apply_visual_updates(source, {"custom_nodes": list(after)})
                        self.assertEqual(parse_script(result)["custom_nodes"], list(after))
                        if multiline:
                            self.assertIn("# 必须保留", result)

    def test_隐式拼接字符串内含注释时拒绝覆写(self):
        source = 'custom_nodes = [("甲"  # 保留说明\n "乙")]\n'
        with self.assertRaises(ComfyDeployParseError) as ctx:
            apply_visual_updates(source, {"custom_nodes": ["丙"]})
        self.assertEqual(ctx.exception.code, "readonly_field")

    def test_解析双分组三元组脚本含中文与CRLF(self):
        parsed = parse_script(DUAL_GROUP_FIXTURE_CRLF)

        self.assertEqual(parsed["newline"], "CRLF")
        self.assertEqual(parsed["scalars"]["gpu_type"], "L4")
        self.assertEqual(parsed["scalars"]["app_name"], "demo-comfyapp")
        # 应准确锁定挂载到 /cache 的主 Volume，而非 sage_wheel_vol
        self.assertEqual(parsed["scalars"]["volume_name"], "demo-hf-cache")
        self.assertEqual(parsed["scalars"]["sage_version"], "2.2.0")
        self.assertEqual(parsed["scalars"]["comfyui_commit"], "1111111111111111111111111111111111111111")
        self.assertEqual(parsed["scalars"]["kjnodes_commit"], "2222222222222222222222222222222222222222")
        self.assertEqual(parsed["scalars"]["krea2edit_commit"], "3333333333333333333333333333333333333333")
        self.assertEqual(parsed["scalars"]["encrypt_video_node_url"], "https://example.invalid/org/demo-encrypt-node.git")
        self.assertEqual(parsed["scalars"]["timeout_seconds"], 3600)
        self.assertEqual(parsed["scalars"]["scaledown_window_seconds"], 300)

        self.assertTrue(parsed["has_gpu_arch_map"])
        self.assertEqual(parsed["gpu_arch_map"]["H100"], "9.0")
        self.assertEqual(parsed["gpu_options"], ["H100", "A100", "L40S", "L4"])
        self.assertTrue(parsed["has_run_download"])
        self.assertTrue(parsed["run_download_supports_force"])

        self.assertEqual(len(parsed["custom_nodes"]), 2)
        self.assertEqual(parsed["model_mode"], "multi_group")
        self.assertEqual(len(parsed["model_groups"]), 2)
        self.assertEqual(parsed["total_models"], 5)
        self.assertEqual(parsed["category_counts"]["checkpoints"], 1)
        self.assertEqual(parsed["category_counts"]["text_encoders"], 1)
        self.assertEqual(parsed["category_counts"]["diffusion_models"], 1)
        self.assertEqual(parsed["category_counts"]["vae"], 1)
        self.assertEqual(parsed["category_counts"]["loras"], 1)

    def test_原地改写双分组脚本保留注释与自定义函数且不破坏CRLF(self):
        new_source, diff_info = apply_visual_updates(
            DUAL_GROUP_FIXTURE_CRLF,
            {
                "scalars": {
                    "gpu_type": "H100",
                    "app_name": "demo-comfyapp-v2",
                    "volume_name": "demo-hf-cache-v2",
                    "sage_version": "2.3.0",
                    "scaledown_window_seconds": 600,
                    "timeout_seconds": 7200,
                },
                "custom_nodes": [
                    "https://example.invalid/org/ComfyUI-Manager.git",
                    "https://example.invalid/org/ComfyUI-中文节点.git",
                ],
                "model_groups": [
                    {
                        "name": "base_model_configs",
                        "items": [
                            {
                                "url": "https://example.invalid/models/demo_ckpt.safetensors",
                                "filename": "demo_ckpt.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/checkpoints",
                            },
                            {
                                "url": "https://example.invalid/models/新模型_中文.safetensors",
                                "filename": "新模型_中文.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/loras/角色",
                            },
                            {
                                "url": None,
                                "filename": "manual_local_lora.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/loras",
                            },
                            {
                                "url": "",
                                "filename": "manual_empty_url_lora.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/loras",
                            },
                        ],
                    },
                    # h3_model_configs 保持原样，验证不触发无关改动并保留内部注释
                    {
                        "name": "h3_model_configs",
                        "items": [
                            {
                                "url": "https://example.invalid/models/video_dit.safetensors",
                                "filename": "video_dit.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/diffusion_models/video",
                            },
                            {
                                "url": "https://example.invalid/models/demo_vae.safetensors",
                                "filename": "demo_vae.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/vae",
                            },
                            {
                                "url": "https://example.invalid/models/style_lora.safetensors",
                                "filename": "style_lora.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/loras",
                            },
                        ],
                    },
                ],
            },
        )

        # 语法必须完全合法
        ast.parse(new_source)
        self.assertTrue(diff_info["has_changes"])
        self.assertGreater(diff_info["added_lines"], 0)
        self.assertGreater(diff_info["removed_lines"], 0)

        # 必须保持 Windows CRLF 换行风格，且不能混入孤立 LF
        self.assertEqual(detect_newline(new_source), "\r\n")
        self.assertNotIn("\n", new_source.replace("\r\n", ""))

        # 行尾中文注释、自定义构建函数、WebSocket 补丁及未改动分组内部注释必须原封不动
        self.assertIn('GPU_TYPE = "H100"  # 行尾中文注释：必须完整保留', new_source)
        self.assertIn('def _build_or_install_sageattention(gpu_arch: str) -> None:', new_source)
        self.assertIn('marker = f"保留构建逻辑-{gpu_arch}-中文校验"', new_source)
        self.assertIn('def _patch_comfyui_ws_heartbeat() -> None:', new_source)
        self.assertIn('# 视频扩散模型（保持未改动分组注释不被破坏）', new_source)
        self.assertIn('sage_wheel_vol = modal.Volume.from_name("demo-sage-wheels", create_if_missing=True)', new_source)

        # 重新解析核验新值
        reparsed = parse_script(new_source)
        self.assertEqual(reparsed["scalars"]["gpu_type"], "H100")
        self.assertEqual(reparsed["scalars"]["app_name"], "demo-comfyapp-v2")
        self.assertEqual(reparsed["scalars"]["volume_name"], "demo-hf-cache-v2")
        self.assertEqual(reparsed["scalars"]["sage_version"], "2.3.0")
        self.assertEqual(reparsed["scalars"]["scaledown_window_seconds"], 600)
        self.assertEqual(reparsed["scalars"]["timeout_seconds"], 7200)
        self.assertEqual(
            reparsed["custom_nodes"],
            [
                "https://example.invalid/org/ComfyUI-Manager.git",
                "https://example.invalid/org/ComfyUI-中文节点.git",
            ],
        )
        base_group = next(g for g in reparsed["model_groups"] if g["name"] == "base_model_configs")
        self.assertEqual(base_group["items"][1]["filename"], "新模型_中文.safetensors")
        self.assertEqual(base_group["items"][1]["category"], "loras")
        self.assertTrue(base_group["items"][2]["url_is_none"])
        self.assertIn('(None, "manual_local_lora.safetensors"', new_source)
        self.assertFalse(base_group["items"][3]["url_is_none"])
        self.assertEqual(base_group["items"][3]["url"], "")
        self.assertIn('("", "manual_empty_url_lora.safetensors"', new_source)

    def test_解析与改写单分组字典风格脚本(self):
        parsed = parse_script(SINGLE_GROUP_DICT_FIXTURE)
        self.assertEqual(parsed["newline"], "LF")
        self.assertFalse(parsed["has_gpu_arch_map"])
        self.assertEqual(parsed["gpu_options"], list(DEFAULT_GPU_OPTIONS))
        self.assertFalse(parsed["has_run_download"])
        self.assertEqual(parsed["model_mode"], "single_group")
        self.assertEqual(parsed["model_groups"][0]["item_format"], "dict")
        self.assertEqual(parsed["scalars"]["app_name"], "demo-shared-comfyui")
        self.assertEqual(parsed["scalars"]["volume_name"], "demo-shared-cache")
        self.assertEqual(parsed["scalars"]["timeout_seconds"], 1800)
        self.assertEqual(parsed["scalars"]["scaledown_window_seconds"], 180)
        self.assertEqual(parsed["category_counts"]["upscale_models"], 1)

        updated, diff_info = apply_visual_updates(
            SINGLE_GROUP_DICT_FIXTURE,
            {
                "scalars": {
                    "gpu_type": "L40S",
                    "app_name": "demo-shared-updated",
                    "volume_name": "demo-shared-cache-v2",
                    "timeout_seconds": 2400,
                    "scaledown_window_seconds": 240,
                },
                "model_groups": [
                    {
                        "name": "model_configs",
                        "items": [
                            {
                                "url": "https://example.invalid/models/new_vae.safetensors",
                                "filename": "new_vae.safetensors",
                                "comfy_path": "/root/comfy/ComfyUI/models/vae",
                            }
                        ],
                    }
                ],
            },
        )
        ast.parse(updated)
        self.assertTrue(diff_info["has_changes"])
        self.assertEqual(detect_newline(updated), "\n")
        # 顶层常量应被原地更新，而不是覆盖 @app.cls 里的变量引用
        self.assertIn('APP_NAME = "demo-shared-updated"', updated)
        self.assertIn('VOLUME_NAME = "demo-shared-cache-v2"', updated)
        self.assertIn("FUNCTION_TIMEOUT_SECONDS = 2400", updated)
        self.assertIn("SCALEDOWN_WINDOW_SECONDS = 240", updated)
        self.assertIn("timeout=FUNCTION_TIMEOUT_SECONDS", updated)
        # 字典风格必须保留
        self.assertIn('"comfy_path": "/root/comfy/ComfyUI/models/vae"', updated)

        reparsed = parse_script(updated)
        self.assertEqual(reparsed["model_groups"][0]["item_format"], "dict")
        self.assertEqual(reparsed["total_models"], 1)
        self.assertEqual(reparsed["category_counts"]["vae"], 1)

    def test_非法卡型与非法参数被拦截(self):
        with self.assertRaises(ComfyDeployParseError) as ctx:
            apply_visual_updates(
                DUAL_GROUP_FIXTURE_LF,
                {"scalars": {"gpu_type": "GTX-9999"}},
            )
        self.assertEqual(ctx.exception.code, "invalid_gpu_type")

        with self.assertRaises(ComfyDeployParseError) as ctx_timeout:
            apply_visual_updates(
                DUAL_GROUP_FIXTURE_LF,
                {"scalars": {"scaledown_window_seconds": 0}},
            )
        self.assertEqual(ctx_timeout.exception.code, "invalid_scalar")

        with self.assertRaises(ComfyDeployParseError) as ctx_model:
            apply_visual_updates(
                DUAL_GROUP_FIXTURE_LF,
                {
                    "model_groups": [
                        {
                            "name": "base_model_configs",
                            "items": [{"url": "https://example.invalid/x.safetensors", "filename": "", "comfy_path": "/models/loras"}],
                        }
                    ]
                },
            )
        self.assertEqual(ctx_model.exception.code, "invalid_model_item")

        with self.assertRaises(ComfyDeployParseError) as ctx_path:
            apply_visual_updates(
                DUAL_GROUP_FIXTURE_LF,
                {
                    "model_groups": [
                        {
                            "name": "base_model_configs",
                            "items": [{"url": "https://example.invalid/x.safetensors", "filename": "x.safetensors", "comfy_path": ""}],
                        }
                    ]
                },
            )
        self.assertEqual(ctx_path.exception.code, "invalid_model_item")

    def test_语法错误脚本校验拦截(self):
        broken = '# 中文注释\ndef broken(:\n    pass\n'
        with self.assertRaises(ComfyDeployParseError) as ctx:
            validate_python_syntax(broken)
        self.assertEqual(ctx.exception.code, "syntax_error")
        self.assertEqual(ctx.exception.lineno, 2)

    def test_公开新建模板合法且不含私仓信息(self):
        template = render_default_template(
            app_name="public-demo-app",
            volume_name="public-demo-vol",
            gpu_type="L40S",
            timeout_seconds=2400,
            scaledown_window_seconds=420,
        )
        ast.parse(template)
        parsed = parse_script(template)
        self.assertEqual(parsed["scalars"]["app_name"], "public-demo-app")
        self.assertEqual(parsed["scalars"]["volume_name"], "public-demo-vol")
        self.assertEqual(parsed["scalars"]["gpu_type"], "L40S")
        self.assertEqual(parsed["scalars"]["timeout_seconds"], 2400)
        self.assertEqual(parsed["scalars"]["scaledown_window_seconds"], 420)
        self.assertTrue(parsed["has_run_download"])
        self.assertNotIn("private_", template.lower())
        self.assertNotIn("shiratamakeki", template.lower())

    def test_顶层星号合并双分组与类型标注单分组解析改写(self):
        top_level_dual = '''import modal
GPU_TYPE = "H100"
base_model_configs = [
    ("https://example.invalid/m/base.safetensors", "base.safetensors", "models/checkpoints/base.safetensors"),
]
h3_model_configs = [
    ("https://example.invalid/m/h3.safetensors", "h3.safetensors", "models/unet/h3.safetensors"),
]
model_configs = [*base_model_configs, *h3_model_configs]
vol = modal.Volume.from_name("top-dual-vol", create_if_missing=True)
app = modal.App(name="top-dual-app")
'''
        parsed_dual = parse_script(top_level_dual)
        self.assertEqual(parsed_dual["model_mode"], "multi_group")
        self.assertEqual([g["name"] for g in parsed_dual["model_groups"]], ["base_model_configs", "h3_model_configs"])
        self.assertEqual(parsed_dual["category_counts"]["diffusion_models"], 1)

        updated_dual, _ = apply_visual_updates(
            top_level_dual,
            {
                "model_groups": {
                    "base_model_configs": [
                        {
                            "url": "https://example.invalid/m/base2.safetensors",
                            "filename": "base2.safetensors",
                            "path": "models/checkpoints/base2.safetensors",
                        }
                    ]
                }
            },
        )
        ast.parse(updated_dual)
        self.assertIn("model_configs = [*base_model_configs, *h3_model_configs]", updated_dual)
        self.assertIn("base2.safetensors", updated_dual)

        top_level_typed_empty = '''import modal
from typing import TypedDict
class ModelConfig(TypedDict):
    url: str
    filename: str
    path: str
GPU_TYPE = "L40S"
model_configs: list[ModelConfig] = []
app = modal.App(name="typed-empty-app")
'''
        parsed_empty = parse_script(top_level_typed_empty)
        self.assertEqual(parsed_empty["model_mode"], "single_group")
        self.assertEqual(parsed_empty["model_groups"][0]["item_format"], "dict")
        updated_empty, _ = apply_visual_updates(
            top_level_typed_empty,
            {
                "model_groups": [
                    {
                        "name": "model_configs",
                        "items": [
                            {
                                "url": "https://example.invalid/m/clip.safetensors",
                                "filename": "clip.safetensors",
                                "path": "models/text_encoders/clip.safetensors",
                            }
                        ],
                    }
                ]
            },
        )
        ast.parse(updated_empty)
        self.assertIn('"path": "models/text_encoders/clip.safetensors"', updated_empty)

    def test_模型路径分类与Diff工具(self):
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/checkpoints/sdxl")[0], "checkpoints")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/unet")[0], "diffusion_models")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/clip")[0], "text_encoders")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/clip_vision")[0], "clip_vision")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/vae")[0], "vae")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/loras/角色")[0], "loras")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/controlnet")[0], "controlnet")
        self.assertEqual(classify_model_path("/root/comfy/ComfyUI/models/custom_misc")[0], "other")

        no_diff = generate_unified_diff("a = 1\n", "a = 1\n")
        self.assertFalse(no_diff["has_changes"])
        self.assertEqual(no_diff["diff"], "")


if __name__ == "__main__":
    unittest.main()
