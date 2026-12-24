# ego — 为 DeepSeek 模型自制的极简 coding agent

`ego` 是一个零第三方依赖的 Node.js 命令行 coding agent harness，按 DeepSeek V4.1 Flash
（`deepseek-flash`）的能力与短板设计：**窄工具 + 严格校验 + 状态外置 + 验证闭环 + 稳定缓存前缀**。

参考了 Pi（极简 4 工具内核）、Oppi（Pi 之上的单扩展改造）、Reasonix（cache-first / 工具调用修复）、
Claude Code（验证与 todo）和 DeepSeek Harness（沙箱与事件日志）的做法，只保留对这个模型真正有用的部分。

## 设计对照

| 我的特性 / 常见 harness 问题 | ego 的做法 |
|---|---|
| 强项：编码、并行工具调用、长任务、1M 上下文 | 独立只读调用并行执行；`parallel_tool_calls: true`；上下文预算默认 150k token，可调 |
| 弱项：复杂嵌套参数偶发漏字段（如 Goose `depends_on` 崩溃） | 每个工具参数先过 schema 校验、别名归一化、默认值补齐；失败返回带完整参数表的 `ERROR:` 给模型重试，校验器永不抛异常 |
| 缓存输入便宜，但前缀一变就失效（Composio：Claude Code 缓存命中仅 1.5%，成本 $0.195/成功） | 系统提示 + 工具定义逐字节固定（不含时间、cwd、随机数）；历史只在尾部追加，不重排；只在超预算时压缩一次并带锚点 |
| 差 harness 让模型狂读历史（OpenCode 8 倍 token） | 工具结果有上限；长输出保留 1/3 头 + 2/3 尾并落盘完整文件；纯只读调用并行 |
| 模型自报“完成了”不可信 | **验证闸门**：改过文件但之后没有成功的 bash 命令，模型想停时 harness 自动追问（最多 2 次） |
| 长任务状态只在上下文里易丢 | `todo_write` 落盘 `.ego/STATE.md`；文件名、验证记录、活动摘要进压缩锚点；会话 JSONL 可回放 |
| Pi 没有内置权限/沙箱；Oppi 修了 bash 超时与后台进程 | 文件工具强制工作区边界；bash 默认 300s 超时、输出写文件不走管道（避免 SIGPIPE/阻塞）、进度条回车折叠、POSIX 超时只杀前台 |
| 常见工具静默忽略错误参数（`cmd`/`file_path` 等） | 接受常见别名；缺必填参数时明确报错并列出全部参数；未知工具直接列出可用工具 |

## 工具（6 个）

| 工具 | 说明 |
|---|---|
| `bash(command, timeout?)` | 新 shell 执行；默认 300s；超时杀前台；输出 1/3 头 + 2/3 尾截断（默认 12000 字符），完整输出落盘 |
| `read_file(path, start?, end?)` | 带行号读取；默认最多 300 行并提示剩余行数 |
| `edit_file(path, old_string, new_string, replace_all?)` | 精确唯一匹配；返回改动行号 diff（不要求重读文件） |
| `write_file(path, content)` | 创建/覆盖，自动建目录 |
| `search_files(pattern, path?, glob?, ignore_case?, max_results?)` | 正则搜索，跳过 `.git` `node_modules` `target` `dist` `.ego` 等 |
| `todo_write(items)` | 写入 `.ego/STATE.md` 任务清单 |

别名：`file_path/filePath/file` → `path`，`cmd/script` → `command`，`old_str/new_str` → `old_string/new_string`，
`all/replaceAll` → `replace_all` 等。

## 快速开始

要求 Node.js ≥ 20（本机 v24.23.0 实测），**无需 `npm install`**（零依赖）。

```bash
cd D:\ego          # 项目根目录（或你克隆后的路径）

# 1. 配置 API key（任选其一）
export DEEPSEEK_API_KEY=sk-...          # 或 EGO_API_KEY；或 ~/.ego/config.json {"apiKey": "sk-..."}

# 2. 自检 + API 连通性
node bin/ego.mjs doctor --ping

# 3. 单次任务
node bin/ego.mjs "给 src/util.mjs 的 parse 函数补单元测试并运行"

# 4. 交互式多轮会话
node bin/ego.mjs chat

# 5. 安装成全局命令 ego（可选）
npm link
ego --version
```

任务参数为 `-` 或从管道输入时读 stdin：

```bash
cat task.txt | node bin/ego.mjs run -
```

