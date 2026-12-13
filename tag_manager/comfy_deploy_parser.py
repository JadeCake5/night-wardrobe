from __future__ import annotations

import ast
import difflib
import io
import json
import re
import tokenize
from dataclasses import dataclass
from typing import Any, Callable

# 当脚本未定义 _GPU_ARCH_MAP 时提供的常用 Modal GPU 预设选项
DEFAULT_GPU_OPTIONS: tuple[str, ...] = (
    "T4",
    "L4",
    "A10G",
    "L40S",
    "A100",
    "A100-40GB",
    "A100-80GB",
    "H100",
    "H200",
    "B200",
    "B300",
    "RTX-PRO-6000",
)

GPU_PRICING: dict[str, dict[str, Any]] = {
    "T4": {"usd_per_second": 0.000150, "memory_gb": 16, "architecture": "sm_75"},
    "L4": {"usd_per_second": 0.000206, "memory_gb": 24, "architecture": "sm_89"},
    "A10": {"usd_per_second": 0.000275, "memory_gb": 24, "architecture": "sm_86"},
    "A10G": {"usd_per_second": 0.000275, "memory_gb": 24, "architecture": "sm_86"},
    "L40S": {"usd_per_second": 0.000553, "memory_gb": 48, "architecture": "sm_89"},
    "A100": {"usd_per_second": 0.000608, "memory_gb": 40, "architecture": "sm_80"},
    "A100-40GB": {"usd_per_second": 0.000608, "memory_gb": 40, "architecture": "sm_80"},
    "A100-80GB": {"usd_per_second": 0.000747, "memory_gb": 80, "architecture": "sm_80"},
    "RTX-PRO-6000": {"usd_per_second": 0.000942, "memory_gb": 96, "architecture": "sm_120"},
    "H100": {"usd_per_second": 0.001192, "memory_gb": 80, "architecture": "sm_90"},
    "H200": {"usd_per_second": 0.001386, "memory_gb": 141, "architecture": "sm_90"},
    "B200": {"usd_per_second": 0.002081, "memory_gb": 192, "architecture": "sm_100"},
    "B300": {"usd_per_second": 0.002497, "memory_gb": 288, "architecture": "sm_103"},
}

# 模型路径分类映射表（按顺序匹配目录关键字）
MODEL_CATEGORY_RULES: tuple[tuple[tuple[str, ...], str, str], ...] = (
    (("models/checkpoints/", "checkpoints/"), "checkpoints", "主模型 (checkpoints)"),
    (
        ("models/diffusion_models/", "diffusion_models/", "models/unet/", "unet/"),
        "diffusion_models",
        "扩散模型 (diffusion_models)",
    ),
    (
        ("models/text_encoders/", "text_encoders/", "models/clip/", "clip/"),
        "text_encoders",
        "文本编码器 (text_encoders)",
    ),
    (("models/vae/", "vae/"), "vae", "VAE (vae)"),
    (("models/loras/", "loras/"), "loras", "LoRA (loras)"),
    (("models/clip_vision/", "clip_vision/"), "clip_vision", "视觉编码器 (clip_vision)"),
    (("models/controlnet/", "controlnet/"), "controlnet", "ControlNet (controlnet)"),
    (("models/upscale_models/", "upscale_models/"), "upscale_models", "放大模型 (upscale_models)"),
    (("models/embeddings/", "embeddings/"), "embeddings", "词嵌入 (embeddings)"),
)

MODEL_CATEGORY_LABELS: dict[str, str] = {
    code: label for _prefixes, code, label in MODEL_CATEGORY_RULES
}
MODEL_CATEGORY_LABELS["other"] = "其他"

# 常见模型分组变量名对应的中文友好名称
MODEL_GROUP_LABELS: dict[str, str] = {
    "base_model_configs": "基础模型组 (base_model_configs)",
    "h3_model_configs": "H3 扩展模型组 (h3_model_configs)",
    "model_configs": "模型清单 (model_configs)",
}

# 与 CPython 词法分析器保持一致的行切分正则（仅将 \r\n、\r、\n 视为换行）
_LINE_SPLIT_RE = re.compile(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+")

# 顶层标量常量映射：前端标准字段名 -> (脚本常量名, 期望类型)
_TOP_LEVEL_SCALAR_SPECS: tuple[tuple[str, str, str], ...] = (
    ("gpu_type", "GPU_TYPE", "str"),
    ("sage_version", "SAGE_VERSION", "str"),
    ("comfyui_commit", "COMFYUI_COMMIT", "str"),
    ("kjnodes_commit", "KJNODES_COMMIT", "str"),
    ("krea2edit_commit", "KREA2EDIT_COMMIT", "str"),
    ("encrypt_video_node_url", "ENCRYPT_VIDEO_NODE_URL", "str"),
    ("comfyui_port", "COMFYUI_PORT", "int"),
)


class ComfyDeployParseError(RuntimeError):
    """ComfyApp 部署脚本解析或改写异常。"""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        lineno: int | None = None,
        offset: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.lineno = lineno
        self.offset = offset


@dataclass(frozen=True)
class _EditSpan:
    """待应用的源码字符区间替换操作。"""

    start: int
    end: int
    replacement: str
    field: str


class _SourceIndex:
    """将 Python AST 的 (1-based lineno, UTF-8 byte col_offset) 精确映射为源码字符索引。"""

    def __init__(self, source: str) -> None:
        self.source = source
        self.lines: list[str] = _LINE_SPLIT_RE.findall(source)
        self._line_starts: list[int] = []
        self._line_bytes: list[bytes] = []
        cursor = 0
        for line in self.lines:
            self._line_starts.append(cursor)
            self._line_bytes.append(line.encode("utf-8"))
            cursor += len(line)

    def char_offset(self, lineno: int, byte_col: int) -> int:
        if lineno < 1 or lineno > len(self.lines):
            raise ComfyDeployParseError("offset_out_of_range", f"AST 行号越界：第 {lineno} 行")
        line_bytes = self._line_bytes[lineno - 1]
        if byte_col < 0 or byte_col > len(line_bytes):
            raise ComfyDeployParseError(
                "offset_out_of_range",
                f"AST 列字节偏移越界：第 {lineno} 行第 {byte_col} 字节",
            )
        prefix = line_bytes[:byte_col].decode("utf-8")
        return self._line_starts[lineno - 1] + len(prefix)

    def node_span(self, node: ast.AST) -> tuple[int, int]:
        lineno = getattr(node, "lineno", None)
        col_offset = getattr(node, "col_offset", None)
        end_lineno = getattr(node, "end_lineno", None)
        end_col_offset = getattr(node, "end_col_offset", None)
        if None in (lineno, col_offset, end_lineno, end_col_offset):
            raise ComfyDeployParseError("missing_location", "AST 节点缺少行列位置信息，无法安全原地改写")
        start = self.char_offset(int(lineno), int(col_offset))
        end = self.char_offset(int(end_lineno), int(end_col_offset))
        return start, end

    def node_indent(self, node: ast.AST) -> str:
        """获取节点所在行的前导缩进空白。"""
        lineno = getattr(node, "lineno", 1)
        if 1 <= lineno <= len(self.lines):
            line = self.lines[lineno - 1]
            match = re.match(r"^[ \t]*", line)
            return match.group(0) if match else ""
        return ""


@dataclass
class _ScalarBinding:
    """记录单个标量配置在源码中的绑定信息与可编辑 AST 节点。"""

    field: str
    value: Any
    value_node: ast.AST
    value_type: str  # "str" 或 "int"
    source_kind: str  # "constant" / "modal_app_arg" / "volume_arg" / "cls_kwarg"
    symbol_name: str = ""


@dataclass
class _ModelGroupBinding:
    """记录模型清单分组在源码中的 AST 绑定信息。"""

    name: str
    label: str
    list_node: ast.List
    item_format: str  # "tuple" 或 "dict"
    path_key: str  # 字典格式时记录路径键名（"path" 或 "comfy_path"）
    items: list[dict[str, Any]]
    editable: bool
    indent: str
    close_indent: str = ""


@dataclass
class _ParsedScriptInternal:
    """内部解析上下文，包含结构化结果与用于原地改写的 AST 节点定位。"""

    tree: ast.Module
    index: _SourceIndex
    newline: str
    scalars: dict[str, _ScalarBinding]
    gpu_arch_map: dict[str, str]
    gpu_options: list[str]
    has_gpu_arch_map: bool
    volumes: list[dict[str, Any]]
    custom_nodes_node: ast.List | None
    custom_nodes: list[str]
    custom_nodes_editable: bool
    custom_nodes_indent: str
    model_mode: str  # "multi_group" / "single_group" / "none"
    model_groups: list[_ModelGroupBinding]
    has_run_download: bool
    run_download_supports_force: bool
    max_containers: int | None
    warnings: list[str]


def detect_newline(source: str) -> str:
    """检测源码主要换行符风格，优先保留原文件 CRLF 或 LF。"""
    crlf_pos = source.find("\r\n")
    lf_pos = source.find("\n")
    if crlf_pos != -1 and (lf_pos == -1 or crlf_pos < lf_pos):
        return "\r\n"
    return "\n"


def validate_python_syntax(source: str) -> ast.Module:
    """使用标准库 ast 强制校验 Python 源码语法，失败时抛出带行号的中文异常。"""
    try:
        return ast.parse(source)
    except SyntaxError as exc:
        line_hint = f"第 {exc.lineno} 行" if exc.lineno else "未知行"
        detail = exc.msg or "语法不合法"
        raise ComfyDeployParseError(
            "syntax_error",
            f"Python 语法校验失败（{line_hint}）：{detail}",
            lineno=exc.lineno,
            offset=exc.offset,
        ) from exc


def classify_model_path(path: str) -> tuple[str, str]:
    """根据 ComfyUI 模型路径自动识别模型分类与中文标签（兼容目录路径与含文件名路径）。"""
    normalized = str(path or "").strip().replace("\\", "/").strip("/").lower()
    if not normalized:
        return "other", MODEL_CATEGORY_LABELS["other"]
    with_slashes = f"/{normalized}/"
    for prefixes, code, label in MODEL_CATEGORY_RULES:
        for prefix in prefixes:
            if f"/{prefix}" in with_slashes:
                return code, label
    return "other", MODEL_CATEGORY_LABELS["other"]


def _format_py_str(value: str) -> str:
    """将字符串序列化为保留 UTF-8 中文可读性的标准双引号 Python 字面量。"""
    return json.dumps(str(value), ensure_ascii=False)


def _is_str_constant(node: ast.AST | None) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, str)


