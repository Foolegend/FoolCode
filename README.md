# FoolCode

> VS Code 里的 AI 编程助手 —— 扩展驱动一个可本地运行的无头 CLI。

FoolCode 基于 **Bun + TypeScript** 构建，提供流式对话、工具调用（文件读写、命令执行、
代码检索）、斜杠命令、MCP 集成、LSP 诊断接入与多 Agent 协作。CLI 只以无头模式
（`--print` + stream-json SDK 协议）运行，由 `vscode-extension/` 里的 VS Code 扩展
作为唯一使用方；交互式 TUI 与终端子命令已从代码库中移除。

本仓库包含全部应用源码 `src/`、运行时兼容层 `compat/`、构建与开发脚本 `scripts/`，
以及 VS Code 扩展 `vscode-extension/`。所有依赖已在 `package.json` 中声明，
`bun install` 后即可直接启动。

---

## 功能

**编码能力**

- 文件读取、写入、精确编辑与 Notebook 编辑
- Bash / PowerShell / REPL 命令执行
- Grep、Glob 全文检索与工具检索
- LSP 语言服务诊断接入

**协作与编排**

- 子代理（Agent）、任务（Task）与后台任务管理
- 计划模式与工作树（worktree）隔离开发
- 团队协作通道与审阅产物（review artifact）
- 上下文管理：上下文查看、压缩（compact）、记忆（memory）

**集成能力**

- MCP 客户端：工具、资源列举与鉴权
- Web 检索、网页抓取与浏览器工具
- 计划任务调度（cron）、远程触发与通知

**工程化**

- 会话管理：`resume` / `clear` / `fork` / `rewind` / `export`
- 配置体系：`config`、`model`、`theme`、`keybindings`、`permissions`、`output-style`
- 扩展机制：`skills`、`plugins`、`hooks`、`workflows`
- 质量保障：`security-review`、`autofix-pr`、`commit-push-pr`、`doctor`

---

## 状态

| 检查项                | 结果                                         |
| --------------------- | -------------------------------------------- |
| `--version`           | `1.0 (Fool Code)`                            |
| `--help`              | 完整的选项列表                                |
| `-p` 流式查询          | 可用（对接本地 Messages API mock）            |
| 工具循环（tool loop）   | Bash `tool_use` 可执行并返回结果              |
| 交互式 REPL            | 已移除（CLI 只保留无头模式）                  |

端到端检查使用 [scripts/mock-anthropic.ts](scripts/mock-anthropic.ts)，
因此不会调用外部 API。

---

## 快速开始

```bash
bun install

bun run start -- --version      # 快速路径
bun run start -- --help
bun run start -- "你好"          # 无头模式（脚本已带 --print）
```

CLI 只保留无头（`--print` / SDK stream-json）模式：交互式 TUI、终端子命令
（`mcp` / `auth` / `plugin` / `doctor` / `update` 等）以及远程控制、守护进程等
入口已删除，VS Code 扩展是唯一的使用方。

### `FoolCode` 命令

装好 PATH 后直接输入 `FoolCode` 就能启动：

```powershell
FoolCode "帮我看看这个 bug"   # 默认 print 模式（需要提示词）
FoolCode --mode plan "…"     # 本次以只读规划模式启动
FoolCode --modes             # 列出所有启动模式
FoolCode --show-config       # 查看模型配置（settings.json / .env，token 脱敏）
FoolCode -p "你好"           # 转发参数给 CLI
```

启动模式决定附加到 CLI 的参数：

| 模式 | 说明 | 附加参数 |
| --- | --- | --- |
| `print`（默认） | 无头单次查询 | `--print` |
| `plan` | 只读规划，不修改文件 | `--print --permission-mode plan` |
| `acceptEdits` | 自动接受文件编辑 | `--print --permission-mode acceptEdits` |
| `bypass` | 跳过所有权限检查（危险，仅限可信/隔离环境） | `--print --permission-mode bypassPermissions` |
| `bare` | 最小化启动，跳过 hooks/LSP/插件同步 | `--print --bare` |

设置默认模式，优先级从高到低：

1. 命令行 `--mode <模式>`
2. 环境变量 `FOOLCODE_MODE`
3. `<仓库>/scripts/foolcode.config.json`
4. `~/.fool/foolcode.config.json`

