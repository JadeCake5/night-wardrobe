from __future__ import annotations

import argparse
import importlib.util
import os
import sys
from pathlib import Path
from typing import Sequence

# Electron 工作树或安装目录不一定名为 tag_manager，直接启动本文件时显式注册包。
if not __package__:
    package_dir = Path(__file__).resolve().parent
    spec = importlib.util.spec_from_file_location(
        "tag_manager", package_dir / "__init__.py",
        submodule_search_locations=[str(package_dir)],
    )
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载夜之主衣柜应用包")
    package = importlib.util.module_from_spec(spec)
    sys.modules["tag_manager"] = package
    spec.loader.exec_module(package)
    __package__ = "tag_manager"

import uvicorn


PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765


def _env_flag(name: str) -> bool:
    """将环境变量解析为布尔开关，支持 1/true/yes（大小写不敏感）。"""
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")


def _default_host() -> str:
    """读取默认监听地址，优先使用 WARDROBE_HOST。"""
    return os.environ.get("WARDROBE_HOST", "").strip() or DEFAULT_HOST


def build_parser() -> argparse.ArgumentParser:
    """构造命令行参数解析器，兼顾传统启动脚本与 Electron Sidecar 模式。"""
    parser = argparse.ArgumentParser(
        prog="tag_manager.run",
        description="启动夜之主衣柜后端服务（支持命令行参数与环境变量配置）",
    )
    parser.add_argument(
        "--host",
        default=_default_host(),
        help="服务监听地址，默认读取 WARDROBE_HOST 或 127.0.0.1",
    )
    parser.add_argument(
        "--port",
        default=os.environ.get("WARDROBE_PORT", "").strip() or str(DEFAULT_PORT),
        help="服务监听端口，默认读取 WARDROBE_PORT 或 8765",
    )
    parser.add_argument(
        "--no-reload",
        action="store_true",
        default=_env_flag("WARDROBE_NO_RELOAD"),
        help="关闭热重载并单进程运行，适用于 Electron 桌面 Sidecar 模式（默认读取 WARDROBE_NO_RELOAD）",
    )
    return parser


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """解析并校验启动参数。"""
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        args.port = int(args.port)
    except ValueError:
        parser.error("无效端口号：端口必须是 1 到 65535 之间的整数")
    if not (1 <= args.port <= 65535):
        parser.error(f"无效端口号：{args.port}，端口必须在 1 到 65535 之间")
    return args


def main(argv: Sequence[str] | None = None) -> None:
    """按参数启动 Uvicorn 服务；关闭热重载时直接传入 app 实例避免产生 reloader 子进程。"""
    args = parse_args(argv)
    if args.no_reload:
        from .app import app

        uvicorn.run(
            app,
            host=args.host,
            port=args.port,
            reload=False,
        )
        return

    uvicorn.run(
        "tag_manager.app:app",
        host=args.host,
        port=args.port,
        reload=True,
        reload_dirs=[str(PACKAGE_DIR)],
    )


if __name__ == "__main__":
    main()