def _is_int_constant(node: ast.AST | None) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, int) and not isinstance(node.value, bool)


def _is_none_constant(node: ast.AST | None) -> bool:
    return isinstance(node, ast.Constant) and node.value is None


def _get_call_attr_chain(func: ast.AST) -> list[str]:
    """提取函数调用的属性名链路，如 modal.Volume.from_name -> ['modal', 'Volume', 'from_name']。"""
    parts: list[str] = []
    current: ast.AST = func
    while isinstance(current, ast.Attribute):
        parts.append(current.attr)
        current = current.value
    if isinstance(current, ast.Name):
        parts.append(current.id)
    parts.reverse()
    return parts


def _get_keyword(call: ast.Call, name: str) -> ast.AST | None:
    for kw in call.keywords:
        if kw.arg == name:
            return kw.value
    return None


def _collect_top_level_assigns(tree: ast.Module) -> dict[str, tuple[ast.stmt, ast.AST]]:
    """收集模块顶层的单目标变量赋值（同时兼容 Assign 与 AnnAssign）。"""
    assigns: dict[str, tuple[ast.stmt, ast.AST]] = {}
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            assigns[stmt.targets[0].id] = (stmt, stmt.value)
        elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
            assigns[stmt.target.id] = (stmt, stmt.value)
    return assigns


def _collect_function_model_assigns(tree: ast.Module) -> dict[str, tuple[ast.stmt, ast.AST]]:
    """兜底扫描顶层下载/模型函数体内的 model_configs / *_model_configs 赋值。"""
    funcs = [
        stmt
        for stmt in tree.body
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
    ]
    # 优先检索命名含 download / model 的函数，再扫其他顶层函数
    funcs.sort(key=lambda fn: (0 if ("download" in fn.name.lower() or "model" in fn.name.lower()) else 1))
    assigns: dict[str, tuple[ast.stmt, ast.AST]] = {}
    for fn in funcs:
        found_in_fn: dict[str, tuple[ast.stmt, ast.AST]] = {}
        for stmt in fn.body:
            target_name = ""
            val_node: ast.AST | None = None
            if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
                target_name = stmt.targets[0].id
                val_node = stmt.value
            elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
                target_name = stmt.target.id
                val_node = stmt.value
            if val_node is not None and (target_name == "model_configs" or target_name.endswith("_model_configs")):
                found_in_fn[target_name] = (stmt, val_node)
        if found_in_fn:
            assigns.update(found_in_fn)
            break
    return assigns


def _detect_list_item_indent(list_node: ast.List, index: _SourceIndex, fallback: str = "    ") -> str:
    """探测原列表元素行缩进，空列表则沿用父级缩进 + 4 空格。"""
    if list_node.elts:
        first_elt = list_node.elts[0]
        if getattr(first_elt, "lineno", None) != getattr(list_node, "lineno", None):
            indent = index.node_indent(first_elt)
            if indent:
                return indent
    base = index.node_indent(list_node)
    return base + fallback


def _resolve_string_expr(
    node: ast.AST,
    top_assigns: dict[str, tuple[ast.stmt, ast.AST]],
) -> tuple[str | None, ast.AST | None, str]:
    """解析字符串字面量或指向顶层字符串常量的变量名。"""
    if _is_str_constant(node):
        return str(node.value), node, ""
    if isinstance(node, ast.Name) and node.id in top_assigns:
        _stmt, const_val = top_assigns[node.id]
        if _is_str_constant(const_val):
            return str(const_val.value), const_val, node.id
    return None, None, ""


def _resolve_int_expr(
    node: ast.AST,
    top_assigns: dict[str, tuple[ast.stmt, ast.AST]],
) -> tuple[int | None, ast.AST | None, str]:
    """解析整数字面量或指向顶层整数常量的变量名。"""
    if _is_int_constant(node):
        return int(node.value), node, ""
    if isinstance(node, ast.Name) and node.id in top_assigns:
        _stmt, const_val = top_assigns[node.id]
        if _is_int_constant(const_val):
            return int(const_val.value), const_val, node.id
    return None, None, ""