## 打包成独立 exe（Node SEA）

```bash
cd D:\ego
npm install                 # 仅构建需要：esbuild + postject（运行/测试仍零依赖）
npm run build:exe           # → dist/ego.exe（约 87 MB，内置 Node 24 运行时，目标机无需装 Node）
```

流程：`esbuild` 把 ESM 入口打成单文件 CJS → `node --experimental-sea-config` 生成 SEA blob →
复制 `node.exe` → `postject` 注入 `NODE_SEA_BLOB` → 清理中间文件。

```bash
dist\ego.exe --version
dist\ego.exe doctor --ping
dist\ego.exe --cwd D:\some\project "任务"
dist\ego.exe                # 交互终端下无参数 = 进入 chat；双击 exe 即此效果
```

exe 不依赖项目目录，可复制到任意位置（例如 `%USERPROFILE%\.local\bin\ego.exe` 加入 PATH）。
没有环境变量时，把 key 写进 `%USERPROFILE%\.ego\config.json`：

```json
{
  "apiKey": "sk-...",
  "model": "deepseek-flash",
  "baseURL": "https://api.deepseek.com/v1"
}
```

注意：注入后原 `node.exe` 的数字签名失效，产物未签名，Windows SmartScreen 可能提示；
如需分发可自行用代码签名证书签名。

## 多服务商接入（OpenAI / Anthropic Claude / DeepSeek / 自定义）

内核按 **服务商预设（provider）+ 接口协议（apiFormat）** 两层工作：

| provider | 协议 | 默认 Base URL | 默认模型 | API Key 环境变量 |
|---|---|---|---|---|
| `deepseek`（默认） | openai | `https://api.deepseek.com/v1` | `deepseek-flash` | `DEEPSEEK_API_KEY` |
| `openai` | openai | `https://api.openai.com/v1` | `gpt-4.1`（按账号可用模型修改） | `OPENAI_API_KEY` |
| `anthropic` | anthropic | `https://api.anthropic.com` | `claude-sonnet-5-6` | `ANTHROPIC_API_KEY` |
| `openrouter` | openai | `https://openrouter.ai/api/v1` | `openai/gpt-4.1` | `OPENROUTER_API_KEY` |
| `custom` | 用 `--api-format` 指定 | 需 `--base-url` | 需 `--model` | `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |

- **openai 协议**：`POST {baseURL}/chat/completions`，`Authorization: Bearer`，工具走 `tools / tool_calls / tool` 字段（兼容 OpenAI、DeepSeek、OpenRouter、Ollama、vLLM 及各类中转网关）。
- **anthropic 协议**：`POST {baseURL}/v1/messages`，`x-api-key` + `anthropic-version: 2023-06-01`；系统提示提取到顶层 `system`，内部消息自动转换为 `tool_use` / `tool_result` 内容块，Anthropic 的 `cache_read_input_tokens` 计入缓存命中统计。
- API Key 解析顺序：`--api-key` > `EGO_API_KEY` > 服务商环境变量 > `~/.ego/config.json`。

```bash
# OpenAI
export OPENAI_API_KEY=sk-...
ego --provider openai --model gpt-4.1 "任务"

# Anthropic Claude
export ANTHROPIC_API_KEY=sk-ant-...
ego --provider anthropic "任务"

# OpenRouter
export OPENROUTER_API_KEY=sk-or-...
ego --provider openrouter --model openai/gpt-4.1 "任务"

# 任意 OpenAI 兼容端点（Ollama / vLLM / 代理）
ego --provider custom --base-url http://127.0.0.1:11434/v1 --model qwen3-coder "任务"

# 任意 Anthropic 兼容端点（例如 DeepSeek 的 Anthropic 兼容接口）
ego --provider custom --api-format anthropic \
    --base-url https://api.deepseek.com/anthropic --model deepseek-flash "任务"
