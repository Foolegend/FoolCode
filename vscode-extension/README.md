# FoolCode for VS Code

A VS Code extension that gives FoolCode a native chat panel: streaming
replies, an inline timeline of every tool call, and permission prompts that
appear right inside the editor.

The extension does **not** bundle an agent. It launches the FoolCode CLI from
your local checkout in SDK (stream-json) mode and renders the conversation.

## Features

- **Chat panel** in the right-side **secondary sidebar**, or as an editor tab
  (`FoolCode: Open Chat in Editor Tab`). Both surfaces share the same session
  and transcript. There is no separate left activity-bar panel.
- The header mirrors the agent-picker layout: a **Chat** title, a `FoolCode`
  mode dropdown (`FoolCode`, `· Accept edits`, `· Plan`, `· Bypass`), an
  open-in-editor-tab button, and a new-session button.
- **Streaming text** from the model, rendered as GFM Markdown via the bundled
  `marked` (tables, task lists, headings, lists, code fences, links). Raw HTML
  from the model is sanitized before insertion.
- **Execution timeline**: every `tool_use` becomes a card showing the tool, a
  one-line summary of its input, a running/done/error indicator, and expandable
  input/result details. File-oriented tools get an **Open** button that jumps to
  the file in the editor.
- **Changed-files summary**: a collapsible `N files · +A -R` bar above the
  composer tracks files touched by `Edit` / `Write` / `MultiEdit` /
  `NotebookEdit` during the conversation. Expand it for the file list, then
  click a file to open a diff of that file's **session changes**: the baseline
  is the content the file had before the agent's first edit in this session,
  so the diff matches the counts in the list instead of mixing in your own
  uncommitted work. Each row has **Accept** / **Reject** buttons, and the
  header has **Accept all** / **Reject all**. Accept keeps the change and
  makes it the file's new baseline, so the file stops showing differences and
  later edits to it are measured against what was accepted. An open diff
  re-reads that baseline, so accepting a file empties its diff right away
  instead of leaving the old snapshot on screen. Reject restores
  the file from the CLI's file-history checkpoint (deleting files created
  during the session); this needs a session started with the updated
  extension so checkpointing is enabled. Line counts are estimated from the
  edit inputs; denied or failed edits are excluded. Opening a changed file
  (including the diff editor) also shows per-hunk **✓ Accept change** /
  **✕ Reject change** CodeLens actions. The extension enables
  `diffEditor.codeLens` in user settings (VS Code hides CodeLens in diff
  editors by default) so those actions stay visible there.
- **Inline permission prompts** for tools that need approval. Choose *Allow*,
  *Always allow* (when the CLI offers a persistent rule), or *Deny*.
- **Interactive questions**: when the agent calls `AskUserQuestion`, the card
  renders the choices (single- or multi-select, plus a free-text *Other*
  field) instead of a raw JSON Allow/Deny prompt. Submitted answers are merged
  into the tool input as `answers`, which is where the CLI reads them.
- **Permission mode switcher** in the header (`Ask`, `Accept edits`, `Plan`,
  `Bypass`). Changes apply to the running session immediately.
- **Stop** button. It sends the SDK `interrupt`; if the CLI does not
  acknowledge within 3.5 s, the extension force-stops the process, reports a
  notice, and re-enables Send (the next message starts a new session).
- **Send stays available while the CLI is starting in the background** (for
  example when the slash menu primes the session). Only an in-flight turn
  disables Send; the status returns to Idle when the command list arrives.
- **New session** button; the conversation transcript is replayed if the view
  is rebuilt.