def _parse_model_list(
    group_name: str,
    list_node: ast.List,
    index: _SourceIndex,
    warnings: list[str],
    default_format: str = "tuple",
) -> _ModelGroupBinding:
    """解析单个模型清单分组，兼容三元组 (url, filename, path) 与字典格式。"""
    items: list[dict[str, Any]] = []
    editable = True
    detected_format = ""
    path_key = "path"

    for elt in list_node.elts:
        if isinstance(elt, (ast.Tuple, ast.List)) and len(elt.elts) == 3:
            url_node, filename_node, path_node = elt.elts
            if not (
                (_is_str_constant(url_node) or _is_none_constant(url_node))
                and _is_str_constant(filename_node)
                and _is_str_constant(path_node)
            ):
                editable = False
                warnings.append(f"模型分组 {group_name} 含非常量三元组表达式，已切换为只读展示以保护原代码")
                continue
            detected_format = detected_format or "tuple"
            url_is_none = _is_none_constant(url_node)
            url_val = "" if url_is_none else str(url_node.value)
            filename_val = str(filename_node.value)
            path_val = str(path_node.value)
            category, category_label = classify_model_path(path_val)
            items.append(
                {
                    "url": url_val,
                    "url_is_none": url_is_none,
                    "filename": filename_val,
                    "path": path_val,
                    "category": category,
                    "category_label": category_label,
                    "raw_format": "tuple",
                }
            )
        elif isinstance(elt, ast.Dict):
            kv: dict[str, ast.AST] = {}
            valid_dict = True
            for k_node, v_node in zip(elt.keys, elt.values):
                if not _is_str_constant(k_node):
                    valid_dict = False
                    break
                kv[str(k_node.value)] = v_node
            cur_path_key = "path" if "path" in kv else ("comfy_path" if "comfy_path" in kv else "")
            if not valid_dict or "url" not in kv or "filename" not in kv or not cur_path_key:
                editable = False
                warnings.append(f"模型分组 {group_name} 含无法静态解析的字典项，已切换为只读展示")
                continue
            url_node = kv["url"]
            filename_node = kv["filename"]
            path_node = kv[cur_path_key]
            if not (
                (_is_str_constant(url_node) or _is_none_constant(url_node))
                and _is_str_constant(filename_node)
                and _is_str_constant(path_node)
            ):
                editable = False
                warnings.append(f"模型分组 {group_name} 字典值含动态表达式，已切换为只读展示")
                continue
            detected_format = detected_format or "dict"
            path_key = cur_path_key
            url_is_none = _is_none_constant(url_node)
            url_val = "" if url_is_none else str(url_node.value)
            filename_val = str(filename_node.value)
            path_val = str(path_node.value)
            category, category_label = classify_model_path(path_val)
            items.append(
                {
                    "url": url_val,
                    "url_is_none": url_is_none,
                    "filename": filename_val,
                    "path": path_val,
                    "category": category,
                    "category_label": category_label,
                    "raw_format": "dict",
                }
            )
        else:
            editable = False
            warnings.append(f"模型分组 {group_name} 含非三元组/字典元素，已切换为只读展示")

    label = MODEL_GROUP_LABELS.get(group_name, group_name)
    indent = _detect_list_item_indent(list_node, index)
    close_indent = index.node_indent(list_node)
    return _ModelGroupBinding(
        name=group_name,
        label=label,
        list_node=list_node,
        item_format=detected_format or default_format,
        path_key=path_key,
        items=items,
        editable=editable,
        indent=indent,
        close_indent=close_indent,
    )


def _extract_group_names_from_combined(expr: ast.AST) -> list[str]:
    """识别 `[*base_model_configs, *h3_model_configs]` 或 `a + b` 形式的模型分组组合表达式。"""
    if isinstance(expr, ast.List) and expr.elts and all(
        isinstance(e, ast.Starred) and isinstance(e.value, ast.Name) for e in expr.elts
    ):
        return [e.value.id for e in expr.elts if isinstance(e, ast.Starred) and isinstance(e.value, ast.Name)]
    if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Add):
        left = _extract_group_names_from_combined(expr.left)
        right = _extract_group_names_from_combined(expr.right)
        if left and right:
            return left + right
    if isinstance(expr, ast.Name):
        return [expr.id]
    return []


