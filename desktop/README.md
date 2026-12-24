# ego desktop — VS Code 风格客户端

为 `ego` agent 做的 Electron 桌面客户端，界面借鉴 VS Code（活动栏 / 资源管理器 / 标签页编辑器 / 状态栏）
与 Cline、Cursor、OpenCode Desktop 的 Agent 侧栏，把「看代码」和「指挥 agent」放在同一个窗口里。

![screenshot](screenshot.png)

## 界面布局

| 区域             | 功能                                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 顶栏             | 拖拽区 + `文件 / 新会话 / 设置` 菜单 + 侧边栏/对话面板开关（右侧留给系统窗口按钮）                                                         |
| 活动栏（左）     | 资源管理器、搜索、会话历史、聚焦对话、设置                                                                                                   |
| 侧边栏           | 文件树（懒加载目录，点文件打开）；工作区搜索（区分大小写 / 正则，点击结果跳到行）；历史会话列表                                              |
| 主编辑区         | 标签页（未保存圆点、关闭确认、Ctrl+S 保存）+ CodeMirror 6 编辑器（JS/TS/JSON/Markdown/Rust 语法高亮，VS Code 配色）                          |
| Agent 对话（右） | 用户气泡、工具卡片（运行中转圈 → ✓ 耗时 / ✗ ERROR，点击展开完整输出）、Markdown 回答（代码块带复制）、验证闸门/压缩提示、停止按钮、新会话 |
| 状态栏           | 工作区路径、Agent 状态指示灯、模型、token ↑↓、缓存命中率、会话 ID                                                                          |
| 设置弹窗         | 服务商（DeepSeek / OpenAI / Anthropic Claude / OpenRouter / 自定义）、接口协议（OpenAI 兼容 / Anthropic Messages）、模型、Base URL、API Key；切换服务商自动填充预设，Key 仅落盘本机 userData |

## 启动

```bash
cd D:\ego\desktop
npm install          # Electron 45 + CodeMirror 6 + esbuild（devDependencies）
npm start            # 先 esbuild 打包编辑器，再启动 Electron
```

也可以直接：

```bash
node scripts/build-renderer.mjs
./node_modules/electron/dist/electron.exe .    # Windows
```

### API Key 配置（任选其一）

1. 启动后点右上角「设置」或 `Ctrl+,`，填入 Key 保存（存到 `%APPDATA%\ego-desktop\settings.json`）。
2. 环境变量：`DEEPSEEK_API_KEY` 或 `EGO_API_KEY`（也可同时指定 `EGO_MODEL`、`EGO_BASE_URL`）。
3. 已有 `~/.ego/config.json` 也会被读取。

没有配置 Key 时，首次发送任务会自动弹出设置窗口。

## 快捷键

| 快捷键                      | 功能            |
| --------------------------- | --------------- |
| `Ctrl+O`                  | 打开文件夹      |
| `Ctrl+S`                  | 保存当前标签页  |
| `Ctrl+B`                  | 显示/隐藏侧边栏 |
| `Ctrl+,`                  | 打开设置        |
| `Enter` / `Shift+Enter` | 发送 / 换行     |
| `Esc`                     | 关闭设置弹窗    |

## 工作方式

```
renderer (index.html + app.js + editor.bundle.js)
   │  window.egoAPI (preload.cjs, contextIsolation)
   ▼
main.cjs (Electron 主进程)
   ├─ 文件系统 / 搜索 / 会话历史 / 设置  (IPC)
   └─ spawn: ego serve  (ELECTRON_RUN_AS_NODE=1 + ../bin/ego.mjs)
          │  JSON lines over stdin/stdout
          ▼
      Agent 内核 (验证闸门 / 工具校验 / 压缩 / 缓存前缀 / 会话 JSONL)
          ▼
      api.deepseek.com  (deepseek-flash)
```

- 主进程只负责窗口、文件与协议转发；所有 agent 逻辑仍在 `ego` 内核里，CLI 与桌面端行为一致。
- 同一 `sessionId` 的多轮消息复用同一个 Agent 实例（保留上下文、todo、缓存前缀）。
- 会话日志写入 `~/.ego/sessions/*.jsonl`（可用 `EGO_SESSION_DIR` 覆盖），侧边栏「会话历史」可只读回放。
- 设置变更（模型 / Base URL / Key）会重启 `ego serve` 子进程，下一次对话生效。

