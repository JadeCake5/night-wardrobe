# 夜之主衣柜

Stable Diffusion / ComfyUI 提示词管理工具。从魔导书 Excel 批量导入 tag，按分类浏览、挑选、组合提示词，管理带工作流的图库案例。

当前版本：**v1.28.0**

## 功能

- **Tag 库** — 按一级/二级分类浏览 tag，点击即选；预览模式支持带让位动画的拖动排序
- **Tag 库开放 API** — 为其他 Agent 提供版本化查询、单项/批量管理、分类维护和整库交换接口
- **角色卡** — 管理角色特征、服装和可复用提示词
- **配方库** — 保存常用的正负提示词和生成参数组合
- **提示词工坊** — 组合 Tag、角色和配方，形成可复制的完整提示词；首次进入即可使用全部下拉选项
- **提示词图库** — 应用启动时自动扫描一次本地图片，提取 ComfyUI 工作流和提示词元数据
- **工作流库** — 按文件夹管理 ComfyUI workflow JSON，可下载或拖入 ComfyUI
- **视频解密** — 开箱即用：流式上传插件 2.0 生成的 `.evideo`，由内置核心认证解密并无重编码整理为带完整播放索引的 H.264/AAC MP4
- **LoRA 库** — 上传 .safetensors 只读文件头秒级解析（基础模型/维度/触发词/标签频率），Civitai 元数据与预览图合并成卡片入库，一键复制触发词；文件本体不落盘
- **漫画下载** — 输入 JM 车牌号后台下载整本漫画，合成 PDF 或 APNG 动画（首帧可上传），或直接用本地图片合成 APNG；产物分类保存到可配置输出目录
- **文件夹管理** — 图库与工作流支持新建、移动、删除、递归影响确认和失败恢复
- **LLM 助手** — 接入大模型 API；工坊齿轮与助手面板可开关启用状态、配置服务地址/模型与默认提示词，与抽卡共用服务端设置；Copilot 对话承担辅助分类与提示词建议
- **AI 提示词抽卡** — 共用服务端 LLM 配置，将抽卡数据保存到 SQLite
- **魔导书导入** — 从 `提示词/魔导书.xlsx` 批量导入 tag，自动识别分类和二级分类
- **ComfyApp 部署管理** — 管理 Modal 部署脚本，执行部署、预下载和预热，查看作业日志、显卡单价与月度额度；部署地址默认模糊，点击后显示
- **Electron 便携桌面端** — 提供原生页面、系统托盘与 Python 后台服务，可直接运行 Windows 便携版 `.exe`

## 快速部署（Windows）

在仓库根目录双击 `start.bat`。脚本会自动选择本机 **Python 3.11 或更高** 的最佳解释器，在 `tag_manager/.venv` 创建虚拟环境并安装依赖，然后启动服务。

找不到合格解释器时，脚本会给出安装指引：

```text
winget install -e --id Python.Python.3.12
```

或从官网下载：<https://www.python.org/downloads/windows/>（安装时勾选 Add python.exe to PATH）。

若要指定解释器，设置环境变量 `WARDROBE_PYTHON` 指向 `python.exe` 的完整路径后再运行 `start.bat`。

浏览器打开 `http://127.0.0.1:8765`

## 手动安装

需要 Python 3.11+。在仓库根目录：

```bash
python -m venv tag_manager/.venv
tag_manager\.venv\Scripts\python.exe -m pip install -r tag_manager/requirements.txt
tag_manager\.venv\Scripts\python.exe -m tag_manager.run
```

已有 3.11+ 环境时也可：

```bash
pip install -r tag_manager/requirements.txt
python -m tag_manager.run
```

## 目录结构