def _parse_internal(source: str) -> _ParsedScriptInternal:
    tree = validate_python_syntax(source)
    index = _SourceIndex(source)
    newline = detect_newline(source)
    top_assigns = _collect_top_level_assigns(tree)
    warnings: list[str] = []
    scalars: dict[str, _ScalarBinding] = {}

    # 1. 解析顶层标量常量
    for field, const_name, expected_type in _TOP_LEVEL_SCALAR_SPECS:
        if const_name not in top_assigns:
            continue
        _stmt, val_node = top_assigns[const_name]
        if expected_type == "str" and _is_str_constant(val_node):
            scalars[field] = _ScalarBinding(
                field=field,
                value=str(val_node.value),
                value_node=val_node,
                value_type="str",
                source_kind="constant",
                symbol_name=const_name,
            )
        elif expected_type == "int" and _is_int_constant(val_node):
            scalars[field] = _ScalarBinding(
                field=field,
                value=int(val_node.value),
                value_node=val_node,
                value_type="int",
                source_kind="constant",
                symbol_name=const_name,
            )

    # 2. 解析 _GPU_ARCH_MAP 合法卡型映射
    gpu_arch_map: dict[str, str] = {}
    has_gpu_arch_map = False
    if "_GPU_ARCH_MAP" in top_assigns:
        _stmt, map_node = top_assigns["_GPU_ARCH_MAP"]
        if isinstance(map_node, ast.Dict):
            for k_node, v_node in zip(map_node.keys, map_node.values):
                if _is_str_constant(k_node) and _is_str_constant(v_node):
                    gpu_arch_map[str(k_node.value)] = str(v_node.value)
            if gpu_arch_map:
                has_gpu_arch_map = True

    # 3. 探测 modal.App(...) 与全部 modal.Volume.from_name(...)
    app_var_names: set[str] = set()
    volume_bindings: dict[str, tuple[str, ast.AST, str, str]] = {}
    volumes_ordered: list[str] = []

    for var_name, (_stmt, val_node) in top_assigns.items():
        if not isinstance(val_node, ast.Call):
            continue
        chain = _get_call_attr_chain(val_node.func)
        if chain in (["modal", "App"], ["App"]):
            app_var_names.add(var_name)
            name_expr = _get_keyword(val_node, "name")
            if name_expr is None and val_node.args:
                name_expr = val_node.args[0]
            if name_expr is not None:
                val, target_node, const_name = _resolve_string_expr(name_expr, top_assigns)
                if val is not None and target_node is not None:
                    scalars["app_name"] = _ScalarBinding(
                        field="app_name",
                        value=val,
                        value_node=target_node,
                        value_type="str",
                        source_kind="constant" if const_name else "modal_app_arg",
                        symbol_name=const_name,
                    )
        elif chain in (["modal", "Volume", "from_name"], ["Volume", "from_name"]):
            vol_expr = _get_keyword(val_node, "name")
            if vol_expr is None and val_node.args:
                vol_expr = val_node.args[0]
            if vol_expr is not None:
                val, target_node, const_name = _resolve_string_expr(vol_expr, top_assigns)
                if val is not None and target_node is not None:
                    volume_bindings[var_name] = (
                        val,
                        target_node,
                        "constant" if const_name else "volume_arg",
                        const_name,
                    )
                    volumes_ordered.append(var_name)

    # 若未在 modal.App 中解析出 app_name，兜底读取顶层 APP_NAME 常量
    if "app_name" not in scalars and "APP_NAME" in top_assigns:
        _stmt, val_node = top_assigns["APP_NAME"]
        if _is_str_constant(val_node):
            scalars["app_name"] = _ScalarBinding(
                field="app_name",
                value=str(val_node.value),
                value_node=val_node,
                value_type="str",
                source_kind="constant",
                symbol_name="APP_NAME",
            )

    # 4. 探测 @app.cls(...) 装饰器（锁定主模型缓存 Volume、timeout、scaledown_window、max_containers、gpu）
    primary_vol_var = ""
    max_containers: int | None = None
    for stmt in tree.body:
        if not isinstance(stmt, ast.ClassDef):
            continue
        for dec in stmt.decorator_list:
            if not isinstance(dec, ast.Call):
                continue
            chain = _get_call_attr_chain(dec.func)
            is_app_cls = (len(chain) == 2 and chain[1] == "cls" and (not app_var_names or chain[0] in app_var_names))
            if not is_app_cls:
                continue

            # 识别挂载在 /cache 的主模型缓存 Volume
            vol_kw = _get_keyword(dec, "volumes")
            if isinstance(vol_kw, ast.Dict):
                first_mount_var = ""
                for mount_k, mount_v in zip(vol_kw.keys, vol_kw.values):
                    if _is_str_constant(mount_k) and isinstance(mount_v, ast.Name):
                        if not first_mount_var:
                            first_mount_var = mount_v.id
                        mount_path = str(mount_k.value).lower()
                        if mount_path == "/cache" or "cache" in mount_path or "model" in mount_path:
                            primary_vol_var = mount_v.id
                            break
                if not primary_vol_var and first_mount_var:
                    primary_vol_var = first_mount_var

            # 识别 timeout
            timeout_expr = _get_keyword(dec, "timeout")
            if timeout_expr is not None:
                val, target_node, const_name = _resolve_int_expr(timeout_expr, top_assigns)
                if val is not None and target_node is not None:
                    scalars["timeout_seconds"] = _ScalarBinding(
                        field="timeout_seconds",
                        value=val,
                        value_node=target_node,
                        value_type="int",
                        source_kind="constant" if const_name else "cls_kwarg",
                        symbol_name=const_name,
                    )

            # 识别 scaledown_window
            scaledown_expr = _get_keyword(dec, "scaledown_window")
            if scaledown_expr is not None:
                val, target_node, const_name = _resolve_int_expr(scaledown_expr, top_assigns)
                if val is not None and target_node is not None:
                    scalars["scaledown_window_seconds"] = _ScalarBinding(
                        field="scaledown_window_seconds",
                        value=val,
                        value_node=target_node,
                        value_type="int",
                        source_kind="constant" if const_name else "cls_kwarg",
                        symbol_name=const_name,
                    )

            # 识别 max_containers
            max_c_expr = _get_keyword(dec, "max_containers")
            if max_c_expr is not None:
                val, _target_node, _const_name = _resolve_int_expr(max_c_expr, top_assigns)
                if val is not None:
                    max_containers = val

            # 若顶层没有 GPU_TYPE，兜底解析装饰器中的 gpu="..."
            if "gpu_type" not in scalars:
                gpu_expr = _get_keyword(dec, "gpu")
                if gpu_expr is not None:
                    val, target_node, const_name = _resolve_string_expr(gpu_expr, top_assigns)
                    if val is not None and target_node is not None:
                        scalars["gpu_type"] = _ScalarBinding(
                            field="gpu_type",
                            value=val,
                            value_node=target_node,
                            value_type="str",
                            source_kind="constant" if const_name else "cls_kwarg",
                            symbol_name=const_name,
                        )

    # 兜底解析顶层 FUNCTION_TIMEOUT_SECONDS / SCALEDOWN_WINDOW_SECONDS
    if "timeout_seconds" not in scalars and "FUNCTION_TIMEOUT_SECONDS" in top_assigns:
        _stmt, val_node = top_assigns["FUNCTION_TIMEOUT_SECONDS"]
        if _is_int_constant(val_node):
            scalars["timeout_seconds"] = _ScalarBinding(
                field="timeout_seconds",
                value=int(val_node.value),
                value_node=val_node,
                value_type="int",
                source_kind="constant",
                symbol_name="FUNCTION_TIMEOUT_SECONDS",
            )
    if "scaledown_window_seconds" not in scalars and "SCALEDOWN_WINDOW_SECONDS" in top_assigns:
        _stmt, val_node = top_assigns["SCALEDOWN_WINDOW_SECONDS"]
        if _is_int_constant(val_node):
            scalars["scaledown_window_seconds"] = _ScalarBinding(
                field="scaledown_window_seconds",
                value=int(val_node.value),
                value_node=val_node,
                value_type="int",
                source_kind="constant",
                symbol_name="SCALEDOWN_WINDOW_SECONDS",
            )

    # 锁定主模型缓存 Volume
    if primary_vol_var not in volume_bindings:
        # 优先排除 sage/wheel 辅助缓存卷，再兜底选最后一个
        preferred = [
            var
            for var in volumes_ordered
            if "sage" not in var.lower() and "wheel" not in var.lower()
        ]
        if preferred:
            primary_vol_var = preferred[-1]
        elif volumes_ordered:
            primary_vol_var = volumes_ordered[-1]

    if primary_vol_var and primary_vol_var in volume_bindings:
        vol_name, target_node, source_kind, const_name = volume_bindings[primary_vol_var]
        scalars["volume_name"] = _ScalarBinding(
            field="volume_name",
            value=vol_name,
            value_node=target_node,
            value_type="str",
            source_kind=source_kind,
            symbol_name=const_name,
        )
    elif "MODEL_VOLUME_NAME" in top_assigns:
        _stmt, val_node = top_assigns["MODEL_VOLUME_NAME"]
        if _is_str_constant(val_node):
            scalars["volume_name"] = _ScalarBinding(
                field="volume_name",
                value=str(val_node.value),
                value_node=val_node,
                value_type="str",
                source_kind="constant",
                symbol_name="MODEL_VOLUME_NAME",
            )

    volumes_summary: list[dict[str, Any]] = []
    for var_name in volumes_ordered:
        v_name, _node, _kind, c_name = volume_bindings[var_name]
        volumes_summary.append(
            {
                "var_name": var_name,
                "name": v_name,
                "const_name": c_name,
                "is_primary": var_name == primary_vol_var,
            }
        )

    # 5. 生成 GPU 可选列表
    if has_gpu_arch_map:
        gpu_options = list(gpu_arch_map.keys())
    else:
        gpu_options = list(DEFAULT_GPU_OPTIONS)
        current_gpu = scalars.get("gpu_type")
        if current_gpu and current_gpu.value not in gpu_options:
            gpu_options.insert(0, str(current_gpu.value))

    # 6. 解析 custom_nodes
    custom_nodes_node: ast.List | None = None
    custom_nodes: list[str] = []
    custom_nodes_editable = False
    custom_nodes_indent = "    "
    if "custom_nodes" in top_assigns:
        _stmt, val_node = top_assigns["custom_nodes"]
        if isinstance(val_node, ast.List):
            custom_nodes_node = val_node
            custom_nodes_editable = True
            custom_nodes_indent = _detect_list_item_indent(val_node, index)
            for elt in val_node.elts:
                if _is_str_constant(elt):
                    custom_nodes.append(str(elt.value))
                else:
                    custom_nodes_editable = False
                    warnings.append("custom_nodes 含非字符串常量表达式，已设为只读保护原代码")

    # 7. 解析模型清单（优先模块顶层，未命中则回退扫描下载函数体，支持多分组与单分组）
    model_mode = "none"
    model_groups: list[_ModelGroupBinding] = []
    model_scope_assigns: dict[str, tuple[ast.stmt, ast.AST]] = {
        name: pair
        for name, pair in top_assigns.items()
        if name == "model_configs" or name.endswith("_model_configs")
    }
    if not model_scope_assigns:
        model_scope_assigns = _collect_function_model_assigns(tree)

    if "model_configs" in model_scope_assigns:
        stmt_mc, val_mc = model_scope_assigns["model_configs"]
        combined_names = _extract_group_names_from_combined(val_mc)
        if combined_names and all(
            name in model_scope_assigns and isinstance(model_scope_assigns[name][1], ast.List)
            for name in combined_names
        ):
            model_mode = "multi_group"
            for g_name in combined_names:
                g_list = model_scope_assigns[g_name][1]
                assert isinstance(g_list, ast.List)
                model_groups.append(_parse_model_list(g_name, g_list, index, warnings, default_format="tuple"))
        elif isinstance(val_mc, ast.List):
            model_mode = "single_group"
            # 若通过 list[ModelConfig] 标注且为空列表，默认使用字典格式
            default_fmt = "dict" if isinstance(stmt_mc, ast.AnnAssign) else "tuple"
            model_groups.append(
                _parse_model_list("model_configs", val_mc, index, warnings, default_format=default_fmt)
            )
    else:
        # 兜底收集 *_model_configs 列表
        fallback_groups = [
            (name, val)
            for name, (_stmt, val) in model_scope_assigns.items()
            if name.endswith("_model_configs") and isinstance(val, ast.List)
        ]
        if fallback_groups:
            model_mode = "multi_group" if len(fallback_groups) > 1 else "single_group"
            for g_name, g_list in fallback_groups:
                assert isinstance(g_list, ast.List)
                model_groups.append(_parse_model_list(g_name, g_list, index, warnings, default_format="tuple"))

    # 8. 检测 run_download 函数定义
    has_run_download = False
    run_download_supports_force = False
    for stmt in tree.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and stmt.name == "run_download":
            has_run_download = True
            arg_names = [a.arg for a in stmt.args.args] + [a.arg for a in stmt.args.kwonlyargs]
            run_download_supports_force = "force_download" in arg_names
            break

    return _ParsedScriptInternal(
        tree=tree,
        index=index,
        newline=newline,
        scalars=scalars,
        gpu_arch_map=gpu_arch_map,
        gpu_options=gpu_options,
        has_gpu_arch_map=has_gpu_arch_map,
        volumes=volumes_summary,
        custom_nodes_node=custom_nodes_node,
        custom_nodes=custom_nodes,
        custom_nodes_editable=custom_nodes_editable,
        custom_nodes_indent=custom_nodes_indent,
        model_mode=model_mode,
        model_groups=model_groups,
        has_run_download=has_run_download,
        run_download_supports_force=run_download_supports_force,
        max_containers=max_containers,
        warnings=warnings,
    )


