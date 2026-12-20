# VS Code 版 FoolCode

一个给 FoolCode 提供原生聊天面板的 VS Code 扩展：流式回复、每次工具调用的内联时间线，
以及直接出现在编辑器里的权限提示。

扩展自带 FoolCode CLI。它以 SDK（stream-json）模式启动内置的 CLI 并渲染整个对话 ——
扩展绝不会从本地 checkout 运行 FoolCode 源码。

## 功能

- **聊天面板**位于右侧的**副边栏（secondary sidebar）**，也可以作为编辑器标签页打开
  （`FoolCode: Open Chat in Editor Tab`）。两种界面共用同一个会话与记录。没有单独的左侧
  活动栏面板。
- 顶部栏复刻了 agent 选择器的布局：**Chat** 标题、`FoolCode` 模式下拉框
  （`FoolCode`、`· Accept edits`、`· Plan`、`· Bypass`）、在编辑器标签页中打开的按钮，
  以及新建会话按钮。
- **流式文本**：模型输出以 GFM Markdown 渲染（借助内置的 `marked`，支持表格、任务列表、
  标题、列表、代码块、链接）。模型返回的原始 HTML 在插入前会被净化。
- **执行时间线**：每个 `tool_use` 都会变成一张卡片，显示工具名、输入的单行摘要、
  运行中/完成/出错状态指示，以及可展开的输入与结果详情。涉及文件的工具带 **Open**
  按钮，可在编辑器中跳转到该文件。
- **改动文件汇总**：输入框上方有一条可折叠的 `N 个文件 · +A -R` 栏，统计本轮对话中
  `Edit` / `Write` / `MultiEdit` / `NotebookEdit` 触碰过的文件，并用 `git status` 补齐
  通过 `Bash`（`sed`、`python`、重定向）或你手动保存而改动的文件，因此它与 VS Code 的
  源代码管理视图保持一致。展开可看文件列表，点击某个文件会打开该文件**本次会话改动**
  的 diff：基线是智能体在本会话中首次编辑之前文件的内容；列表里由 git 补齐的文件
  没有这类检查点，以 `HEAD` 为基线。
  每一行都有 **Accept** / **Reject** 按钮，顶部还有 **Accept all** / **Reject all**。
  Accept 会保留改动并把它设为文件的新基线，于是该文件不再显示差异，之后对它的编辑
  也以已接受的内容为基准计算。打开中的 diff 会重新读取该基线，所以接受后 diff 会立刻
  清空，而不是把旧快照留在屏幕上。Reject 会从 CLI 的文件历史检查点恢复文件（会话期间
  新建的文件会被删除）；这要求会话是在更新后的扩展中启动的，这样检查点才会启用。
  检查点只覆盖 `Edit` / `Write` / `NotebookEdit` 改过的文件：用 `Bash` 改过或删掉的
  文件没有检查点，这时会回退到 git —— 取 git 最后记录的版本恢复（修改的文件内容、或
  已删除文件的字节），即使那次删除已经被提交（甚至 push）也能还原。恢复按原始字节
  进行，字体、图片这类二进制文件不会改坏。
  编辑工具改过的文件，行数根据编辑输入估算（被拒绝或失败的编辑不计入）；git 补齐的
  文件则用 `git diff --numstat` 统计。打开改动文件（包括 diff 编辑器）
  时还会出现按 hunk 的 **✓ Accept change** / **✕ Reject change** CodeLens 操作。
  扩展会在用户设置中开启 `diffEditor.codeLens`（VS Code 默认在 diff 编辑器里隐藏
  CodeLens），以保证这些操作可见。
- **内联权限提示**：需要审批的工具会弹出提示，可选择 *Allow*、*Always allow*
  （当 CLI 提供持久化规则时）或 *Deny*。
- **交互式提问**：当智能体调用 `AskUserQuestion` 时，卡片会渲染出选项（单选或多选，
  外加一个自由文本的 *Other* 输入框），而不是原始 JSON 的 Allow/Deny 提示。提交的答案
  会以 `answers` 合并进工具输入，CLI 正是在那里读取它们。
- **权限模式切换器**位于顶部栏（`Ask`、`Accept edits`、`Plan`、`Bypass`）。切换会立即
  作用于正在运行的会话。