```
tag_manager/
├── app.py                 # FastAPI 路由
├── db.py                  # SQLite 数据库定义与操作
├── tag_api.py             # 面向外部 Agent 的 Tag 库 v1 API
├── run.py                 # 启动入口
├── import_magic_book.py   # 魔导书 Excel 导入逻辑
├── tag_taxonomy.py        # Tag 全量分类器（受控一/二级分类）
├── tag_taxonomy_maps.py   # 作品族与角色对照表
├── organize_tag_library.py # 全库重分类入口（默认 dry-run，--apply 写库）
├── gallery.py             # 图库扫描
├── workflows.py           # 工作流扫描、导入与导出
├── folder_ops.py          # 图库/工作流共享文件夹操作
├── video_crypto.py          # 内置解密核心（AES-256-GCM / Scrypt，CORE_VERSION 2.0.3）
├── video_decrypt_adapter.py # 运行环境自检与错误映射（薄适配，调用内置核心）
├── video_decrypt_service.py # 流式上传、任务队列、进度字段与受管文件
├── video_decrypt_routes.py  # 视频解密页面与 HTTP 接口
├── find_python.py           # 探测本机 Python 3.11+（供仓库根 start.bat 调用）
├── llm.py                 # LLM API 调用
├── default_prompts.py     # 默认模板和系统提示词
├── tag_wardrobe.sqlite3   # SQLite 数据库（自动生成）
├── requirements.txt       # 依赖列表
├── static/
│   ├── style.css          # 主界面样式
│   ├── folder-management.js # 文件夹菜单与弹窗交互
│   └── gacha/             # AI 提示词抽卡页面
└── templates/
    ├── base.html          # 布局
    ├── index.html         # 首页
    ├── tags.html          # Tag 库
    ├── characters.html    # 角色卡
    ├── recipes.html       # 配方库
    ├── workshop.html      # 提示词工坊
    ├── gallery.html       # 图库
    ├── workflows.html     # 工作流库
    ├── video_decrypt.html # 视频解密
    ├── _folder_management_dialogs.html # 共用文件夹弹窗
    └── llm.html           # LLM 设置兼容页
```

## 使用流程

### 1. 导入 Tag

将 `魔导书.xlsx` 放在 `提示词/` 目录下，首页点击「从魔导书重新导入」。

Excel 格式要求：
- 每个 sheet 对应一个一级分类（如 `1.镜头`、`2.人物`）
- 每两列为一组：左列英文 tag，右列中文解释
- 行内出现的中文短标题会被识别为二级分类

### 2. 浏览和挑选 Tag

进入 Tag 库页面：
- 点击一级分类 tab 筛选大类
- 点击二级分类 tab 进一步细分
- 点击 tag 卡片加入已选区域
- 点击「复制已选」将提示词复制到剪贴板

### 3. 管理分类

- 一级分类栏末尾点击「+ 新增分类」
- 开启「修改 Tag 模式」后，分类旁出现删除按钮
- 二级分类在编辑 tag 或新增 tag 时通过下拉框管理

### 4. 图库

将图片放入 `tag_manager/gallery/`，应用每次启动时会自动扫描一次并提取可识别的 ComfyUI 或生成参数元数据。运行期间新增素材后，也可以在图库点击「扫描图库」，或直接上传图片、导入 ZIP。

### 5. 工作流库

将 ComfyUI workflow JSON 放入 `tag_manager/workflows/`，进入工作流页面点击「扫描工作流」。工作流卡片可下载，也可直接拖到 ComfyUI 中导入。

### 6. 管理图库和工作流文件夹

- 文件夹卡片右上角的竖排三点菜单提供“移动到……”和“删除文件夹”。
- 进入子目录后，也可在工具栏管理当前文件夹；根目录不能移动或删除。
- 非空文件夹删除前会列出子文件夹、已管理文件和其他文件数量，必须额外勾选确认。
- 移动后数据库记录 ID、标题、分类、备注、评分等人工字段保持不变。
- 同名目标、自身及自身后代会被拒绝，不会自动覆盖或合并。

详细操作见 [文件夹管理使用说明](docs/05-参考资料/文件夹管理使用说明.md)。

### 7. 解密加密视频

开箱即用：解密核心已内置（AES-256-GCM / Scrypt，兼容加密插件 2.0 生成的 `.evideo`）。解密核心由上游作者授权以 MIT 内置。进入侧边栏「视频解密」，选择 `.evideo`、输入密码并提交，完成后下载带普通索引、可显示总时长和拖动进度的 MP4。

- 上传按 1 MiB 分块写入，不会一次性把完整视频读入内存。
- 同一时间只处理一个视频，其他任务依次排队（队列串行）。
- 密码只在当前请求和任务内存中使用，不写入数据库或任务历史（密码不落库）。
- 应用重启时未完成任务会标记为「已中断」，需要重新提交密码。
- `.evideo` 使用 Scrypt 派生密钥与 AES-256-GCM 认证加密，密码错误或密文被篡改都会终止并清理部分输出。
- 解密直接恢复已压缩的 H.264/YUV420P + AAC MP4，不转码、仅重封装播放索引，不损失画质。
- 2.0 不兼容 1.x 的像素置换 MKV；旧文件应使用保留的 1.4.0 工具先恢复。