def parse_script(source: str) -> dict[str, Any]:
    """解析 ComfyApp Modal 部署脚本，返回供前端可视化编辑器和后端台账消费的结构化数据。"""
    parsed = _parse_internal(source)

    def _scalar_val(field: str) -> Any:
        binding = parsed.scalars.get(field)
        return binding.value if binding is not None else None

    scalar_meta = {
        field: {
            "present": field in parsed.scalars,
            "value": _scalar_val(field),
            "source_kind": parsed.scalars[field].source_kind if field in parsed.scalars else "",
            "symbol_name": parsed.scalars[field].symbol_name if field in parsed.scalars else "",
        }
        for field in (
            "gpu_type",
            "app_name",
            "volume_name",
            "sage_version",
            "comfyui_commit",
            "kjnodes_commit",
            "krea2edit_commit",
            "encrypt_video_node_url",
            "comfyui_port",
            "timeout_seconds",
            "scaledown_window_seconds",
        )
    }

    category_counts: dict[str, int] = {}
    total_models = 0
    serialized_groups: list[dict[str, Any]] = []
    for group in parsed.model_groups:
        group_counts: dict[str, int] = {}
        for item in group.items:
            cat = item["category"]
            group_counts[cat] = group_counts.get(cat, 0) + 1
            category_counts[cat] = category_counts.get(cat, 0) + 1
            total_models += 1
        serialized_groups.append(
            {
                "name": group.name,
                "label": group.label,
                "item_format": group.item_format,
                "path_key": group.path_key,
                "editable": group.editable,
                "count": len(group.items),
                "category_counts": group_counts,
                "items": group.items,
            }
        )

    return {
        "newline": "CRLF" if parsed.newline == "\r\n" else "LF",
        "scalars": {
            "gpu_type": _scalar_val("gpu_type") or "",
            "app_name": _scalar_val("app_name") or "",
            "volume_name": _scalar_val("volume_name") or "",
            "sage_version": _scalar_val("sage_version"),
            "comfyui_commit": _scalar_val("comfyui_commit"),
            "kjnodes_commit": _scalar_val("kjnodes_commit"),
            "krea2edit_commit": _scalar_val("krea2edit_commit"),
            "encrypt_video_node_url": _scalar_val("encrypt_video_node_url"),
            "comfyui_port": _scalar_val("comfyui_port"),
            "timeout_seconds": _scalar_val("timeout_seconds"),
            "scaledown_window_seconds": _scalar_val("scaledown_window_seconds"),
            "max_containers": parsed.max_containers,
        },
        "scalar_fields": scalar_meta,
        "gpu_options": parsed.gpu_options,
        "gpu_pricing": GPU_PRICING,
        "gpu_arch_map": parsed.gpu_arch_map,
        "has_gpu_arch_map": parsed.has_gpu_arch_map,
        "volumes": parsed.volumes,
        "custom_nodes": parsed.custom_nodes,
        "has_custom_nodes": parsed.custom_nodes_node is not None,
        "custom_nodes_editable": parsed.custom_nodes_editable,
        "model_mode": parsed.model_mode,
        "model_groups": serialized_groups,
        "total_models": total_models,
        "category_counts": category_counts,
        "category_labels": dict(MODEL_CATEGORY_LABELS),
        "has_run_download": parsed.has_run_download,
        "run_download_supports_force": parsed.run_download_supports_force,
        "warnings": parsed.warnings,
    }


def _literal_edit(index: _SourceIndex, node: ast.AST, value: Any, field: str) -> list[_EditSpan]:
    """只改动值的字面量；相邻字符串中夹有注释时拒绝覆写，避免注释消失。"""
    if isinstance(node, ast.Constant) and node.value == value and type(node.value) is type(value):
        return []
    start, end = index.node_span(node)
    old_text = index.source[start:end]
    if any(t.type == tokenize.COMMENT for t in tokenize.generate_tokens(io.StringIO(old_text).readline)):
        raise ComfyDeployParseError("readonly_field", f"字段 {field} 的字面量内含注释，请使用源码视图编辑")
    replacement = "None" if value is None else (_format_py_str(value) if isinstance(value, str) else str(value))
    return [_EditSpan(start, end, replacement, field)]