配置文件格式为 `{ "mode": "plan" }`，模板见
[scripts/foolcode.config.example.json](scripts/foolcode.config.example.json)：

```powershell
Copy-Item .\scripts\foolcode.config.example.json ~\.fool\foolcode.config.json
# 然后编辑 ~/.fool/foolcode.config.json，把 mode 改成 plan / bare / acceptEdits / print
```

安装到用户 PATH（幂等，只需一次，之后新开的终端可用 `FoolCode`）。

前提：已安装 Bun，并在仓库根目录执行过一次 `bun install`。

**Windows（cmd / PowerShell）**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-foolcode-shim.ps1
FoolCode --version
```

**Linux / macOS / WSL / Git Bash**

```bash
bash ./scripts/install-foolcode-shim.sh
source ~/.bashrc        # zsh 用户改为 ~/.zshrc
FoolCode --version
```

不想修改 shell profile 时，也可以只在当前终端使用：

```bash
export PATH="/path/to/FoolCode/scripts:$PATH"
```

注意：不要直接把 `scripts/FoolCode` 符号链接到别处——它按自身所在目录查找
`FoolCode.ts`；请把 `scripts` 目录加入 PATH。

安装 Bun（Linux / macOS / WSL）：

```bash
curl -fsSL https://bun.sh/install | bash
```

撤销：从用户 PATH 中删掉 `scripts` 目录（Unix 也可运行
`bash ./scripts/install-foolcode-shim.sh --uninstall`）。

实现：[scripts/FoolCode.cmd](scripts/FoolCode.cmd)（cmd / PowerShell）和
[scripts/FoolCode](scripts/FoolCode)（Git Bash）只是定位 Bun 的瘦 shim，模式解析与
启动逻辑在 [scripts/FoolCode.ts](scripts/FoolCode.ts)。

CLI 内部提示里出现的 `fool ...` 是历史命令名；在本仓库中请用 `FoolCode`
执行同样的参数（例如 `FoolCode update`、`FoolCode --resume <id>`）。旧的
`fool` 别名已移除。

低层等价命令仍然是：

```bash
bun run --preload ./compat/preload.ts ./src/entrypoints/cli.tsx
```

### VS Code 扩展

扩展的打包、安装与配置详见 [vscode-extension/README.md](vscode-extension/README.md)。
一键打包（必要时先 `bun install`，再打包 CLI 并生成 VSIX）：

```bash
bun vscode-extension/scripts/package.ts            # 生成 vscode-extension/foolcode-vscode-<version>.vsix
bun vscode-extension/scripts/package.ts --install  # 打包并安装到本机 VS Code
```

安装已有的 VSIX：VS Code → Extensions → `…` → **Install from VSIX…**，或

```bash
code --install-extension vscode-extension/foolcode-vscode-0.5.0.vsix
```

### 模型配置

推荐把厂商写在 `~/.fool/settings.json` 的 `providers` 列表里。VS Code 扩展和终端
`FoolCode` 读取的是**同一份配置、同一套解析逻辑**
（[src/utils/model/configuredProviders.ts](src/utils/model/configuredProviders.ts)）：
在扩展聊天顶部切换供应商/模型时，它会更新 `provider` / `model` 两个键，终端里的
`FoolCode` 下一次启动就是同一套路由。

**1. `~/.fool/settings.json` —— 跨项目共享（推荐）**

```json
{
  "provider": "deepseek",
  "model": "deepseek-v4-pro[1m]",
  "providers": [
    {
      "id": "deepseek",
      "label": "DeepSeek",
      "baseUrl": "https://api.deepseek.com/anthropic",
      "authToken": "your-token",
      "models": [
        { "id": "deepseek-v4-pro[1m]", "label": "V4 Pro" },
        { "id": "deepseek-flash", "label": "Flash" }
      ],
      "defaultModel": "deepseek-v4-pro[1m]",
      "smallFastModel": "deepseek-flash"
    }
  ]
}
```

- `provider`：当前选中的供应商 id，省略时用列表里的第一个。
- `model`：可选，主循环模型；省略时用该供应商的 `defaultModel`。
- 供应商字段会被展开成 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`（或
  `ANTHROPIC_API_KEY`）、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`、
  `ANTHROPIC_SMALL_FAST_MODEL`，并在 `settings.env` 之后应用（优先级最高）。
- `baseUrl` 必须指向 **Anthropic 兼容端点**；`apiKey` 走 `x-api-key`，`authToken` 走
  `Authorization: Bearer`，二选一。
- `FOOL_CODE_AUTO_COMPACT_WINDOW` 等非路由变量仍可放在 `env` 里。

**兼容：只有 `env` 的老配置**

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://api.minimax.cn/anthropic",
    "ANTHROPIC_AUTH_TOKEN": "your-token",
    "ANTHROPIC_MODEL": "MiniMax-M3.1-Flash",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "MiniMax-M3.1-Flash",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "MiniMax-M3.1-Flash",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "MiniMax-M3.1-Flash",
    "FOOL_CODE_AUTO_COMPACT_WINDOW": "1000000"
  }
}
```