- **Session history**: the header's ⟲ button (or the `FoolCode: Resume
  Session` command) lists the CLI's saved sessions for the current working
  directory and replays the selected transcript. A trash button (or
  `FoolCode: Delete Saved Sessions`) removes one or more saved transcripts
  and their file-history snapshots after a confirmation prompt. Resuming a
  session replays its transcript in the chat and relaunches the CLI with
  `--resume` so context continues from where it left off.
- **Multi-turn**: one long-lived CLI process per session, so context is kept
  between messages.
- **Paste images**: paste PNG/JPEG/GIF/WebP into the composer. Up to 5 images
  per message, 5 MB each; thumbnails are shown before sending and in the
  transcript. Images are sent as Anthropic `image` content blocks, so the
  configured model/provider must support vision.
- **Slash menu**: type `/` in the composer to search the commands and skills
  the CLI exposes (built-ins plus `<workspace>/.fool/commands`,
  `<workspace>/.fool/skills`, and `~/.fool/...`). Items show their
  description/argument hint; Enter/Tab inserts `/<name> `. The list comes from
  the SDK `initialize` control request, so it is available before the first
  model turn.
- **Self-contained CLI**: the VSIX ships `bundled/foolcode.js` — the whole
  FoolCode CLI (including `compat/preload.ts`) compiled into one file. No
  source checkout or `node_modules` is required; Bun is the only runtime
  dependency. A local checkout is still preferred when one is detected
  (`foolcode.cliSource: "auto"`).
- **IDE integration** through a built-in MCP server (`ide`):
  - `mcp__ide__getDiagnostics` exposes VS Code language diagnostics to the
    agent; the extension also appends a short system prompt telling the model
    to check diagnostics after edits.
  - `Edit` / `Write` tool calls open a read-only diff tab preview
    (`FoolCode: <file> (proposed)`), and every edit card has a **Diff** button.
  - The active editor selection is attached to outgoing messages as a
    `<vscode_selection>` context block.
  - The IDE server is registered in `~/.fool/ide/<port>.lock`, so the normal
    interactive FoolCode CLI in a VS Code terminal can connect to it too.
  - Interactive `openDiff` tabs (used by the REPL) get **Accept** / **Reject**
    buttons in the editor title bar.

## Install

Build the `.vsix` (see below), then either:

- VS Code → Extensions → `…` → **Install from VSIX…**, or
- `code --install-extension vscode-extension/foolcode-vscode-0.4.3.vsix`

## Session history

The CLI persists every conversation under
`~/.fool/projects/<sanitized-cwd>/<session-id>.jsonl` (or
`$FOOL_CONFIG_DIR/projects/...`). The extension reads those same files, so
sessions started in the interactive REPL or another VS Code window are
visible here too.

- Click **⟲** in the chat header, or run **FoolCode: Resume Session** from the
  Command Palette. The picker lists the 30 most recent sessions for the
  current working directory (newest first) with their first prompt / title
  and age.
- Selecting a session replays its transcript into the chat, then starts the
  CLI with `--resume <transcript path>`. The resumed process keeps the
  conversation's context and appends new turns to the same file.
- **New session** (＋) starts over and leaves the old transcript on disk.
- **Delete sessions**: click the trash icon in the header (or run
  **FoolCode: Delete Saved Sessions**), pick one or more sessions in the
  multi-select list, and confirm. This removes both the `.jsonl` transcripts
  and `~/.fool/file-history/<session-id>/` snapshots. If a deleted session is
  the one currently running, the chat is reset first.
- Transcripts larger than 16 MB replay only the most recent portion to keep
  the view responsive.

## Configure

| Setting | Default | Meaning |
| --- | --- | --- |
| `foolcode.cliSource` | `auto` | `auto` uses a detected checkout, else the bundled CLI. `bundled` always uses `bundled/foolcode.js`; `checkout` requires a checkout. |
| `foolcode.repoPath` | auto-detect | Folder containing `compat/preload.ts` and `src/entrypoints/cli.tsx`. Only needed for `checkout` mode; the bundled CLI works without it. |
| `foolcode.workingDirectory` | first workspace folder | Directory the agent works in. |
| `foolcode.bunPath` | `bun` | Bun executable. On Windows the extension resolves npm's `bun.cmd` shim automatically. |
| `foolcode.permissionMode` | `default` | CLI permission mode. Also switchable in the chat header. |
| `foolcode.envFile` | auto | Optional `.env` with credentials. When unset the extension looks in the checkout, the workspace, then `~/.fool/.env`. Model routing can also live in `~/.fool/settings.json` under `"env"` (upstream `ANTHROPIC_*` names); the extension does not force `FOOL_CODE_PROVIDER_MANAGED_BY_HOST`, so settings apply. |
| `foolcode.extraArgs` | `[]` | Extra CLI arguments. |
| `foolcode.preferredLocation` | `secondarySidebar` | Where `FoolCode: Open Chat` opens: the right sidebar or an editor tab. |
| `foolcode.includeSelection` | `true` | Attach the active editor selection to outgoing messages. |
| `foolcode.showEditDiff` | `true` | Open a diff preview tab when the agent proposes an `Edit` / `Write`. |
| `foolcode.registerAsIde` | `true` | Write `~/.fool/ide/<port>.lock` so the FoolCode CLI can discover this extension as an IDE. Reload required. |

On first activation the extension seeds a model-config template into the CLI's
global settings (`~/.fool/settings.json`, or `$FOOL_CONFIG_DIR/settings.json`)
when no credentials are found in that file, the process environment, or any
`.env` the extension would load. A notification then asks you to replace the
placeholder `env.ANTHROPIC_AUTH_TOKEN`. The sample targets MiniMax's
Anthropic-compatible endpoint; adjust `ANTHROPIC_BASE_URL` and the model IDs
for another provider. Existing non-empty values are never overwritten, and the
file is written with mode `0600`.

The template also sets `FOOL_CODE_AUTO_COMPACT_WINDOW` to `1000000`, an upper
bound on the auto-compact threshold in tokens. It is a cap, not a floor: the
CLI applies `min(model context window, FOOL_CODE_AUTO_COMPACT_WINDOW)`, so it
never inflates a smaller window and only keeps a 1M+ context model from
compacting early. Adjust or remove it in `settings.json` to match your model.

If the repository cannot be found, a banner appears in the chat with a
**Select repository** button.

## Ubuntu / WSL / Remote-SSH

The VSIX is self-contained (it bundles the FoolCode CLI), so a remote Ubuntu
needs only Bun and a credentials source:

1. Install Bun once inside the remote:

   ```bash
   curl -fsSL https://bun.sh/install | bash
   ```

2. Install the VSIX **inside the remote window**:
   Extensions → `…` → **Install from VSIX…** →
   `…/vscode-extension/foolcode-vscode-0.4.3.vsix`.

3. Provide model credentials, either:
   - `~/.fool/settings.json` under `"env"` (upstream `ANTHROPIC_*` names). Do
     not set `FOOL_CODE_PROVIDER_MANAGED_BY_HOST` in that case; or
   - a `.env` file and point `foolcode.envFile` at it.

4. Suggested remote workspace settings:

   ```json
   {
     "foolcode.cliSource": "bundled",
     "foolcode.bunPath": "/home/<user>/.bun/bin/bun",
     "foolcode.workingDirectory": "/path/to/project"
   }
   ```

   Use `cliSource: "checkout"` plus `foolcode.repoPath` only when running from
   a source checkout (for FoolCode development).

## How it works

```
VS Code webview (chat UI)
        │  postMessage