- **模型与供应商切换器**也位于顶部栏：下拉框按供应商分组列出可用的模型。在同一个供应商
  内换模型会直接发给运行中的 CLI（`set_model`），上下文保持不变；换到另一家供应商则会
  用新的端点和凭据重启 CLI，并通过 `--resume` 续用当前会话。也可以用命令面板的
  **FoolCode: Select Model** 打开分组列表，或输入任意自定义模型 ID。供应商配置见下文。
- **Stop** 按钮。它会发送 SDK 的 `interrupt`；如果 CLI 在 3.5 秒内没有确认，扩展会强制
  结束进程、给出提示，并重新启用 Send（下一条消息会开启新会话）。
- **CLI 在后台启动时 Send 依然可用**（例如斜杠菜单在预热会话时）。只有正在进行的这一轮
  会禁用 Send；命令列表到达后状态会回到 Idle。
- **新建会话**按钮；视图重建时会重放已有对话记录。
- **会话历史**：顶部栏的 ⟲ 按钮（或 `FoolCode: Resume Session` 命令）会列出当前工作
  目录下 CLI 保存的会话，并重放选中的记录。垃圾桶按钮（或
  `FoolCode: Delete Saved Sessions`）在确认后删除一条或多条记录及其文件历史快照。
  恢复会话会在聊天里重放记录，并用 `--resume` 重新启动 CLI，让上下文从中断处继续。
- **多轮对话**：一个会话对应一个长驻的 CLI 进程，因此上下文会在多轮消息之间保留。
- **粘贴图片**：在输入框粘贴 PNG/JPEG/GIF/WebP。每条消息最多 5 张图，单张不超过 5 MB；
  发送前和记录中都会显示缩略图。图片以 `image` 内容块发送，所以配置的
  模型/供应商必须支持视觉能力。
- **添加附件**：输入框右侧的回形针按钮会打开文件选择器；侧边栏的 **附件拖放** 视图
  接收从 VS Code 资源管理器拖来的文件或文件夹并同步到输入框（VS Code 会拦截从资源
  管理器拖进 webview 的事件，因此用原生拖放区接收）。系统文件管理器里的文件也可以直接
  拖进输入框（拖入区域会显示虚线高亮）。图片按上一条规则加入图片附件；其它
  文件和文件夹以文件卡片显示（每条消息最多 10 个），发送时由 CLI 展开成 `@file`
  引用交给模型读取（文本、PDF、目录都走同一条路径，受 CLI 的文件大小限制）。
  从系统文件管理器拖入、拿不到路径的文件会先复制到临时目录再引用；从 VS Code
  资源管理器拖入时保留原路径。点击已发送的消息可以把图片和文件附件一起载回输入框。
- **语音输入**（Windows / Linux）：输入框右侧的麦克风按钮，点击开始录音、再点一次结束，
  识别结果会插入到光标处。默认使用离线的 sherpa-onnx + SenseVoice（首次使用自动下载
  运行时和模型），也可以在 `~/.fool/voice.json` 里切换引擎或配置 Whisper 兼容接口，见下文。
- **斜杠菜单**：在输入框输入 `/` 即可搜索 CLI 暴露的命令与技能（内置命令，加上
  `<workspace>/.fool/commands`、`<workspace>/.fool/skills` 和 `~/.fool/...`）。条目会显示
  描述/参数提示；按 Enter/Tab 插入 `/<name> `。列表来自 SDK 的 `initialize` 控制请求，
  因此在第一次模型调用前就已经可用。
- **自包含的 CLI**：VSIX 内置 `bundled/foolcode.js` —— 整个 FoolCode CLI（含
  `compat/preload.ts`）编译成一个文件。不需要源码 checkout，也不需要 `node_modules`；
  Bun 是唯一的运行时依赖。扩展始终运行这个内置 CLI。
- **内置 ripgrep**：VSIX 还带着 `bundled/vendor/ripgrep/<arch>-<platform>/rg[.exe]`
  （目前只 vendor `x64-win32` 与 `x64-linux`）。CLI 的 Grep / Glob 工具直接 spawn 这个
  二进制，缺少它所有搜索都会报 `ENOENT … uv_spawn … rg.exe`；在其它平台上需要系统里有
  `rg`，并设置 `USE_BUILTIN_RIPGREP=0`。