### 8. LLM 助手

在 LLM 助手页面配置 API 地址、密钥和模型名，即可用大模型辅助整理提示词。

### 9. 外部 Agent 管理 Tag 库

- API 根路径：`http://127.0.0.1:8765/api/v1`
- 交互式接口文档：`http://127.0.0.1:8765/docs`
- OpenAPI 文件：`http://127.0.0.1:8765/openapi.json`
- 支持 Tag 单项增删改查、最多 500 条批量覆盖/删除、分类与二级分类维护、整库导入导出。

完整字段、错误码和调用示例见 [Tag 库开放 API 使用说明](docs/05-参考资料/Tag库开放API使用说明.md)。

## 数据存储

使用 SQLite，数据库文件为 `tag_manager/tag_wardrobe.sqlite3`，首次启动自动创建。

主要表：
| 表 | 用途 |
|---|---|
| categories | 分类定义（名称、排序、用途） |
| tags | 单个 tag（英文、中文、分类、二级分类、来源） |
| tag_groups | 提示词组合（正/负提示词） |
| prompt_templates | 提示词模板 |
| gallery_images | 图库图片及元数据 |
| workflows | 工作流路径、节点信息和人工维护字段 |
| llm_settings | LLM API 配置 |
| characters | 角色卡基础信息 |
| character_outfits | 角色服装与对应提示词 |
| recipes | 配方与生成参数 |
| gacha_store | AI 提示词抽卡的非敏感用户数据 |
| video_decrypt_jobs | 视频解密任务状态、受管相对路径与错误摘要（不保存密码） |

## 本地共同文档

`docs/` 用于不同 agent 共享任务交接、计划、架构、开发记录、测试报告和使用说明。该目录包含本地工作资料并受 `.gitignore` 忽略，入口为 [多 Agent 共同文档索引](docs/README.md)。

## 技术栈

- Python 3.11+
- FastAPI + Uvicorn
- Jinja2 模板
- SQLite（无需额外数据库）
- openpyxl（Excel 读取）

## 更新日志

### v1.28.0

- 新增 Electron + React 19 桌面壳，提供托盘、Python 侧车与便携版 `.exe`
- 主要模块改为原生页面：Tag 库卡片网格与已选工作台、Comfy 部署驾驶舱、工坊、漫画、视频解密、更新与抽卡
- 后端修复下载双挂路由、部署停止抢占、LLM 非阻塞与工坊继承、在线更新互斥锁，以及 PNG 内嵌 ComfyUI 工作流提取
- 集成全套月钩衣架应用图标，覆盖窗口、系统托盘、网页与便携版 `.exe` 的 PE 图标
- 部署页面右上角「扩展部署与预下载」菜单补充常规部署提示、强制重建、预下载及强制重下说明
- 新增 Modal 官方显卡单价目录（含 B300）、切换显卡及顶栏单价与显存展示，基于 `modal billing summary` 和活跃容器时长提供月度额度查询与实时消耗估算
- 为部署访问地址、脚本元数据预热地址及近期作业地址增加模糊保护，点击后显示，失去焦点后恢复模糊

### v1.27.2

- 左侧图标导航在窗口变矮时可滚动，底部入口不再被裁切
- 保持窄轨视觉，品牌区固定在顶部

### v1.27.1
- **修复**：修复了在 SPA 导航到工坊页时，因脚本异步加载时序问题导致的 AI 助手无法打开及部分按钮无响应的 bug。

### v1.27.0

- 重构首页导览卡片，覆盖所有模块
- 增加最近配方与角色卡的动态预览
- 升级全站视觉语言

### v1.26.1

- 优化 Tag 库加载延迟：添加 category/updated_at 等常用字段索引，缩减服务端不必要的数据查询返回

### v1.26.0

- SPA 导航新增 AbortController 与导航序号：新导航取消旧请求，晚到的旧响应直接丢弃不再全量替换；导航进行中忽略同链接重复点击
- heavy 页面检测改声明式：大页面模板在 <main> 上声明 data-heavy，取消导航前 querySelectorAll('*') 全树扫描
- 角色卡与 LoRA 库列表分页：后端 LIMIT 上限 + 前端「加载更多」追加批次，首屏不再渲染全量卡片
- 图库 Lightbox 详情按需加载：新增 /api/gallery/{id} 单条详情接口，列表页不再内联全部提示词/参数/metadata