`env` 块使用 `ANTHROPIC_*` 命名，在进程环境之后应用，优先级高于 `.env`。
当 `providers` 为空时，CLI 仍然只读 `env`（原有行为）；扩展会把它显示为一个
「默认配置」供应商。**一旦 `providers` 非空，就以选中的供应商为准**，`env` 里的
`ANTHROPIC_*` 会被供应商覆盖。

`FOOL_CODE_AUTO_COMPACT_WINDOW` 是自动压缩阈值的**上限**，单位为 token：
CLI 取 `min(模型上下文窗口, FOOL_CODE_AUTO_COMPACT_WINDOW)`。
它不会把更小的窗口撑大——对于 CLI 不认识的模型（缺少第一方能力数据），
无论该值设为多少，窗口都保持 200k 默认值。
若要给第三方模型更大的窗口，请在模型名后加 `[1m]` 后缀
（例如 `"ANTHROPIC_MODEL": "MiniMax-M3.1-Flash[1m]"`）——CLI 会在发送请求前剥离该后缀。

**2. 项目内 `.env` —— 自包含的检出目录**

```bash
cp .env.example .env
```

这些键使用 `FOOL_` 命名空间（例如 `FOOL_ANTHROPIC_BASE_URL`），
以免与 shell 导出的变量或其他安装产生冲突。
[compat/preload.ts](compat/preload.ts) 会在 CLI 启动前把它们转换为
`ANTHROPIC_*` / `FOOL_CODE_*` 命名。

模板中同时设置了 `FOOL_CODE_PROVIDER_MANAGED_BY_HOST=1`。这会让
CLI 忽略 `~/.fool/settings.json` 中的 provider 路由 `env` 块，
从而使该检出目录不依赖全局配置。
如果你希望以 `settings.json` 为准，请删除该行（以及 `FOOL_ANTHROPIC_*` 相关的键）。

`.env` 已被 gitignore，仓库中只提交 `.env.example`，因此凭据绝不会存放在本仓库中。

**不要把模型配置放进 `~/.fool/.fool.json`。** 该文件是 CLI 自动管理的全局状态
（启动次数、项目历史、提示、用户 ID、迁移标记、上次会话指标）。
它确实有一个 `env` 字段，但会被 CLI 重写，并不是受支持的手动配置位置。

优先级，从低到高：

1. 父进程环境
2. 项目 `.env`（由 `compat/preload.ts` 映射的 `FOOL_*`）
3. 全局配置 `env`（`~/.fool/.fool.json`，自动管理）
4. 用户设置 `env`（`~/.fool/settings.json`）
5. 策略（policy）设置
6. 选中的供应商（`providers[provider]`，最后应用，覆盖上面的路由键）

（当设置了 `FOOL_CODE_PROVIDER_MANAGED_BY_HOST` 时，会移除第 3/4 步中的 provider 键；
该标志主要给宿主/检出目录使用，供应商列表不依赖它。）

注意事项：

- Bun 不会覆盖你 shell 中已导出的 `FOOL_*` 变量；导出某个变量即可在单次运行中覆盖单个取值。
- 离线自测时，请传入 `--setting-sources=` 并用本地 mock 覆盖端点，
  以保证检查与真实 API 完全隔离。

---

## 仓库结构