- **IDE 集成**，通过内置的 MCP 服务器（`ide`）实现：
  - `mcp__ide__getDiagnostics` 把 VS Code 的语言诊断暴露给智能体；扩展还会追加一小段
    系统提示，告诉模型在编辑之后检查诊断。
  - `Edit` / `Write` 工具调用会打开只读的 diff 标签页预览（`FoolCode: <file> (proposed)`），
    每张编辑卡片上还带 **Diff** 按钮。
  - 当前编辑器中选中的文本会作为 `<vscode_selection>` 上下文块附加到发出的消息上。
  - IDE 服务器注册在 `~/.fool/ide/<port>.lock`，因此在 VS Code 终端里运行的普通交互式
    FoolCode CLI 也能连上它。
  - 交互式 `openDiff` 标签页（REPL 使用）在编辑器标题栏上有 **Accept** / **Reject** 按钮。

## 安装

先构建 `.vsix`（见下文），然后二选一：

- VS Code → Extensions → `…` → **Install from VSIX…**，或
- `code --install-extension vscode-extension/foolcode-vscode-0.5.0.vsix`

## 会话历史

CLI 会把每次对话持久化到 `~/.fool/projects/<sanitized-cwd>/<session-id>.jsonl`
（或 `$FOOL_CONFIG_DIR/projects/...`）。扩展读取的是同一批文件，所以在交互式 REPL 或
另一个 VS Code 窗口里开启的会话在这里同样可见。

- 点击聊天顶部的 **⟲**，或在命令面板执行 **FoolCode: Resume Session**。选择器列出当前
  工作目录下最近 30 个会话（最新在前），并显示它们的首条提示/标题与存在时长。
- 选中某个会话会把它的记录重放进聊天，然后用 `--resume <记录路径>` 启动 CLI。恢复后的
  进程会保留该对话的上下文，并把新的轮次追加到同一个文件。
- **新建会话**（＋）会重新开始，旧记录仍留在磁盘上。
- **删除会话**：点击顶部的垃圾桶图标（或执行 **FoolCode: Delete Saved Sessions**），
  在多选列表里选一个或多个会话并确认。这会同时删除 `.jsonl` 记录和
  `~/.fool/file-history/<session-id>/` 快照。如果删除的正是当前正在运行的会话，会先把
  聊天重置。
- 超过 16 MB 的记录只会重放最近的一段，以保证视图响应速度。

## 配置

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `foolcode.workingDirectory` | 第一个工作区文件夹 | 智能体工作的目录。 |
| `foolcode.bunPath` | `bun` | Bun 可执行文件。在 Windows 上扩展会自动解析 npm 的 `bun.cmd` shim。 |
| `foolcode.permissionMode` | `default` | CLI 权限模式。也可以在聊天顶部栏切换。 |
| `foolcode.envFile` | 自动 | 可选，凭据用的 `.env`。未设置时扩展依次查找工作目录、各工作区文件夹、`~/.fool/.env`。`providers` 为空时，这里的路由（`FOOL_ANTHROPIC_*` 或 `ANTHROPIC_*`）会被当作一个隐式供应商。 |
| `foolcode.language` | 空 | 回复与思考使用的语言（例如 `中文`、`English`）。留空时沿用 `~/.fool/settings.json` 的 `language` 设置。新建会话时生效。 |
| `foolcode.extraArgs` | `[]` | 额外的 CLI 参数。 |
| `foolcode.preferredLocation` | `secondarySidebar` | `FoolCode: Open Chat` 打开的位置：右侧边栏或编辑器标签页。 |
| `foolcode.includeSelection` | `true` | 把当前编辑器选区附加到发出的消息上。 |
| `foolcode.showEditDiff` | `true` | 当智能体提出 `Edit` / `Write` 时打开 diff 预览标签页。 |
| `foolcode.registerAsIde` | `true` | 写入 `~/.fool/ide/<port>.lock`，让 FoolCode CLI 能发现这个扩展作为 IDE。需要重载窗口。 |
| `foolcode.heartbeatSeconds` | `30` | 心跳间隔（秒）。执行长任务时，扩展会定期在聊天面板和状态栏显示「已用时 / 正在做什么 / 多久没新进展」。设为 `0` 关闭。 |
| `foolcode.heartbeatToast` | `false` | 长任务进行到 2 / 10 / 30 分钟时弹一次通知。默认关闭。 |

### 长任务心跳