### v1.25.1

- 修复前端隐藏层退出渲染树策略，减少重绘与内存占用
- 优化页面轮询逻辑，按需启停定时器
- 补充页面销毁时的清理逻辑（全局变量及事件监听释放）

### v1.25.0

新增启动时更新提醒弹框。页面加载时异步调用检查接口，若有新版本将在右上角弹出 5 秒倒计时提醒框，带有新版本号及更新页链接，倒计时结束自动关闭，亦可手动关闭。服务端提供内存短缓存防止短时间重复请求，前端通过 `sessionStorage` 限制每个浏览器会话仅提醒一次。UI 样式对齐现有深色主题并使用 CSS 动画实现倒计时进度条。

### v1.24.15

GitHub 同步更新：侧边栏新增「检查更新」入口与 /update 页面，一键从公开仓 JadeCake5/night-wardrobe 拉取最新版。检查接口从远程 README 解析「当前版本」与本地比较，落后时展示远程版本并提供「立即更新」按钮；更新接口从 codeload 下载 zip 到临时目录，只覆盖 zip 内 tag_manager 子树中存在的代码文件，本地多余文件不删除；数据黑名单（tag_wardrobe.sqlite3、gallery、workflows、manga、manga_downloads、manga_config.json、tag_library.json、.venv、__pycache__、视频输出目录）写死绝不触碰；先备份将被覆盖的本地文件再写入，任一环节失败自动回滚并返回清晰中文错误；网络超时 15/30 秒，复用漫画下载的代理配置，zip 解压防路径穿越。补版本解析、版本比较、黑白名单、zip-slip、回滚、路由契约测试（全部 mock 网络）。更新完成后提示手动重启生效。OpenAPI 应用元数据已同步为 **v1.24.15**

### v1.24.14

APNG 合成后续帧分辨率损失修复：旧实现以首帧（封面）尺寸为统一画布基准，pad 策略用 `thumbnail` 归一化后续帧——首帧为上传的小封面而页图更大时，所有后续页图被等比缩小到封面尺寸，输出变糊变小。现改为先扫描全部帧（含封面）取逐维最大尺寸作为统一画布，封面也走同一归一化路径；pad 策略下小帧保持原尺寸居中留白、完全不重采样（不放大——放大不增加信息量只会虚化并增大文件），stretch 统一拉伸到画布、crop 裁到画布宽高比后填满，语义不变。补混合分辨率画布一致性、小封面+大页图零降采样、三策略行为等回归测试。OpenAPI 应用元数据已同步为 **v1.24.14**

### v1.24.13

工坊配方选择即时持久化修复：F5/刷新后已删除的配方选择会复活，根因是 Chromium 表单状态恢复——浏览器在用户交互过的 select/textarea 上恢复的值发生在页面内联脚本之后，而 restoreWorkshopState 仅在 `_persist_<id>` 键存在时才回写 `el.value`，× 清除删掉键后浏览器复活旧值即获胜；现改为对 5 个配方下拉与 2 个自定义补充框一律显式回写 `el.value = sessionStorage.getItem('_persist_' + id) || ''`（缺失时置空压过浏览器恢复），onCharChange 重建服装选项后再次回写服装值，并在 `window.load` 后二次执行 restoreWorkshopState（`{ once: true }`）确保压过浏览器表单恢复时机；SPA 内导航同步路径不变。补表单状态恢复兜底契约测试。OpenAPI 应用元数据已同步为 **v1.24.13**

### v1.24.12

工坊手改提示词即时持久化：点击文本进入编辑后，原实现仅在 blur / Ctrl+Enter 提交时才把内容写回 sessionStorage，中途刷新页面手改内容即丢失且被配方默认值覆盖；现改为编辑态每次 input 即把 `{text, base}` 写入 `editedKey` 检查点并同步更新 editedTrack/editedBase，刷新后恢复的是手改内容而非默认值；Esc 取消编辑时按编辑前快照回滚 editedTrack/editedBase 并还原或清除检查点。补工坊编辑持久化契约测试。OpenAPI 应用元数据已同步为 **v1.24.12**