ChatViewProvider (extension host)
        │  child_process + NDJSON
FoolCode CLI
  bun run --preload compat/preload.ts src/entrypoints/cli.tsx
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

- User turns are written to stdin as `{"type":"user", ...}` NDJSON messages.
- stdout carries `system`, `assistant`, `user`, `stream_event`, `result`, and
  `control_request` messages. `can_use_tool` control requests become the
  permission cards; the answer is written back as `control_response`.
- `set_permission_mode` / `interrupt` control requests handle the header
  switcher and the Stop button.
- The CLI's stderr is streamed to the **FoolCode** output channel.
- The SSE MCP server runs in the extension host on a random
  `127.0.0.1` port. It also broadcasts `selection_changed` notifications and
  writes the IDE lockfile, so the CLI's own IDE client discovers it.

## Development

No build step — the extension is plain CommonJS plus a vanilla webview.

```bash
# one-click build: bun install (if needed) + CLI bundle + VSIX
bun vscode-extension/scripts/package.ts

# same, then install it into VS Code
bun vscode-extension/scripts/package.ts --install

# reuse an existing bundled/foolcode.js
bun vscode-extension/scripts/package.ts --skip-bundle

# wrappers: package.sh (Unix) / package.ps1 (Windows), or from the extension:
bun run --cwd vscode-extension package

# protocol test for the SSE MCP server (fake VS Code host)
node vscode-extension/test/ideServer.test.js

# real CLI <-> extension MCP connection + permission round trip
bun run vscode-extension/test/mock-write.ts &
node vscode-extension/test/session.test.js
node vscode-extension/test/bundle.test.js   # bundled CLI, empty cwd
node vscode-extension/test/ideCli.test.js
```

`package.ts` reads the version from `vscode-extension/package.json`, writes
`vscode-extension/foolcode-vscode-<version>.vsix`, and prints the result.
`npm run bundle` / `scripts/build-bundle.sh` still exists for rebuilding only
the CLI bundle.

The tests cover: SSE transport and MCP handshake, lockfile lifecycle,
`getDiagnostics`, selection notifications, CLI launch, streaming events, a
`can_use_tool` round trip, the approved tool actually running, a second turn on
the same process, and the real CLI reporting `{"name":"ide","status":"connected"}`.

## Known limitations

- The chat panel is a webview; it does not reuse VS Code's built-in chat UI.
- Accept in the changed-files list only decides the agent's changes: it does
  not commit or stage them. VS Code's own git decorations compare the working
  tree with `HEAD`, so they keep marking the file as changed until the change
  is committed. The extension's diff (an already-open diff tab refreshes with
  it) and CodeLens actions use the session baseline and stop showing the
  accepted change.
- `executeCode` (Jupyter) is exposed for protocol parity but returns an error.
- Interactive `openDiff` tabs accept on close (the CLI treats a closed tab as
  accepted) or via the Accept/Reject title buttons.
- Pasted images are sent to the model as base64 image blocks; if the configured
  provider/model does not support vision, the CLI reports the API error.
- Resumed-session replay restores text and tool events; pasted images are not
  re-rendered from the transcript yet.
- The slash menu inserts `/<name> `; argument hints are displayed but not
  enforced. Commands/skills available only in the interactive REPL (not in
  SDK/print mode) will not appear.
- If the official `anthropic.claude-code` extension is also installed, both
  write IDE lockfiles. Auto-connect may ask you to pick one; disable
  `foolcode.registerAsIde` to keep only the official extension discoverable.
- The bundled CLI is a compiled copy of this checkout's JS. Features that read
  files relative to the original source tree (some skill docs/assets) may be
  reduced in bundled mode. Use `foolcode.cliSource: "checkout"` when developing
  FoolCode itself.
- Bun is still required to execute the bundle.