def _edit_literal_list(
    parsed: _ParsedScriptInternal,
    node: ast.List,
    old_keys: list[Any],
    new_keys: list[Any],
    update_item: Callable[[ast.AST, int], list[_EditSpan]],
    render_item: Callable[[int], str],
    indent: str,
    field: str,
) -> list[_EditSpan]:
    """按条目差异编辑，保留列表布局、行尾/分类注释及未修改条目的原始字节。"""
    index, source, newline = parsed.index, parsed.index.source, parsed.newline
    edits: list[_EditSpan] = []
    starts = [0]
    for line in index.lines:
        starts.append(starts[-1] + len(line))
    tokens = [
        (t, starts[t.start[0] - 1] + t.start[1], starts[t.end[0] - 1] + t.end[1])
        for t in tokenize.generate_tokens(io.StringIO(source).readline)
        if t.type not in (tokenize.ENDMARKER, tokenize.DEDENT)
    ]
    list_start, list_end = index.node_span(node)
    close = list_end - 1
    # AST 常量范围不含外围冗余括号；按词元深度定位完整条目，避免增删后留下 ()。
    bounds: list[tuple[int, int]] = []
    depth = 0
    item_tokens: list[tuple[int, int]] = []
    for token, a, b in tokens:
        if not list_start <= a < list_end:
            continue
        if token.type in (tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT):
            continue
        if token.type == tokenize.OP and ((token.string == "," and depth == 1) or (a == close)):
            if item_tokens:
                bounds.append((item_tokens[0][0], item_tokens[-1][1]))
                item_tokens = []
            continue
        if a != list_start:
            item_tokens.append((a, b))
        if token.type == tokenize.OP:
            if token.string in ("[", "(", "{"):
                depth += 1
            elif token.string in ("]", ")", "}"):
                depth -= 1
    if len(bounds) != len(node.elts):
        raise ComfyDeployParseError("readonly_field", f"列表 {field} 的条目范围无法精确定位，请使用源码视图编辑")

    def insert_items(at: int, values: list[Any]) -> None:
        if not values:
            return

        def render_value(i: int) -> str:
            if new_keys[i] not in old_keys:
                return render_item(i)
            # 重排优先复用原表达式，保留未暴露给界面的字典扩展字段及混合格式。
            start, end = bounds[old_keys.index(new_keys[i])]
            text = source[start:end]
            for token, a, b in reversed(tokens):
                if token.type == tokenize.COMMENT and start <= a < end:
                    # 注释仍留在原位置，不在移动条目时重复复制。
                    text = text[:a - start] + text[b - start:]
            return text

        body = ("," + newline + indent).join(render_value(v) for v in values) + ","
        if at < len(node.elts):
            pos, _end = bounds[at]
            text = body + newline + indent
        else:
            if node.elts:
                _start, last_end = bounds[-1]
                has_comma = any(t.type == tokenize.OP and t.string == "," and last_end <= a < close for t, a, _b in tokens)
                if not has_comma:
                    edits.append(_EditSpan(last_end, last_end, ",", field))
            line_start = source.rfind("\n", 0, close) + 1
            if not source[line_start:close].strip():
                pos = line_start
                text = indent + body + newline
            else:
                pos = close
                text = newline + indent + body + newline + index.node_indent(node)
        edits.append(_EditSpan(pos, pos, text, field))

    matcher = difflib.SequenceMatcher(a=old_keys, b=new_keys, autojunk=False)
    for op, a0, a1, b0, b1 in matcher.get_opcodes():
        if op == "equal":
            continue
        paired = min(a1 - a0, b1 - b0) if op == "replace" else 0
        for offset in range(paired):
            edits.extend(update_item(node.elts[a0 + offset], b0 + offset))
        for start, end in bounds[a0 + paired:a1]:
            # 只删除代码词元，保留被删除条目内部及周围的全部注释和换行。
            for token, a, b in tokens:
                if start <= a < end and token.type not in (
                    tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT,
                ):
                    edits.append(_EditSpan(a, b, "", field))
            following = next(((t, a, b) for t, a, b in tokens if a >= end and t.type not in (
                tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT,
            )), None)
            if following and following[0].string == ",":
                edits.append(_EditSpan(following[1], following[2], "", field))
        insert_items(a0 + paired, list(range(b0 + paired, b1)))
    insertions: dict[int, _EditSpan] = {}
    merged: list[_EditSpan] = []
    for edit in edits:
        if edit.start == edit.end:
            previous = insertions.get(edit.start)
            insertions[edit.start] = _EditSpan(
                edit.start, edit.end,
                (previous.replacement if previous else "") + edit.replacement, field,
            )
        else:
            merged.append(edit)
    return merged + list(insertions.values())


def _normalize_model_items(raw_items: Any, group_name: str) -> list[dict[str, Any]]:
    """校验并规范化前端传入的模型清单条目列表。"""
    if not isinstance(raw_items, list):
        raise ComfyDeployParseError("invalid_models", f"模型分组 {group_name} 的 items 必须为列表")
    normalized: list[dict[str, Any]] = []
    for idx, entry in enumerate(raw_items, start=1):
        if isinstance(entry, dict):
            raw_url = entry.get("url")
            url_is_none = bool(entry.get("url_is_none")) and (raw_url is None or str(raw_url).strip() == "")
            if raw_url is None:
                url = ""
                url_is_none = True
            else:
                url = str(raw_url).strip()
            filename = str(entry.get("filename") or "").strip()
            path = str(entry.get("path") or entry.get("comfy_path") or "").strip()
        elif isinstance(entry, (list, tuple)) and len(entry) == 3:
            raw_url, raw_filename, raw_path = entry
            url_is_none = raw_url is None
            url = "" if raw_url is None else str(raw_url).strip()
            filename = str(raw_filename or "").strip()
            path = str(raw_path or "").strip()
        else:
            raise ComfyDeployParseError(
                "invalid_model_item",
                f"模型分组 {group_name} 第 {idx} 项格式无效，需要包含 url/filename/path",
            )

        # 允许 url 为空字符串 "" 或 None（对应仅通过 Volume 手动放置、无需自动下载的本地模型）
        if not filename:
            raise ComfyDeployParseError("invalid_model_item", f"模型分组 {group_name} 第 {idx} 项缺少 filename")
        if not path:
            raise ComfyDeployParseError("invalid_model_item", f"模型分组 {group_name} 第 {idx} 项缺少 path")
        if any("\n" in v or "\r" in v for v in (url, filename, path)):
            raise ComfyDeployParseError("invalid_model_item", f"模型分组 {group_name} 第 {idx} 项包含非法换行符")

        normalized.append(
            {
                "url": url,
                "url_is_none": url_is_none,
                "filename": filename,
                "path": path,
            }
        )
    return normalized


def _items_equal(old_items: list[dict[str, Any]], new_items: list[dict[str, Any]]) -> bool:
    if len(old_items) != len(new_items):
        return False
    for old_item, new_item in zip(old_items, new_items):
        if (
            old_item["url"] != new_item["url"]
            or bool(old_item.get("url_is_none")) != bool(new_item.get("url_is_none"))
            or old_item["filename"] != new_item["filename"]
            or old_item["path"] != new_item["path"]
        ):
            return False
    return True


