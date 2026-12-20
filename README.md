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
| 单元测试（`bun test`）  | 1013 通过（`test/` 覆盖 src、compat、scripts 与 phone-bridge） |

端到端检查由扩展测试套件完成（`vscode-extension/test/`）：
`bun run --cwd vscode-extension test` 跑 15 个自包含测试文件；
`bun run --cwd vscode-extension test:integration` 自动起停本地 mock
（[mock-write.ts](vscode-extension/test/mock-write.ts) / `mock-image.ts`）
并跑 `session` / `bundle` / `ideCli` / `imageInput`，因此不会调用外部 API。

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

命令行入口 `FoolCode`（`scripts/FoolCode*` 启动器、PATH shim 与模式配置）已删除：
CLI 不再作为独立命令行工具提供，只由 VS Code 扩展以无头模式驱动。需要直接跑 CLI 时：

```bash
bun run start -- "你好"     # 等价于 --print "你好"
```

### 管理本地服务进程

`taskkill /F /IM bun.exe` 会把机器上所有 bun 进程一起杀掉——包括正在跑对话的
FoolCode CLI 自己，于是会话以 `FoolCode process exited (code 1)` 结束。用
[scripts/safe-restart.ts](scripts/safe-restart.ts) 代替它：脚本**按进程名**
（Windows 的 `bun.exe` 和 Linux 的 `bun` 都用 `--name bun`）选中目标，可再用
`--target` 按命令行片段收窄；并且**永远不碰自己、祖先和子进程**，也不会碰任何
FoolCode CLI 进程（除非显式加 `--allow-cli`）。Windows 和 Linux 走同一套逻辑。

```bash
bun run safe-restart list                                       # 列出 bun 进程（protected/cli 不会被终止）
bun run safe-restart list --target phone-bridge                 # 按命令行片段过滤
bun run safe-restart kill --name bun --target phone-bridge --yes          # 按名字 + 命令行停
bun run safe-restart restart --name bun --target phone-bridge -- bun run phone-bridge/server.ts   # 停了再起
```

`restart` 会连带停掉目标拉起的子进程（树杀），再拉起新进程，日志写到 `.fool/logs/`。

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

### 回复与思考语言

在 `~/.fool/settings.json` 里设置顶层 `language` 字段即可指定回复和内部思考/推理使用的
语言（例如 `"language": "中文"`）。未设置时不强制语言，模型默认使用英文。

系统提示词中的 `# Language` 段落要求回复、解释、交流以及内部 thinking/reasoning 都使用
该语言，技术术语和代码标识保持原样（见 `src/constants/prompts.ts`）。

VS Code 扩展另有 `foolcode.language` 设置项，设置后会以追加系统提示词的方式传给新会话；
两者同时存在时以更强的追加提示为准。

---

## 仓库结构