## 自动化测试（无需人工点击）

`main.cjs` 支持环境变量驱动 UI 自动化（用于回归/截图）：

```bash
EGO_UI_WORKSPACE=<工作区> \
EGO_UI_EVAL_FILE=tests/ui-eval.js \
EGO_UI_EVAL_OUT=out.json \
EGO_UI_SCREENSHOT=shot.png \
./node_modules/electron/dist/electron.exe .
```

- `tests/ui-eval.js`：展开文件树 → 打开 `src/utils.js`（验证编辑器渲染）→ 检查设置弹窗 →
  发送真实任务「写 node:test 单测并运行」→ 收集消息、工具卡片、状态栏、会话历史。
- `tests/ui-history-eval.js`：切换会话历史、只读回放、返回当前会话。

实测（真实 DeepSeek API）：4 个工具卡片全部 `ok`（bash ×3 + write_file ×1），
状态栏 `↑9.9k ↓581 缓存命中 87.9%`，会话进入历史列表并可回放。

## 打包与安装包

```bash
# 在 ego 根目录先构建 CLI exe（桌面端会内置它，用于「安装 ego 命令」）
cd .. && npm run build:exe && cd desktop
npm install
npm run dist          # electron-builder --win nsis → ../release/
```

产物（项目根目录 `release/`，NSIS 会清空该目录，CLI 安装包需在其后构建）：

| 文件 | 说明 |
|---|---|
| `ego-desktop-setup-0.1.0.exe` | 桌面客户端安装向导（146 MB）：可选安装目录、桌面/开始菜单快捷方式、卸载程序 |
| `D:\ego\release\win-unpacked\ego.exe` | 免安装版，直接运行 |

打包内容：

- `resources/app.asar`：`main.cjs`、`preload.cjs`、`renderer/*`
- `resources/ego-core/`：`bin/` + `src/` + `package.json`（agent 内核，由 `scripts/prepare-dist.mjs` 暂存）
- `resources/cli/ego.exe`：独立 CLI（`npm run build:exe` 产物）

打包后的 `ego.exe` 用 `app.isPackaged` 切换内核路径，并通过 `ELECTRON_RUN_AS_NODE=1` 用自身进程运行
`resources/ego-core/bin/ego.mjs serve`，目标机不需要安装 Node。

### 设置里的「命令行工具 (CLI)」

设置弹窗底部可以一键 **安装 / 卸载 ego 命令**（借鉴 DeepSeek Harness 的「Manage dsh Command」）：

- 安装：把内置的 `resources/cli/ego.exe` 复制到 `%LOCALAPPDATA%\Programs\ego\bin\ego.exe`，
  并把该目录加入用户 PATH（直接改注册表 `HKCU\Environment\Path`，保持 `REG_EXPAND_SZ`，不用会截断的 `setx`）。
- 卸载：删除 `ego.exe` 并从用户 PATH 移除该目录。
- 与独立 CLI 安装向导（`ego-cli-setup-0.1.0.exe`）装到同一个位置，二者互通。

### 自动化验证（打包版）

- `tests/ui-cli-install-eval.js` / `tests/ui-cli-uninstall-eval.js`：打开设置 → 点击安装/卸载 → 校验状态文案；
  实测安装后 `%LOCALAPPDATA%\Programs\ego\bin\ego.exe --version` 返回 `0.1.0`、用户 PATH 出现该目录，卸载后清理干净。
- `tests/ui-eval.js`：打包后的 `D:\ego\release\win-unpacked\ego.exe` 跑通真实 DeepSeek 任务（工具卡片、缓存命中、会话历史）。
- 桌面安装向导与 CLI 安装向导均做过 `/S` 静默安装 → 校验文件/快捷方式/PATH → `/S` 静默卸载测试。

## 已知限制

- 安装包未签名（无代码签名证书），Windows SmartScreen 可能提示。
- 仅提供 Windows x64 产物；未做自动更新（electron-updater）。
- 编辑器只支持 3MB 以内文本文件；不提供二进制/图片预览。
- 没有内置终端面板（agent 的 bash 输出在工具卡片里展开查看）。
- 历史会话为只读回放，不能在 UI 里续聊旧会话。
- 文件操作当前以本机用户身份进行，未接 OS 沙箱。