def generate_unified_diff(
    old_source: str,
    new_source: str,
    *,
    from_label: str = "当前文件",
    to_label: str = "修改预览",
) -> dict[str, Any]:
    """生成标准统一 Diff 文本及变更行统计。"""
    old_lines = old_source.splitlines(keepends=False)
    new_lines = new_source.splitlines(keepends=False)
    diff_lines = list(
        difflib.unified_diff(
            old_lines,
            new_lines,
            fromfile=from_label,
            tofile=to_label,
            lineterm="",
        )
    )
    added = sum(1 for line in diff_lines if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in diff_lines if line.startswith("-") and not line.startswith("---"))
    return {
        "diff": "\n".join(diff_lines),
        "has_changes": old_source != new_source,
        "added_lines": added,
        "removed_lines": removed,
    }


def apply_visual_updates(
    source: str,
    updates: dict[str, Any],
    *,
    from_label: str = "当前文件",
    to_label: str = "修改预览",
) -> tuple[str, dict[str, Any]]:
    """
    基于 AST 精确字节偏移，对脚本执行原地可视化改写。

    仅替换实际发生变化的 AST 节点区间，最大程度保留原文件手写注释、
    行尾风格（CRLF/LF）与所有自定义构建/补丁代码；写回结果强制经过 ast.parse 校验。
    """
    if not isinstance(updates, dict):
        raise ComfyDeployParseError("invalid_payload", "更新载荷必须为对象")

    parsed = _parse_internal(source)
    edits: list[_EditSpan] = []

    # 兼容扁平载荷或嵌套 scalars 对象
    merged_scalars: dict[str, Any] = {}
    nested_scalars = updates.get("scalars")
    if isinstance(nested_scalars, dict):
        merged_scalars.update(nested_scalars)
    for field in (
        "gpu_type",
        "app_name",
        "volume_name",
        "sage_version",
        "comfyui_commit",
        "kjnodes_commit",
        "krea2edit_commit",
        "encrypt_video_node_url",
        "comfyui_port",
        "timeout_seconds",
        "scaledown_window_seconds",
    ):
        if field in updates:
            merged_scalars[field] = updates[field]

    # 1. 标量字段原地替换
    for field, new_val in merged_scalars.items():
        if new_val is None:
            continue
        binding = parsed.scalars.get(field)
        if binding is None:
            # 脚本本身未定义该可选字段时忽略，不贸然向源码插入无关常量
            continue

        if binding.value_type == "str":
            cleaned = str(new_val).strip()
            if "\n" in cleaned or "\r" in cleaned:
                raise ComfyDeployParseError("invalid_scalar", f"字段 {field} 不允许包含换行符")
            if field in ("app_name", "volume_name", "gpu_type") and not cleaned:
                raise ComfyDeployParseError("invalid_scalar", f"字段 {field} 不能为空")
            if field == "gpu_type" and parsed.has_gpu_arch_map and cleaned not in parsed.gpu_arch_map:
                allowed = "、".join(parsed.gpu_arch_map.keys())
                raise ComfyDeployParseError(
                    "invalid_gpu_type",
                    f"卡型 {cleaned} 不在脚本 _GPU_ARCH_MAP 映射表中，可选卡型：{allowed}",
                )
            if cleaned == binding.value:
                continue
            edits.extend(_literal_edit(parsed.index, binding.value_node, cleaned, field))

        elif binding.value_type == "int":
            if isinstance(new_val, bool):
                raise ComfyDeployParseError("invalid_scalar", f"字段 {field} 必须为正整数")
            try:
                int_val = int(new_val)
            except (TypeError, ValueError) as exc:
                raise ComfyDeployParseError("invalid_scalar", f"字段 {field} 必须为整数") from exc
            if int_val <= 0:
                raise ComfyDeployParseError("invalid_scalar", f"字段 {field} 必须大于 0")
            if field == "comfyui_port" and not (1 <= int_val <= 65535):
                raise ComfyDeployParseError("invalid_scalar", "COMFYUI_PORT 端口必须在 1 到 65535 之间")
            if int_val == binding.value:
                continue
            start, end = parsed.index.node_span(binding.value_node)
            edits.append(_EditSpan(start=start, end=end, replacement=str(int_val), field=field))

    # 2. custom_nodes 原地替换
    if "custom_nodes" in updates and updates["custom_nodes"] is not None:
        raw_nodes = updates["custom_nodes"]
        if not isinstance(raw_nodes, list):
            raise ComfyDeployParseError("invalid_custom_nodes", "custom_nodes 必须为字符串列表")
        cleaned_nodes: list[str] = []
        for idx, item in enumerate(raw_nodes, start=1):
            text = str(item or "").strip()
            if not text:
                continue
            if "\n" in text or "\r" in text:
                raise ComfyDeployParseError("invalid_custom_nodes", f"第 {idx} 条自定义节点地址包含非法换行符")
            cleaned_nodes.append(text)
        if parsed.custom_nodes_node is None:
            raise ComfyDeployParseError("unsupported_field", "当前脚本未定义 custom_nodes 列表，请切换到源码视图编辑")
        if not parsed.custom_nodes_editable:
            raise ComfyDeployParseError("readonly_field", "custom_nodes 包含动态表达式，为保护原代码禁止可视化覆写")
        if cleaned_nodes != parsed.custom_nodes:
            edits.extend(_edit_literal_list(
                parsed, parsed.custom_nodes_node, parsed.custom_nodes, cleaned_nodes,
                lambda node, i: _literal_edit(parsed.index, node, cleaned_nodes[i], "custom_nodes"),
                lambda i: _format_py_str(cleaned_nodes[i]),
                parsed.custom_nodes_indent, "custom_nodes",
            ))

    # 3. 模型分组原地替换（支持列表或按分组名映射的字典）
    if "model_groups" in updates and updates["model_groups"] is not None:
        raw_groups = updates["model_groups"]
        incoming_map: dict[str, Any] = {}
        if isinstance(raw_groups, list):
            for entry in raw_groups:
                group_key = (entry.get("name") or entry.get("id")) if isinstance(entry, dict) else None
                if not isinstance(entry, dict) or not group_key:
                    raise ComfyDeployParseError("invalid_models", "model_groups 列表中每项必须包含 name 与 items")
                incoming_map[str(group_key)] = entry.get("items", [])
        elif isinstance(raw_groups, dict):
            incoming_map = {str(k): v for k, v in raw_groups.items()}
        else:
            raise ComfyDeployParseError("invalid_models", "model_groups 格式无效")

        existing_map = {group.name: group for group in parsed.model_groups}
        for group_name, raw_items in incoming_map.items():
            binding = existing_map.get(group_name)
            if binding is None:
                raise ComfyDeployParseError("unknown_model_group", f"脚本中不存在模型分组：{group_name}")
            if not binding.editable:
                raise ComfyDeployParseError(
                    "readonly_field",
                    f"模型分组 {group_name} 包含动态表达式，为保护原代码禁止可视化覆写",
                )
            normalized_items = _normalize_model_items(raw_items, group_name)
            if _items_equal(binding.items, normalized_items):
                continue
            def item_key(item: dict[str, Any]) -> tuple[Any, ...]:
                return (item["url"], bool(item.get("url_is_none")), item["filename"], item["path"])

            def update_model(node: ast.AST, i: int) -> list[_EditSpan]:
                item = normalized_items[i]
                if isinstance(node, ast.Dict):
                    values = {str(k.value): v for k, v in zip(node.keys, node.values)}
                    path_key = "path" if "path" in values else "comfy_path"
                    nodes = [values["url"], values["filename"], values[path_key]]
                else:
                    nodes = node.elts
                values = [None if item.get("url_is_none") else item["url"], item["filename"], item["path"]]
                return [edit for n, v in zip(nodes, values) for edit in _literal_edit(parsed.index, n, v, group_name)]

            def render_model(i: int) -> str:
                item = normalized_items[i]
                url = "None" if item.get("url_is_none") else _format_py_str(item["url"])
                filename, path = _format_py_str(item["filename"]), _format_py_str(item["path"])
                if binding.item_format == "dict":
                    return f'{{"url": {url}, "filename": {filename}, {_format_py_str(binding.path_key)}: {path}}}'
                return f"({url}, {filename}, {path})"

            edits.extend(_edit_literal_list(
                parsed, binding.list_node, [item_key(i) for i in binding.items],
                [item_key(i) for i in normalized_items], update_model, render_model,
                binding.indent, f"model_groups.{group_name}",
            ))

    # 4. 校验编辑区间无重叠并按偏移降序应用
    edits.sort(key=lambda e: e.start, reverse=True)
    for prev, curr in zip(edits, edits[1:]):
        if curr.end > prev.start:
            raise ComfyDeployParseError(
                "overlapping_edits",
                f"脚本改写区间发生重叠（{curr.field} 与 {prev.field}），已拒绝写回以防损坏源码",
            )

    new_source = source
    for edit in edits:
        new_source = new_source[: edit.start] + edit.replacement + new_source[edit.end :]

    # 5. 强制 AST 语法校验与二次解析确认
    validate_python_syntax(new_source)
    diff_info = generate_unified_diff(source, new_source, from_label=from_label, to_label=to_label)
    return new_source, diff_info