```text
src/                 FoolCode 应用源码（约 2,000 个文件，51.2 万+ 行）
compat/              运行时兼容层：构建期宏与环境映射、原生模块替身
scripts/             启动 shim、codemod、桩生成器、离线 API mock
test/                src 的单元测试（bun test，目录结构与 src/ 对应）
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

### 测试

```bash
bun test            # 只跑 test/ 下的单元测试（bunfig.toml 里设了 test.root）
bun run test        # 同上
bun test --coverage # 覆盖率报告（纯逻辑模块多在 50%+，IO/网络密集模块较低）
bun run typecheck   # bunx tsc --noEmit（快照缺口导致的既有错误见下文）
```

类型检查的基线不是 0：快照缺失的模块和 ant-only 代码留下的空引用会让 `tsc` 报出
约 365 条错误。缺失的**类型模块**（`src/types/tools.ts`、`src/hooks/useCanUseTool.ts`、
`src/constants/querySource.ts` 等 16 个）已按 `src/types/message.ts` 的方式补成
permissive 占位；剩下的缺口是运行时模块（`vscode-languageserver-*` 等）和 ant-only 代码。
评估改动是否引入回归时，只关心 `test/` 下是否出现新错误、以及总错误数有没有上涨。

`test/` 目录与 `src/` 一一对应（`src/utils/format.ts` → `test/utils/format.test.ts`），
用 `bun:test` 编写，不依赖外部 API、也不需要启动 CLI。覆盖的是**纯逻辑**模块：

| 范围                     | 覆盖内容                                                     |
| ------------------------ | ------------------------------------------------------------ |
| 模型路由                 | 供应商配置的合并、归一化、env 派生、模型名归一化                 |
| Bash 解析与安全          | 纯 TS 解析器（常见语法结构与 AST 不变量）、命令拆解、`checkSemantics` 的拒绝规则、解析歧义守卫（替换/重定向/换行/控制字符）、sed 校验、heredoc 替换、安全 wrapper/env 剥离、命令前缀提取、路径约束与重定向校验、`bashToolHasPermission` 主决策流程 |
| PowerShell               | AST 类型映射、命令名分类、模块前缀剥离、重定向转换与提升、命令/表达式/语句转换、命令名收集 |
| 权限规则                 | 规则字符串解析、通配符匹配、只读命令的 flag 校验、权限规则引擎、危险规则检测、规则加载 |
| 文本与展示               | 截断/换行（按终端列宽）、格式化、字符串工具、ANSI 转义序列、引号归一化、编辑补丁转换 |
| API 与上下文             | 错误分类与重试判定、effort 等级、自动压缩阈值、API 轮次分组、媒体剥离、压缩边界标注、微压缩 token 估算 |
| 配置与调度               | 设置来源解析、设置文件解析与多来源合并、cron 解析与下次运行时间、插件依赖解析 |
| 交互                     | keybinding 解析/校验/按键匹配、工具摘要、环境变量、hook 事件总线 |
| 消息与上下文             | 消息 ID/UUID 派生、标签提取、空消息判定、合成消息识别、工具结果判定、拒绝文案、@mention 解析、记忆新鲜度、工具搜索模式与已发现工具提取、消息关系索引、消息归一化（分块重派生 UUID）与附件重排 |
| 其它                     | frontmatter 解析、notebook 工具结果、git remote 解析、代码索引检测、早期输入捕获、PowerShell 只读校验、任务状态、限流文案、MCP 输出估算 |
| phone-bridge             | `.env` 解析、bun 可执行路径/命令解析、CLI 启动参数与环境变量构建 |
| compat                   | `FOOL_ANTHROPIC_*` → `ANTHROPIC_*` 映射、`CLAUDE_CODE_SSE_PORT` 桥接、`MACRO` 注入 |
| scripts                  | `safe-restart` 的参数解析、受保护进程（自身/祖先/后代）、CLI 进程识别与筛选 |

加新测试时：测试文件放 `test/` 下与被测模块同名的位置，import 用 `src/...` 别名
（tsconfig 的 `paths`），例如 `import { formatDuration } from 'src/utils/format.js'`。

> `src/` 是上游快照，随包不带测试套件；本仓库只给**自己写过的或安全关键**的模块补测试，
> 不为整棵 `src/` 镜像上游测试。

---

## 构建与运行机制

`compat/` 层承担了源码在本地运行时所需的一切补齐工作：

1. **构建期宏与环境映射。** [compat/preload.ts](compat/preload.ts) 定义了
   `MACRO` 对象（`VERSION`、`PACKAGE_URL` 等），这些平时由
   `bun build --define` 注入。它同时负责 `FOOL_*` → `ANTHROPIC_*` /
   `FOOL_CODE_*` 的环境变量映射，并在打包产物里作为第一段代码执行。
2. **原生与私有模块替身。** [compat/stubs/](compat/stubs) 下三个桩：
   `image-processor-napi` 回退到 `sharp`，`modifiers-napi` 报告按键修饰不可用，
   `color-diff-napi` 直接用快照自带的 `src/native-ts/color-diff` TypeScript 移植版。
3. **缺失模块。** 快照缺失的 120 个运行时模块和 33 个文本资源以带明确标记的
   占位符形式随源码提供（文件头注释标明来源）。
   消息类型模块 `src/types/message.ts` 同样缺失，但被 100 多个文件 import，
   现以**占位实现**补上：判别字段（`type`/`subtype`）保持精确，其余字段放开。
   上游的真实形状无法从快照还原（构造它们的代码没有随快照留存），手写重建
   只会产出针对虚构形状的误导性报错，因此选择显式标注的宽松占位。

四处小规模源码补丁：Commander 的选项 `-d2e` 在当前 Commander 中不是合法的短选项；
`bootstrap/state.ts` 缺少其他模块会 import 的 `isReplBridgeActive()` 导出；
`services/api/fool.ts` 与 `tools/AgentTool/runAgent.ts` 里两个生成器的
`AsyncGenerator<T, void>` 改成 `AsyncGenerator<T>` —— `void` 返回类型会让
`next.value` 收窄不出元素类型（TS 对 `done?: false` 不做联合收窄），运行时无影响。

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