```

`~/.ego/config.json` 示例：

```json
{
  "provider": "anthropic",
  "apiFormat": "anthropic",
  "baseURL": "https://api.anthropic.com",
  "model": "claude-sonnet-5-6",
  "apiKey": "sk-ant-..."
}
```

桌面客户端：设置弹窗选择「服务商」会自动填入对应接口协议 / Base URL / 模型，也可手动修改；状态栏显示 `服务商 · 模型`。

## 命令行选项

```
--provider <name>            deepseek | openai | anthropic | openrouter | custom（默认 deepseek）
--api-format <format>        openai | anthropic（默认跟随服务商预设）
--model <name>               默认跟随服务商预设
--base-url <url>             默认跟随服务商预设
--api-key <key>              建议改用环境变量
--max-turns <n>              单任务最多模型轮次，默认 60
--context-budget <tokens>    估算超阈值触发压缩，默认 150000
--keep-recent <n>            压缩时原样保留的最近消息数，默认 8
--bash-timeout <seconds>     默认 300
--max-output-chars <n>       bash 输出截断阈值，默认 12000
--cwd <dir>                  工作区目录，默认当前目录
--session-dir <dir>          会话 JSONL 目录，默认 ~/.ego/sessions
--session-id <id>            指定会话 id
--no-session                 不写会话日志
--verbose / --quiet          详细进度 / 静默进度
--no-parallel-tools          不发送 parallel_tool_calls:true
doctor [--ping]              查看配置 / 测试 API
```

环境变量：`EGO_API_KEY`（或 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY`）、
`EGO_PROVIDER`、`EGO_API_FORMAT`、`EGO_MODEL`、`EGO_BASE_URL`、`EGO_MAX_TURNS`、
`EGO_CONTEXT_BUDGET`、`EGO_BASH_TIMEOUT`、`EGO_MAX_OUTPUT_CHARS`、`EGO_SESSION_DIR`、`EGO_OUTPUT_DIR`、
`EGO_SHELL`、`EGO_HOME`。
配置文件：`~/.ego/config.json`，键名与默认配置一致（`provider`、`apiFormat`、`baseURL`、`model`、`apiKey`、`maxTurns`、
`contextBudgetTokens`、`bashTimeoutS`、`maxOutputChars` 等）。
优先级：默认值 < 配置文件 < 环境变量 < 命令行参数。

## 架构

```
ego/
  bin/ego.mjs         CLI：run / chat / doctor，参数解析，进度与统计输出
  src/config.mjs      默认配置、环境/文件/flag 合并、API key 解析
  src/prompt.mjs      完全静态的系统提示（稳定前缀）
  src/tools.mjs       6 个工具定义、别名/schema 校验、执行实现
  src/shell.mjs       bash 执行：超时、进程树、输出落盘、截断、CR 折叠
  src/llm.mjs         OpenAI 兼容客户端：重试、usage/缓存字段归一化、清理 reasoning
  src/agent.mjs       主循环、并行调度、验证闸门、压缩、会话 JSONL、统计
  tests/              node:test 单元测试 + 本地 mock LLM 全链路测试
```

### 主循环

1. 估算 `system + tools + messages` token 数，超过 `contextBudgetTokens` 先压缩旧消息。
2. 调 `/chat/completions`（`tools` + `tool_choice:auto` + `parallel_tool_calls:true`）。
3. 记录 usage（`prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`）。
4. 有 `tool_calls`：全部是 `read_file`/`search_files` 时并行执行，否则按顺序逐个执行；
   结果按 `tool_call_id` 追加为 `tool` 消息。
5. 无 `tool_calls`：若改过文件但此后没有成功（exit 0）的 bash 命令，注入 `[harness]` 提示要求验证，
   最多追问 2 次；否则返回最终回答。
6. 单任务超过 `maxTurns` 返回失败并保留最后文本。

### 缓存设计

- 系统提示是模块常量；`workspace` 路径只放进首条 user 消息。
- 历史消息只在尾部追加；不重排、不改写旧消息。
- 只有超出上下文预算才压缩：压缩点必须落在非 `tool` 消息边界（通常是 user，必要时是带
  `tool_calls` 的 assistant，保证 tool 结果不孤立），把旧前缀压成一条 `[compacted context]`
  user 消息，保留最近 `keepRecentMessages` 条原文。
- 每轮 stderr 统计行输出 `cache_hit=百分比`，可直接观察前缀缓存效果。

### 压缩摘要内容（确定性，不额外调模型）

- 原始任务、`.ego/STATE.md` 清单、已改文件列表、最近一次成功验证命令；
- 旧消息活动摘要（USER / ASSISTANT / CALL 工具(参数摘要) / RESULT / RESULT ERR）；
- 完整会话 JSONL 路径（供 `bash grep/sed` 查细节）。

### 输出截断

- bash：保留前 1/3、后 2/3，按行边界切；marker 给出省略字符数、完整输出文件路径和检索提示；
  进度条 `\r` 帧折叠只留最后一帧。