CLI 在工具执行期间不产生任何输出，只在结束时才回一条结果——于是长任务看起来像卡住了。
扩展自己给这一轮计时，按 `foolcode.heartbeatSeconds` 的节奏把进度推给界面：

- **状态栏**（右下角）：`$(sync~spin) Bash · 已用时 12 分 30 秒`，面板不在前台也能看到。
- **聊天面板**：状态点旁和输入框下方的提示行同步显示同样的内容。
- 内容包含：正在跑的工具名、这一轮已用时、以及**距上次新进展多久**（超过 1 分钟才提示，
  用来区分「在慢慢跑」和「卡住了」）。
- 面板中途打开或重载时，会立刻补发一次当前快照，所以你回来就能看到已经跑了多久、
  在干什么，而不是从零开始等。

心跳是纯客户端计时：它不改变 CLI 的行为，也不新增任何 CLI 协议。

### 语音输入

VS Code 不允许扩展的 webview 直接访问麦克风，所以录音在扩展宿主进程里完成，
录成 16 kHz 单声道 16-bit WAV 后再转成文字：

- **Windows**：PowerShell（WinMM MCI）；
- **Linux**：按顺序探测 `arecord`（alsa-utils）、`pw-record`（PipeWire）、
  `parecord`（PulseAudio）、`ffmpeg`（pulse / alsa），取第一个能产出音频的工具，
  原始 PCM 在扩展里包装成 WAV。需要桌面会话；纯 headless / Remote-SSH 读不到本地麦克风。

识别引擎按以下顺序自动选择（可用 `voice.json` 的 `engine` 指定）：

1. **sherpa-onnx + SenseVoice（默认，离线）**：本地已有模型时直接使用；首次使用时
   扩展会自动把 sherpa-onnx 运行时（约 25 MB）和 SenseVoice int8 模型（约 237 MB）
   下载到 `~/.fool/voice/`（或 `$FOOL_CONFIG_DIR/voice/`），之后完全离线运行。
   中文/英文混说、带标点，CPU 上几秒音频不到 1 秒。Windows/Linux x64/arm64 都有预编译
   运行时。
2. **`asr` 在线接口**：`voice.json` 配置了 `asr` 且 sherpa 模型未就绪时，使用任意
   OpenAI 兼容的 `/audio/transcriptions` 接口（例如 OpenAI Whisper、Groq）。
3. **Windows 自带识别**：仅在 Windows 上，`engine: "sapi"`，或没有 sherpa 模型/在线
   配置且关闭了下载时，回退到 `System.Speech`（完全离线、无需配置，但准确率一般）。

`~/.fool/voice.json`（或 `$FOOL_CONFIG_DIR/voice.json`）全部可选，默认值如下：

```json
{
  "language": "zh",
  "engine": "auto",
  "sherpa": {
    "modelDir": "~/.fool/voice/models/sense-voice",
    "runtimeDir": "~/.fool/voice/runtime",
    "numThreads": 2,
    "registry": "https://registry.npmmirror.com",
    "download": true
  },
  "asr": {
    "baseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-...",
    "model": "whisper-1"
  }
}
```

- `language` 用于本地识别（SenseVoice 支持 `zh` / `en` / `ja` / `ko` / `yue` / `auto`）；
- `sherpa.modelDir` 可指向手动放好的模型目录（含 `model.int8.onnx` 和 `tokens.txt`），
  存在时不会下载；
- `sherpa.registry` 是运行时 npm 包的下载源，失败会自动回退 `registry.npmjs.org`；
  模型默认从 `hf-mirror.com` 下载，失败自动回退 `huggingface.co`；
- `sherpa.download: false` 禁止任何自动下载；
- `engine` 可选 `auto` / `sherpa` / `sapi` / `whisper`。

首次下载会弹出带进度的通知，可以取消。支持 Windows 和 Linux 平台录制。

首次激活时，如果在该文件、进程环境、扩展会加载的任何 `.env`、或 `settings.json` 的
`providers` 里都没找到凭据，扩展会往 `providers` 写入一个供应商模板
（`~/.fool/settings.json`，或 `$FOOL_CONFIG_DIR/settings.json`），并弹出配置提示，
请你去替换占位的 `providers[].authToken`。示例默认指向 MiniMax 提供的兼容端点；
换成别的供应商时请调整 `baseUrl` 和模型 ID。已有的配置永远不会被覆盖，文件以
`0600` 权限写入。