def render_default_template(
    *,
    app_name: str = "my-comfyui-app",
    volume_name: str = "my-comfyui-model-cache",
    gpu_type: str = "L4",
    timeout_seconds: int = 3600,
    scaledown_window_seconds: int = 300,
) -> str:
    """生成完全脱敏的公开 ComfyUI Modal 部署脚本模板（不含任何私仓地址或密钥）。"""
    clean_app = str(app_name or "").strip() or "my-comfyui-app"
    clean_vol = str(volume_name or "").strip() or "my-comfyui-model-cache"
    clean_gpu = str(gpu_type or "").strip() or "L4"
    if any("\n" in v or "\r" in v for v in (clean_app, clean_vol, clean_gpu)):
        raise ComfyDeployParseError("invalid_template_param", "模板参数不允许包含换行符")
    try:
        clean_timeout = int(timeout_seconds)
        clean_scaledown = int(scaledown_window_seconds)
    except (TypeError, ValueError) as exc:
        raise ComfyDeployParseError("invalid_template_param", "超时与缩容窗口必须为整数") from exc
    if clean_timeout <= 0 or clean_scaledown <= 0:
        raise ComfyDeployParseError("invalid_template_param", "超时与缩容窗口必须大于 0")

    template = f'''# ---
# ComfyUI Modal 自动部署脚本（公开标准模板）
# 使用说明：
#   1. 首次使用前请先配置 Modal CLI（modal setup）。
#   2. 部署命令：modal deploy <脚本路径>
#   3. 预下载模型命令：modal run <脚本路径>::run_download
# ---

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import TypedDict

import modal

APP_NAME = {_format_py_str(clean_app)}
MODEL_VOLUME_NAME = {_format_py_str(clean_vol)}
COMFYUI_PORT = 8188
GPU_TYPE = {_format_py_str(clean_gpu)}
FUNCTION_TIMEOUT_SECONDS = {clean_timeout}
SCALEDOWN_WINDOW_SECONDS = {clean_scaledown}

custom_nodes = [
    "https://github.com/ltdrdata/ComfyUI-Manager.git",
]


class ModelConfig(TypedDict):
    url: str
    filename: str
    path: str


model_configs: list[ModelConfig] = [
    # 示例模型条目（可按需替换为公开模型直链）：
    # {{
    #     "url": "https://example.com/models/sample-checkpoint.safetensors",
    #     "filename": "sample-checkpoint.safetensors",
    #     "path": "models/checkpoints/sample-checkpoint.safetensors",
    # }},
]

def _install_custom_nodes() -> None:
    """在镜像构建阶段安装清单中的 Git 节点或 Comfy 注册节点及其依赖。"""
    nodes_root = Path("/root/comfy/ComfyUI/custom_nodes")
    nodes_root.mkdir(parents=True, exist_ok=True)
    for node in custom_nodes:
        if node.startswith(("https://", "http://", "git@")):
            name = node.rstrip("/").rsplit("/", 1)[-1].removesuffix(".git")
            target = nodes_root / name
            if not target.exists():
                subprocess.run(["git", "clone", node, str(target)], check=True)
            requirements = target / "requirements.txt"
            if requirements.is_file():
                subprocess.run([sys.executable, "-m", "pip", "install", "-r", str(requirements)], check=True)
            installer = target / "install.py"
            if installer.is_file():
                subprocess.run([sys.executable, str(installer)], cwd=str(target), check=True)
        else:
            subprocess.run(["comfy", "--skip-prompt", "node", "install", node, "--exit-on-fail"], check=True)


image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "wget", "curl", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("comfy-cli", "huggingface_hub", "requests")
    .run_commands("comfy --skip-prompt install --fast-deps --nvidia")
    .run_function(_install_custom_nodes)
)

model_volume = modal.Volume.from_name(MODEL_VOLUME_NAME, create_if_missing=True)
app = modal.App(name=APP_NAME, image=image)


@app.function(
    volumes={{"/cache": model_volume}},
    timeout=FUNCTION_TIMEOUT_SECONDS,
)
def run_download(force_download: bool = False) -> None:
    """将 model_configs 中声明的模型下载到共享 Modal Volume。"""
    import urllib.request

    cache_root = Path("/cache")
    cache_root.mkdir(parents=True, exist_ok=True)
    for cfg in model_configs:
        url = (cfg.get("url") or "").strip()
        filename = (cfg.get("filename") or "").strip()
        if not url or not filename:
            continue
        target = cache_root / filename
        if target.exists() and not force_download:
            print(f"[跳过] 模型已存在：{{filename}}")
            continue
        print(f"[下载] {{filename}} <- {{url}}")
        urllib.request.urlretrieve(url, target)
    model_volume.commit()
    print("[完成] 模型缓存同步完成")


@app.cls(
    max_containers=1,
    gpu=GPU_TYPE,
    volumes={{"/cache": model_volume}},
    timeout=FUNCTION_TIMEOUT_SECONDS,
    scaledown_window=SCALEDOWN_WINDOW_SECONDS,
)
class ComfyUI:
    @modal.enter()
    def prepare_models(self) -> None:
        comfy_root = Path("/root/comfy/ComfyUI")
        cache_root = Path("/cache")
        for cfg in model_configs:
            filename = (cfg.get("filename") or "").strip()
            rel_path = (cfg.get("path") or "").strip()
            if not filename or not rel_path:
                continue
            src = cache_root / filename
            dst = comfy_root / rel_path
            if src.exists():
                dst.parent.mkdir(parents=True, exist_ok=True)
                if dst.exists() or dst.is_symlink():
                    dst.unlink()
                os.symlink(src, dst)

    @modal.web_server(COMFYUI_PORT, startup_timeout=180)
    def ui(self) -> None:
        cmd = f"comfy launch -- --listen 0.0.0.0 --port {{COMFYUI_PORT}}"
        subprocess.Popen(cmd, shell=True)
'''
    validate_python_syntax(template)
    return template