- read_file：默认 300 行，带剩余行提示；单文件 > 5MB 或二进制拒绝并提示替代方案。
- edit_file：返回改动行 diff，最多 80 行 / 3000 字符。
- search_files：最多 100 条或 20000 字符。

## 测试

```bash
npm test
# 等价于 node --test tests/tools.test.mjs tests/loop.test.mjs
```

当前 20 个测试（全部通过）：

- 截断 / 回车折叠 / token 估算；
- schema 校验、别名、缺参报错、todo 校验；
- write/read/edit、歧义替换、路径越界、行区间、glob 搜索、todo 落盘；
- bash 成功/失败退出码、超时杀进程、输出截断、进度条折叠；
- mock LLM 全链路：写文件 → bash 验证 → 最终回答、usage/缓存统计、会话日志、
  reasoning_content 不回传、验证闸门追问、坏参数恢复、并行只读调用、手动与自动压缩。

## 桌面客户端（VS Code 风格）

`desktop/` 是基于 Electron + CodeMirror 6 的图形客户端：活动栏、文件树、标签页编辑器、工作区搜索、
右侧 Agent 对话面板（工具卡片 / Markdown / 验证闸门提示）、会话历史回放、状态栏（token / 缓存命中率）。
通过 `ego serve`（JSON-lines over stdio）复用同一 Agent 内核。

```bash
cd D:\ego\desktop
npm install
npm start
```

详见 [desktop/README.md](desktop/README.md)。

## 安装包（Windows x64）

产物在 `release/`：

| 文件 | 说明 |
|---|---|
| `ego-cli-setup-0.1.0.exe` | **CLI 安装向导**（NSIS，22.8 MB）：装到 `%LOCALAPPDATA%\Programs\ego\bin`，写入用户 PATH，带卸载程序和「应用和功能」卸载项 |
| `ego-cli-0.1.0-win-x64.zip` | **CLI 免安装包**（33.5 MB）：`ego.exe` + `install-cli.cmd` / `uninstall-cli.cmd` + 说明 |
| `ego-desktop-setup-0.1.0.exe` | **桌面客户端安装向导**（NSIS，146 MB）：可选择安装目录，创建开始菜单/桌面快捷方式，带卸载程序 |
| `win-unpacked/` | 桌面客户端免安装目录：直接运行 `win-unpacked/ego.exe` |

桌面包内置 ego 内核（`resources/ego-core/`）和独立 CLI（`resources/cli/ego.exe`），
**设置 → 命令行工具（CLI）** 可一键安装/卸载 `ego` 命令（复制到 `%LOCALAPPDATA%\Programs\ego\bin` 并用注册表维护用户 PATH，与独立 CLI 安装向导装到同一位置）。

桌面端通过 `ELECTRON_RUN_AS_NODE=1` 拉起内置内核，不依赖本机 Node。

### 重新构建全部安装包

```bash
cd D:\ego
npm install                 # 根目录：esbuild + postject（打包 CLI exe 用）
npm run release             # 顺序：CLI exe → 桌面 NSIS（会清空 release/）→ CLI zip + NSIS
```

单独构建：

```bash
npm run build:exe                        # dist/ego.exe
cd desktop && npm install && npm run dist   # release/ego-desktop-setup-*.exe + win-unpacked/
cd .. && node scripts/build-cli-release.mjs # release/ego-cli-setup-*.exe + ego-cli-*.zip
```

> 注意：`desktop` 的 electron-builder 输出目录是 `../release`，会清空该目录，因此要在它之后执行 `build-cli-release.mjs`（`npm run release` 已按此顺序）。

安装后验证：

```bash
ego --version
ego doctor --ping
ego "给这个项目写一个 README"
```

## 已知限制（诚实声明）

- **bash 没有 OS 级沙箱**：文件工具限制在工作区内，但 bash 继承当前用户权限。跑不可信代码请放进容器/虚拟机。
- Windows 下 bash 默认用 Git Bash（没有则回退 cmd.exe）；超时用 `taskkill /T /F` 杀进程树，
  不像 POSIX 那样区分后台任务（POSIX 分支写了 SIGINT→前台 SIGKILL，但本机 Windows 未实测）。
- 安装包未做代码签名（无证书），SmartScreen 可能提示；仅提供 Windows x64 产物。
- 并行只对纯只读调用（`read_file` / `search_files`）启用；写文件和 bash 按模型给出的顺序串行执行。
- token 估算是字符近似值，不是真实 tokenizer；压缩阈值留有余量。
- 没有内置流式输出、图片读取、子 agent、MCP；保持内核小是有意为之。