在凭据补齐之前，聊天面板会一直显示顶部提示条和欢迎页配置指引，可以直接点
**打开 settings.json** 或 **查看完整配置说明**；发送消息也会被拦住并给出同样的指引。
命令面板里也有 `FoolCode: Open Model Settings (settings.json)` 和
`FoolCode: Model Configuration Guide`。保存 `settings.json` 后提示条会自动消失。

模板里的 `env.FOOL_CODE_AUTO_COMPACT_WINDOW` 为 `1000000`，这是自动压缩阈值的 token
上限。它是上限而非下限：CLI 取 `min(模型上下文窗口, FOOL_CODE_AUTO_COMPACT_WINDOW)`，
因此不会把更小的窗口撑大，只是避免 1M+ 上下文的模型过早压缩。请在对应供应商的
`env` 里按自己的模型调整或删除它。

如果找不到内置的 CLI，聊天区会出现一条提示横幅，告诉你重新安装扩展。

## 模型与供应商

供应商（provider）是一套路由设置：端点、凭据和可选模型。任何提供
**Anthropic 兼容端点**的厂商都可以这样接入，无需改动 CLI。

所有配置都在**同一个文件、同一个列表**里：`~/.fool/settings.json`（或
`$FOOL_CONFIG_DIR/settings.json`）的顶层 `providers` 数组。默认使用第一个供应商，
顶部栏下拉框切换其余供应商。

CLI 的 settings schema 对未知顶层键是透传的，所以 `providers` 键不会让 CLI 报错；
扩展只读它，不会写回。

```json
{
  "providers": [
    {
      "id": "minimax",
      "label": "MiniMax",
      "baseUrl": "https://api.minimax.cn/anthropic",
      "authToken": "…",
      "models": [
        { "id": "MiniMax-M3.1-Flash", "label": "M3.1 Flash" },
        { "id": "MiniMax-M3", "label": "M3" }
      ],
      "defaultModel": "MiniMax-M3.1-Flash",
      "smallFastModel": "MiniMax-M3.1-Flash"
    },
    {
      "id": "deepseek",
      "label": "DeepSeek",
      "baseUrl": "https://api.deepseek.com/anthropic",
      "authToken": "${env:DEEPSEEK_API_KEY}",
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

字段值支持 `${env:VAR}` 插值。首次运行时会写入一个供应商模板（见下文），不再写入
`env` 块。

**扩展只负责选择，不负责拼路由**：选定供应商/模型后，扩展把
`settings.json` 的 `provider` / `model` 两个键写进去，路由由 CLI 自己解析
（`src/utils/model/configuredProviders.ts`）。所以终端里直接跑 `FoolCode` 用的是同一套
供应商，不需要第二份配置。

**旧配置兼容**：如果 `providers` 为空，扩展会把现有的
`settings.json.env` / `.env` / 进程环境里的路由**当作一个名为「默认配置」的隐式
供应商**显示在下拉框里（只在内存中合成，不写回文件）。所以以前只配了 `env` 的
用户可以继续用；想正式迁移时，把 `env` 里的 `ANTHROPIC_*` 值照抄到一个
`providers` 条目即可。一旦 `providers` 非空，选中的供应商会覆盖 `env` 里的路由。

字段说明：

- `id`（必填）：`[a-z0-9_-]`，全局唯一；
- `models`（必填）：`{ "id", "label" }` 数组，也可以直接写字符串（label 取 id）；
- `baseUrl`：Anthropic 兼容端点；
- `apiKey` / `authToken`：二选一，分别以 `x-api-key` / `Authorization: Bearer`
  发送；
- `defaultModel`：选中该供应商时使用的模型（默认取第一个）；
- `smallFastModel`：后台小模型（haiku / small fast）用的模型，建议指向该厂商的便宜
  模型；不填则沿用所选模型；
- `env`：任意附加环境变量，最后生效。

切换语义：

- **同一供应商内换模型**：向运行中的 CLI 发送 `set_model`，不重启进程，对话上下文
  完整保留。后台小模型仍使用进程启动时的映射。
- **换供应商**：端点和凭据是进程级环境变量，必须重启 CLI。扩展会用
  `--resume <当前记录>` 启动新进程，所以对话继续在同一条记录上进行；切换时会顺便
  重建改动文件列表。若此时正有一轮在跑，会先弹确认框。
- 选择会写入 `~/.fool/settings.json` 的 `provider` / `model`（只动这两个键，其余
  内容保留）。CLI 在启动时应用选中的供应商，因此聊天面板和终端 `FoolCode` 永远一致。
  合成的「默认配置」不会写入 `provider`。
- 「自定义模型…」可以对当前供应商输入任意模型 ID；它会写入 `model`，不会改动
  `providers` 列表。
- 下拉框里不会出现任何密钥。

## Ubuntu / WSL / Remote-SSH

VSIX 是自包含的（内置了 FoolCode CLI），所以远端 Ubuntu 只需要 Bun 和一个凭据来源：

1. 在远端安装一次 Bun：

   ```bash
   curl -fsSL https://bun.sh/install | bash
   ```

2. 在**远端窗口内**安装 VSIX：
   Extensions → `…` → **Install from VSIX…** →
   `…/vscode-extension/foolcode-vscode-0.5.0.vsix`。

3. 提供模型凭据，任选一种：
   - 在远端的 `~/.fool/settings.json` 里配置 `providers`（推荐，终端和扩展共用）；或
   - 老式 `"env"` 块（`ANTHROPIC_*` 原始变量名）；或
   - 一个 `.env` 文件，并把 `foolcode.envFile` 指向它。

4. 推荐的远端工作区设置：

   ```json
   {
     "foolcode.bunPath": "/home/<user>/.bun/bin/bun",
     "foolcode.workingDirectory": "/path/to/project"
   }
   ```

## 工作原理

```
VS Code webview (chat UI)
        │  postMessage