### v1.24.11

修复 LLM 请求被 Cloudflare 拦截：llm.py 三处对外请求统一携带浏览器 User-Agent 与 Accept: application/json，穿透 Cloudflare 对 Python-urllib 指纹的 403 error code: 1010 拦截，工坊助手与抽卡同时受益；补请求头契约测试。OpenAPI 应用元数据已同步为 **v1.24.11**

### v1.24.10

工坊 AI 提示词助手 LLM 配置与抽卡完全独立：服务端改用独立 `copilot_llm_settings` 表持久化，首次启动从旧 `llm_settings` 一次性拷贝种子数据，此后两边互不影响；`GET/POST /api/copilot/settings` 读写独立命名空间，gacha 配置变更不再泄漏进助手配置。OpenAPI 应用元数据已同步为 **v1.24.10**

### v1.24.9

紧急修复因发布脚本编码导致的 static/style.css 文件损坏与 UI 样式崩坏问题，CSS 缓存 `?v=92`。OpenAPI 应用元数据已同步为 **v1.24.9**

### v1.24.8

全面重构 Copilot 助手设置，彻底对齐抽卡界面的深色毛玻璃现代抽屉外观，CSS 缓存 `?v=91`。OpenAPI 应用元数据已同步为 **v1.24.8**

### v1.24.7

集成具有铬面金属质感的星芒胶囊作为 Copilot 入口，CSS 缓存 `?v=90`。OpenAPI 应用元数据已同步为 **v1.24.7**

### v1.24.6

修复密码显隐与各类内部图标按钮 Hover 位移错乱问题，CSS 缓存 `?v=89`。OpenAPI 应用元数据已同步为 **v1.24.6**

### v1.24.5

实施视频解密双栏仪表盘化布局，CSS Grid Area 无损 DOM 升级，CSS 缓存 `?v=88`。OpenAPI 应用元数据已同步为 **v1.24.5**

### v1.24.4

视频解密页面密码显隐与重试交互修复，全面 UI 美化，CSS 缓存 `?v=87`。OpenAPI 应用元数据已同步为 **v1.24.4**

### v1.24.3

视频解密工具页 UI 修复：删除等异步操作改走 JSON + 全站深色 toast 反馈，不再被 303 重定向吞掉；提交即在任务列表插入「上传中」占位卡承载进度条，202 后原位转「排队中」，表单进度复位并清空文件与输出名称；密码框 👁 显隐切换；失败/中断卡片按 error_code 显示友好文案，提供「重新解密」回填输出名并聚焦密码框，注明密文已自动清理需重新上传；拖放区补齐 dragover 高亮与 DataTransfer 真拖放，文件选择支持 multiple 多文件同一密码串行入队；轮询支持 visibilitychange 暂停/恢复、连续失败 3 次显示「连接中断，正在重试」并指数退避、内容无变化不替换 DOM；操作按钮按状态分层（取消排队 / 下载 MP4 / 删除 / 重新解密），删除确认改用全站自定义对话框替换 window.confirm；空态加「选择 .evideo 文件」CTA，uploading 状态不再显示 0.00 MB。CSS 缓存 `?v=92`。OpenAPI 应用元数据已同步为 **v1.24.9**

### v1.24.2

图库图片 meta 解析修复：ComfyUI 工作流中提示词直接以字符串存放在 Efficient Loader / WeiLin 等节点的 positive/negative 输入里，或经 ControlNetApplyAdvanced 等传递节点间接连到 KSampler，原回溯逻辑只认 text 输入与 conditioning/clip 链接导致 positive/negative 解析为空，现按连线意图沿同名输入继续回溯并读取字符串；JPEG 的 UserComment 常存于 EXIF 子 IFD(0x8769) 而非顶层，原读取只遍历顶层标签导致漏掉，现同时遍历子 IFD 并跳过 IFD 指针标签避免垃圾键。OpenAPI 应用元数据已同步为 **v1.24.2**

### v1.24.1

工坊 AI 提示词助手对话框 UI 微调：头部标题栏 56px→44px，设置齿轮与关闭按钮收紧为 28px 紧凑图标按钮（齿轮不再误吃全局紫色渐变按钮样式），composer 输入框压低（min-height 108px→60px、max-height 220px→150px，以更高优先级选择器覆盖 Island 构建产物样式），消息列表区域吃掉释放出的空间；面板高度改为跟随 flex 行自然撑满（sticky + max-height `calc(100vh - 108px)`），任何常用视口高度下页面不出垂直滚动条；CSS 缓存 `?v=85`。OpenAPI 应用元数据已同步为 **v1.24.1**