```text
src/                 FoolCode 应用源码（约 2,000 个文件，51.2 万+ 行）
compat/              运行时兼容层：特性开关、构建期宏、原生模块替身
scripts/             启动 shim、codemod、桩生成器、离线 API mock
vscode-extension/    VS Code 扩展及其打包/安装文档
package.json         依赖与启动脚本
tsconfig.json        路径别名与 JSX 配置
```

### `src/` 一览

```text
src/
├── main.tsx           CLI 参数解析与无头（--print）启动流程
├── commands.ts        斜杠命令注册表
├── tools.ts           Agent 工具注册表
├── QueryEngine.ts     LLM 查询引擎（流式、工具、重试）
├── commands/          斜杠命令实现（仅保留无头模式可用的）
├── tools/             Agent 工具实现
├── components/        残留的 Ink UI 组件（工具/命令渲染器引用）
├── services/          API、MCP、OAuth、LSP、分析、压缩
├── bridge/            IDE 与远程控制桥接（部分残留）
├── coordinator/       多 Agent 协作
├── plugins/           插件系统
├── skills/            技能系统
├── entrypoints/       初始化与 CLI 入口
├── ink/               Ink 渲染器封装
└── utils/             公共工具
```

---

## 构建与运行机制

`compat/` 层承担了源码在本地运行时所需的一切补齐工作：

1. **运行时特性开关。** Bun 只在 `bun build` 内提供 `bun:bundle`，
   因此 196 处 import 被改写为 [compat/feature.ts](compat/feature.ts)。
   通过 `CC_FEATURES=KAIROS,VOICE_MODE` 或 `CC_FEATURE_KAIROS=1` 开启开关。
2. **构建期宏。** [compat/preload.ts](compat/preload.ts) 定义了 `MACRO` 对象
   （`VERSION`、`PACKAGE_URL` 等），这些平时由 `bun build --define` 注入。
   它同时负责 `FOOL_*` → `ANTHROPIC_*` / `FOOL_CODE_*` 的环境变量映射。
3. **缺失模块。** 120 个运行时模块和 33 个文本资源由
   [scripts/generate-missing-stubs.py](scripts/generate-missing-stubs.py)
   生成为带有明确标记的占位符。
4. **原生与私有模块替身。** [compat/stubs/](compat/stubs) 下的 11 个桩覆盖
   音频采集、图像处理、按键修饰、Computer Use 等能力；
   图像处理回退到 `sharp`，差异着色使用快照自带的 TypeScript 移植版。

两处小规模源码补丁：Commander 的选项 `-d2e` 在当前 Commander 中不是合法的短选项，
以及 `bootstrap/state.ts` 缺少其他模块会 import 的 `isReplBridgeActive()` 导出。

---

## 技术栈

| 分类             | 技术                         |
| ---------------- | ---------------------------- |
| 运行时           | Bun                          |
| 语言             | TypeScript                   |
| 终端 UI          | React + Ink                  |
| CLI 解析         | Commander.js (extra-typings) |
| Schema 校验      | Zod v4                       |
| 协议             | MCP SDK、LSP                 |
| API              | `@anthropic-ai/sdk`（Messages API） |
| 遥测             | OpenTelemetry + gRPC         |
| 特性开关         | GrowthBook                   |

值得关注的设计点：并行启动预取（MDM、钥匙串、设置）、
重型子系统的懒加载、带单工具权限模型的 agent/工具注册表，
以及通过 `coordinator/` 协调的多 Agent 集群。

---

## 已知限制

- 交互式 TUI 已从代码库移除；直接运行 CLI 而不带 `--print` 会报错退出。
- 仍打包进 bundle 的少量 Ink/组件代码来自工具与命令的 `UI.tsx` 渲染器，
  在无头模式下不会被调用。
- 快照中缺失的模块是通用的 Proxy 占位符。关闭的特性开关通常会让执行流程避开这些分支；
  但开启某个依赖这些模块的开关，则需要真正的实现。
- 随包提供的技能文档只是占位文本。
- 私有/原生集成（语音、Computer Use、浏览器工具、deep link、macOS 修饰键）不可用。
- 依赖列表被裁剪为仅保留运行时引用的包。仅含类型的包（`type-fest`、`vscode-languageserver-*`）
  已被移除，因此 `tsc` 和编辑器会报告类型模块无法解析，尽管运行时不受影响。