ChatViewProvider (extension host)
        │  child_process + NDJSON
FoolCode CLI
  bun bundled/foolcode.js
    --print --verbose
    --input-format stream-json --output-format stream-json
    --include-partial-messages
    --permission-prompt-tool stdio
    --mcp-config {"mcpServers":{"ide":{"type":"sse","url":"…/sse"}}}
        │
        │  SSE + JSON-RPC (MCP)
        ▼
IdeServer (extension host, no dependencies)
  getDiagnostics / openFile / openDiff / close_tab / closeAllDiffTabs
```

- 用户轮次以 `{"type":"user", ...}` NDJSON 消息写入 stdin。
- stdout 承载 `system`、`assistant`、`user`、`stream_event`、`result` 和
  `control_request` 消息。`can_use_tool` 控制请求会变成权限卡片；答复则以
  `control_response` 写回。
- `set_permission_mode` / `set_model` / `interrupt` 控制请求分别处理顶部栏的权限模式
  切换器、模型切换器和 Stop 按钮。供应商切换不是控制请求：扩展把 `provider` /
  `model` 写进 `settings.json`，再重启 CLI（CLI 启动时自己应用供应商），并带上
  `--resume` 续用当前记录。
- CLI 的 stderr 会流式输出到 **FoolCode** 输出通道。
- SSE MCP 服务器在扩展宿主中运行于随机的 `127.0.0.1` 端口。它还会广播
  `selection_changed` 通知并写入 IDE 锁文件，让 CLI 自带的 IDE 客户端能发现它。

## 开发

无需构建步骤 —— 扩展就是普通 CommonJS 加一个原生 webview。

```bash
# 跑自包含的扩展测试（15 个文件）
bun run --cwd vscode-extension test

# 跑集成测试：自动起停 mock server（需要先有 bundled/foolcode.js）
bun run --cwd vscode-extension test:integration

# 一键构建：bun install（如需要）+ 单元测试 + CLI bundle + ripgrep 二进制 + VSIX
bun vscode-extension/scripts/package.ts

# 跳过保存前的单元测试（测试约 1 秒，默认会跑）
bun vscode-extension/scripts/package.ts --skip-tests

# 同上，然后装进 VS Code
bun vscode-extension/scripts/package.ts --install

# 复用已有的 bundled/foolcode.js
bun vscode-extension/scripts/package.ts --skip-bundle

# 复用已下载的 ripgrep 二进制 / 强制重新下载
bun vscode-extension/scripts/package.ts --skip-ripgrep
bun vscode-extension/scripts/package.ts --force-ripgrep