### v1.24.0

工坊 AI 提示词助手 API 配置对齐抽卡界面完善度：服务商预设下拉（硅基流动 / DeepSeek / OpenAI 兼容，选中自动填默认 Base URL 与模型，可手改）、按服务商分别记忆 Base URL / 模型 / API Key（localStorage `copilot_api_*` 前缀）、超时时间与重试次数设置（默认 60000ms / 3 次，服务端持久化到 `llm_settings`，旧客户端不带新字段时保留旧值不报错）、连接状态区分「已连接 / 已配置未测 / 未配置」、测试连接按配置超时与重试；CSS 缓存 `?v=83`。OpenAPI 应用元数据已同步为 **v1.24.0**

### v1.23.0

工坊 AI 提示词助手设置对齐抽卡：启用开关、服务地址/模型、默认 system prompt 写入同一份 `llm_settings`；`GET/POST /api/copilot/settings` 不回传明文密钥，空 Key 保留原值；工坊齿轮与助手面板齿轮以 Toast 反馈保存/测试/拉模型，不再整页刷新

### v1.22.0

视频解密开箱即用：解密核心已内置 AES-256-GCM / Scrypt，`CORE_VERSION` 2.0.3，兼容加密插件 2.0 生成的 `.evideo`；解密核心由上游作者授权以 MIT 内置，不再依赖外部解密仓库或本地解密配置文件。运行中任务展示 `progress` / `progress_message` 进度条。仓库根 `start.bat` 一键启动：自动选择 ≥3.11 最佳解释器，venv 位于 `tag_manager/.venv`，可用 `WARDROBE_PYTHON` 指定解释器。OpenAPI 应用元数据已同步为 **v1.22.0**

### v1.21.0

Workshop Copilot 会话持久化：正式 Session 存 SQLite，支持新建/切换/重命名/删除/搜索，刷新与离开工坊后可恢复 Diagnosis/Diff/Apply 状态；发送给 LLM 的历史经裁剪适配，当前工作区优先于旧快照；Pending 请求按 session_id 隔离。不含云同步、自动 Apply 或自动恢复旧 Prompt。同版后续重组 Session History UI 信息架构：IDE 式扁平 Session 触发条，搜索框收敛进切换 Popover，重命名/删除收敛到独立「会话历史」视图的 ⋯ 菜单，旧上下文改 compact 提示横幅；历史 Diff 在当前 Prompt 已变化时进入 stale 态禁止直接 Apply，必须用当前 Prompt 重新检查后再显式应用

### v1.20.1

LLM 设置改为工坊内嵌：移除侧栏「AI 设置」独立选项卡；工坊 header 增加齿轮入口，以既有 folder-dialog 保存 OpenAI 兼容配置并复用 `POST /llm/settings`；`/llm` 仅作兼容设置页，去掉「对话 / 辅助分类」主入口，由工坊 Copilot 承担

### v1.20.0

工坊稳定性与 Copilot 工具调用：修复 SPA 二次进入时内联脚本因顶层 `const`/`let` 死亡；工坊工具栏 AI 助手 / 复制全部 / 更多操作以及 Positive/Negative 复制改为 SVG 图标按钮，并移除格式化/排序/清理重复共 6 个死占位；Copilot 建议列表从重背景卡片改为紧凑可勾选列表，checkbox 不再吃全局 input 样式；侧栏新增「AI 设置」入口指向既有 `/llm`；Copilot 落地真 function-calling 工具循环——`llm.py` 新增 `chat_completion_with_tools`，新建 `copilot_tools.py` 提供 7 个只读工具，`copilot_service` 加 `_tool_loop`、服务商不支持 tools 时静态降级，终局仍走 JSON 校验与一次纠正重试，端点支持 `use_tools=false`。AI 仍不自动 Apply

### v1.19.0