# 包装脚本：package.sh（Unix）/ package.ps1（Windows），或在扩展目录里执行：
bun run --cwd vscode-extension package

# 供应商配置（合并、字段覆盖、env 派生、路由解析）
node vscode-extension/test/providers.test.js

# 控制请求载荷（set_model / set_permission_mode，不启动 CLI）
node vscode-extension/test/controlRequests.test.js

# 长任务心跳（计时、工具跟踪、文案）
node vscode-extension/test/heartbeat.test.js

# SSE MCP 服务器的协议测试（模拟 VS Code 宿主）
node vscode-extension/test/ideServer.test.js

# 真实 CLI <-> 扩展的 MCP 连接 + 权限往返
bun run vscode-extension/test/mock-write.ts &
node vscode-extension/test/session.test.js
node vscode-extension/test/bundle.test.js   # 内置 CLI，空工作目录
node vscode-extension/test/ideCli.test.js
```

`package.ts` 会先跑仓库的单元测试（`bun test`，见根目录 README 的「测试」一节），
测试失败则中止打包；`--skip-tests` 可跳过。随后它从 `vscode-extension/package.json`
读取版本号，产出
`vscode-extension/foolcode-vscode-<version>.vsix` 并打印结果。打包前它会调用
`scripts/vendor-ripgrep.ts`，把固定版本（当前 16.0.0）的 ripgrep 二进制下载到
`bundled/vendor/ripgrep/`（目前只 `x64-win32` 与 `x64-linux`，其余平台目录会被清理），
并用上游随资产发布的 `.sha256` 校验；已存在的文件会跳过，所以重复打包不会重新下载。
`npm run bundle` / `scripts/build-bundle.sh` 仍可用于只重新构建 CLI bundle。

测试覆盖：SSE 传输与 MCP 握手、锁文件生命周期、`getDiagnostics`、选区通知、CLI 启动、
流式事件、一次 `can_use_tool` 往返、被批准的工具确实执行、同一进程上的第二轮对话，
以及真实 CLI 上报 `{"name":"ide","status":"connected"}`。

## 已知限制

- 聊天面板是 webview；它不复用 VS Code 内置的聊天 UI。
- 改动文件列表里的 Accept 只决定智能体的改动：它不会 commit，也不会 stage。VS Code
  自己的 git 装饰是把工作区与 `HEAD` 比较，因此在你提交之前会一直把该文件标记为已
  修改。扩展的 diff（已打开的 diff 标签页会随之刷新）和 CodeLens 操作使用的是会话
  基线，接受之后就不再显示该改动。
- `executeCode`（Jupyter）为了协议对齐而暴露，但调用会返回错误。
- 交互式 `openDiff` 标签页可以在关闭时接受（CLI 把关闭视为接受），也可以用标题栏上的
  Accept/Reject 按钮。
- 粘贴的图片以 base64 图片块发送给模型；如果配置的供应商/模型不支持视觉能力，CLI 会
  报告 API 错误。
- 恢复会话的重放会还原文本和工具事件；粘贴的图片暂时还不会从记录里重新渲染。
- 斜杠菜单插入的是 `/<name> `；参数提示只展示，不做强制校验。仅在交互式 REPL（而非
  SDK/print 模式）中可用的命令/技能不会出现。
- FoolCode 只扫描自己的 `~/.fool/ide` 锁文件；同时安装的官方 `anthropic.claude-code`
  扩展写的 `~/.claude/ide` 不会被读取。关闭 `foolcode.registerAsIde` 可以让当前窗口
  不被 FoolCode 自动连接。
- 内置 CLI 是 FoolCode 源码的编译副本。那些读取相对于原始源码树的文件的功能（部分
  技能文档/资源）在 bundle 模式下可能受限。
- 执行 bundle 仍然需要 Bun。
- 供应商切换会重启 CLI（端点和凭据是进程级环境变量）。对话会通过 `--resume` 续上，
  但正在运行的那一轮会被打断。
- 同一供应商内热切换模型只影响主循环模型；后台小模型（`ANTHROPIC_DEFAULT_HAIKU_MODEL`
  / `ANTHROPIC_SMALL_FAST_MODEL`）仍是进程启动时的映射。
- 供应商只支持 Anthropic 兼容端点；OpenAI 兼容端点不做协议转换。
- 扩展不会校验某厂商是否真的支持所选模型 ID，错误由服务端返回。