工坊 Copilot 接入真实服务端 LLM：新增 `POST /api/workshop/copilot`，复用 `llm_settings` 与 `chat_completion_messages`，`llm.py` 增加可选 `response_format` 透传以启用 JSON mode；服务端 `copilot_service.py` 集中维护 system prompt 与 7+1 动作预设、组装 messages、JSON 提取 + Pydantic schema 校验 + 一次纠正重试，畸形输出安全失败、绝不把 raw text 当成功喂给 Diff；前端新增 `realBackend.ts` 以 fetch + 90s AbortController 调本地端点，`CopilotService.backend` 由 mock 切到真实，`App.tsx` 补 error turn；密钥仅存服务端，前端源码与构建产物均无密钥。同版修复生命周期：收起 Copilot 只隐藏 Pane、不再 unmount，会话保留，离开 Workshop 页面 cleanup 才卸载 Island。AI 仍不自动 Apply，须逐条勾选并显式「应用选中项 / 应用全部」才写回 Prompt

### v1.18.0

工坊 Copilot 改为隔离 React Island：`frontend/copilot` 以 Vite 构建到 `static/copilot/`，源码接入 Vercel AI Elements 的 Conversation / Suggestion / Task 与精简 PromptInput / Message 外壳；诊断卡、Diff、上下文开关仍为工坊自研；docked 布局与 `applyOperations` 留在原生壳

### v1.17.0

工坊 AI 助手改为桌面 IDE 式停靠面板：与配方区 / Prompt 工作区同一布局层级，打开后重新分配宽度而不是 overlay 遮罩；宽屏 docked，视口不足 1200px 才降级为 overlay；面板之间可拖拽调宽；空态顶对齐，composer 固定在面板底部；关闭语义为收起面板

### v1.16.0

工坊「AI 助手」抽屉重构为对话式面板：会话流 + 用户/助手/错误三类消息、执行阶段列表、结构化诊断卡与 diff 卡；composer 自增长、内嵌发送按钮、Enter 发送 / Shift+Enter 换行；`[Positive][Negative][Recipe]` 上下文开关直接决定发送载荷；空态给 4 枚建议 chips 与「更多」展开其余 3 个快捷操作，会话开始即隐藏；AI 建议必须逐条勾选并显式点击「应用选中项 / 应用全部」才写回 Prompt，应用或放弃后该卡转只读；会话不持久化，抽屉关闭即清空。交互规范参考 vercel/ai-elements（Apache-2.0），未引入其代码与依赖，本版仍为前端架构与演示数据，真实 AI 接入待后续版本

### v1.15.0

工坊页紧凑 Prompt 工作台（紧凑 Header + 单层配方面板、× 清除内嵌下拉框、自定义补充按需展开、分类过滤 chips 兼作图例、Prompt 编辑器块带 tag/字符统计与「已编辑」徽标、点击文本即可编辑且手工编辑不再被配方变化静默覆盖、「清除全部」二次确认）

### v1.14.1

APNG 首帧独立停留时长（封面帧与后续帧可分别设置延迟，默认首帧 2000ms）

### v1.14.0

漫画工具页紧凑桌面工具布局（segmented 模式切换、定宽表单、sticky 任务列表、设置抽屉）

### v1.13.x

漫画下载页（JM 车牌号后台下载整本漫画合成 PDF/APNG，首帧可上传，单任务队列、阶段进度、代理与镜像域名可配）与搜索框收紧

### v1.12.2

图库/工作流扫描刷新图标旋转动效

### v1.12.1

Tag 库「Tag修改」开关从工作台移到页面头部；工作流页工具栏与文件夹卡菜单按图库风格纯图标化，上传折叠面板收为图标按钮，气泡开关逻辑共享进 folder-management.js

### v1.12.0

图库文件夹/图片卡右上角下拉菜单改图标按钮 + 文字提示；视频解密页改 AJAX 局部刷新：上传完成、任务终态、删除均只局部替换任务列表，不再整页跳转重置界面位置

### v1.11.0

图库工具栏纯图标化与上传/导入定向入库、增量扫描提速

### v1.10.2

Tag 编辑/新增的二级分类随一级分类级联与配方库复制按钮修复

### v1.10.1

LoRA 预览图顶部对齐

### v1.10.0

全库约 6000 条 Tag 重分类（合并重叠一级分类、清掉 Excel 表头垃圾二级分类、角色按作品归组）

### v1.9.1

工坊角色下拉框撑宽修复

### v1.9.0

全页面紧凑工具栏化

Tag 开放 API 的接口前缀保持 `/api/v1`
