/**
 * Drives a FoolCode CLI child process over the SDK stream-json protocol.
 *
 * The CLI is started in print/SDK mode:
 *   bun --preload compat/preload.ts src/entrypoints/cli.tsx
 *     --print --verbose --input-format stream-json --output-format stream-json
 *     --include-partial-messages --permission-prompt-tool stdio
 *
 * User turns are written to stdin as NDJSON; every stdout line is a JSON
 * message (system/assistant/user/stream_event/result/control_request...).
 * Tool permission requests arrive as `control_request` with subtype
 * `can_use_tool` and must be answered with a matching `control_response`.
 *
 * This mirrors `vscode-extension/src/foolcodeSession.js` (the VS Code
 * extension's client) but is self-contained so the phone bridge can also run
 * the CLI straight from source, not only from the packaged bundle.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type PermissionDecision = 'allow' | 'always' | 'deny'

export type CliSessionOptions = {
  /** Working directory the agent operates in. */
  cwd: string
  /** Packaged bundle (vscode-extension/bundled/foolcode.js). Preferred. */
  bundlePath?: string
  /** Source entry point, used when no bundle is available. */
  sourceEntry?: string
  /** compat/preload.ts, required in source mode. */
  preloadPath?: string
  /** Bun executable used to launch the CLI. */
  bunPath?: string
  /** One of PERMISSION_MODES; 'default' asks before risky tools. */
  permissionMode?: string
  /** Model override for the session. */
  model?: string
  /** Resume a previous session (session id or transcript path). */
  resume?: string
  /** Extra text appended to the system prompt. */
  appendSystemPrompt?: string
  /** Additional CLI flags. */
  extraArgs?: string[]
  /** Env file merged on top of process.env. */
  envFile?: string
  /** Explicit env overrides (null removes a variable). */
  env?: Record<string, string | null | undefined>
}

function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    if (quoted) {
      value = value.slice(1, -1)
      if (rawLine.includes('"')) {
        value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"')
      }
    } else {
      const hash = value.indexOf('#')
      if (hash >= 0) value = value.slice(0, hash).trim()
    }
    out[key] = value
  }
  return out
}

export function readEnvFile(filePath: string): Record<string, string> {
  try {
    return parseDotEnv(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return {}
  }
}

/** Resolve a bare `bun` to an absolute path, falling back to known installs. */
export function resolveBunPath(bunPath: string): string {
  if (path.isAbsolute(bunPath) || /[\\/]/.test(bunPath)) return bunPath

  const isWindows = process.platform === 'win32'
  const extensions = isWindows
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const names = extensions.map(ext =>
    isWindows ? `${bunPath}${ext.toLowerCase()}` : bunPath,
  )

  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }

  const home = os.homedir()
  const fallbacks = [
    process.env.FOOLCODE_BUN,
    process.env.BUN_INSTALL
      ? path.join(process.env.BUN_INSTALL, 'bin', isWindows ? 'bun.exe' : 'bun')
      : undefined,
    path.join(home, '.bun', 'bin', isWindows ? 'bun.exe' : 'bun'),
    isWindows && process.env.APPDATA
      ? path.join(
          process.env.APPDATA,
          'npm',
          'node_modules',
          'bun',
          'bin',
          'bun.exe',
        )
      : undefined,
  ].filter((candidate): candidate is string => !!candidate)

  for (const candidate of fallbacks) {
    if (fs.existsSync(candidate)) return candidate
  }
  return bunPath
}

function quoteForCmd(value: string): string {
  const text = String(value)
  if (!/[\s"&|<>^]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * npm installs Bun on Windows as a `.cmd` shim, which CreateProcess cannot
 * execute directly. When only a .cmd/.bat is found we go through cmd.exe
 * (`shell: true`) with every argument quoted.
 */
export function resolveBunCommand(
  bunPath: string,
  args: string[],
): { file: string; args: string[]; useShell: boolean } {
  const resolved = resolveBunPath(bunPath)
  if (process.platform !== 'win32') {
    return { file: resolved, args, useShell: false }
  }
  if (!/\.(cmd|bat)$/i.test(resolved)) {
    return { file: resolved, args, useShell: false }
  }
  const commandLine = [resolved, ...args].map(quoteForCmd).join(' ')
  return { file: commandLine, args: [], useShell: true }
}

export class CliSession extends EventEmitter {
  options: CliSessionOptions
  child: ReturnType<typeof spawn> | null = null
  stdoutBuffer = ''
  pendingPermissions = new Map<string, Record<string, any>>()
  sessionId: string | null = null
  model: string | null = null
  startedAt = 0
  disposed = false

  constructor(options: CliSessionOptions) {
    super()
    this.options = options
  }

  /** Build the CLI invocation for the current options. */
  buildArgs(): string[] {
    const { bundlePath, sourceEntry, preloadPath } = this.options
    const args: string[] = []
    if (bundlePath && fs.existsSync(bundlePath)) {
      args.push(bundlePath)
    } else {
      if (!sourceEntry) {
        throw new Error(
          'No FoolCode CLI available: expected a bundle at ' +
            `${bundlePath} or a source entry at ${sourceEntry}.`,
        )
      }
      if (preloadPath) args.push('--preload', preloadPath)
      args.push(sourceEntry)
    }

    args.push(
      '--print',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--permission-prompt-tool',
      'stdio',
      // Only makes bypassPermissions selectable at runtime; it stays off
      // unless the session actually asks for it.
      '--allow-dangerously-skip-permissions',
    )

    const permissionMode = this.options.permissionMode
    if (permissionMode && permissionMode !== 'default') {
      args.push('--permission-mode', permissionMode)
    }
    if (this.options.model) args.push('--model', this.options.model)
    if (this.options.resume) args.push('--resume', this.options.resume)
    if (this.options.appendSystemPrompt) {
      args.push('--append-system-prompt', this.options.appendSystemPrompt)
    }
    if (this.options.extraArgs?.length) args.push(...this.options.extraArgs)
    return args
  }

  buildEnv(): Record<string, string> {
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(this.options.envFile ? readEnvFile(this.options.envFile) : {}),
    }
    for (const [key, value] of Object.entries(this.options.env || {})) {
      if (value === null || value === undefined) delete env[key]
      else env[key] = value
    }
    env.FORCE_COLOR = '0'
    env.NO_COLOR = '1'
    // Print/SDK sessions only checkpoint file history when this flag is set.
    if (env.FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING === undefined) {
      env.FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING = '1'
    }
    return env
  }

  start(): void {
    if (this.child) return
    const args = this.buildArgs()
    const cwd = this.options.cwd || process.cwd()
    const launch = resolveBunCommand(this.options.bunPath || 'bun', args)

    this.startedAt = Date.now()
    const child = spawn(launch.file, launch.args, {
      cwd,
      env: this.buildEnv(),
      windowsHide: true,
      shell: launch.useShell,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => this.onStdout(String(chunk)))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => this.onStderr(String(chunk)))
    child.on('error', error => this.emit('stderr', String(error?.message || error)))
    child.on('exit', (code, signal) => {
      this.child = null
      this.emit('exit', { code, signal, durationMs: Date.now() - this.startedAt })
    })
    this.emit('started', { args, file: launch.file, cwd })
  }

  onStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    let newline: number
    while ((newline = this.stdoutBuffer.indexOf('\n')) >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (!line.trim()) continue
      let message: any
      try {
        message = JSON.parse(line)
      } catch {
        this.emit('stderr', `[non-JSON stdout] ${line}\n`)
        continue
      }
      this.onMessage(message)
    }
  }

  onMessage(message: any): void {
    if (!message || typeof message !== 'object') return

    if (message.type === 'system' && message.subtype === 'init') {
      this.sessionId = message.session_id || this.sessionId
      this.model = message.model || this.model
    }

    if (message.type === 'control_request' && message.request) {
      if (message.request.subtype === 'can_use_tool') {
        this.pendingPermissions.set(message.request_id, message.request)
        this.emit('permissionRequest', {
          requestId: message.request_id,
          request: message.request,
        })
      } else {
        this.emit('controlRequest', message)
      }
    }

    if (message.type === 'control_cancel_request') {
      this.pendingPermissions.delete(message.request_id)
      this.emit('permissionCancelled', { requestId: message.request_id })
    }

    this.emit('message', message)
  }

  onStderr(chunk: string): void {
    this.emit('stderr', chunk)
  }

  write(message: unknown): boolean {
    const child = this.child
    if (!child || !child.stdin || child.stdin.destroyed) return false
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
      return true
    } catch {
      return false
    }
  }

  sendUserText(text: string): boolean {
    return this.write({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
      },
      parent_tool_use_id: null,
    })
  }

  /** Answer a `can_use_tool` control request. */
  respondPermission(
    requestId: string,
    decision: PermissionDecision,
    message?: string,
  ): boolean {
    const request = this.pendingPermissions.get(requestId)
    if (!request) return false
    this.pendingPermissions.delete(requestId)

    const toolUseID = request.tool_use_id
    let response: Record<string, unknown>
    if (decision === 'allow' || decision === 'always') {
      const updatedInput =
        request.input && typeof request.input === 'object' ? request.input : {}
      response = {
        behavior: 'allow',
        updatedInput,
        toolUseID,
        decisionClassification:
          decision === 'always' ? 'user_permanent' : 'user_temporary',
      }
      if (
        decision === 'always' &&
        Array.isArray(request.permission_suggestions) &&
        request.permission_suggestions.length > 0
      ) {
        response.updatedPermissions = request.permission_suggestions
      }
    } else {
      response = {
        behavior: 'deny',
        message: message || 'The user denied this tool call.',
        toolUseID,
        decisionClassification: 'user_reject',
      }
    }

    return this.write({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response,
      },
    })
  }

  respondControlError(requestId: string, message: string): boolean {
    return this.write({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: message,
      },
    })
  }

  setPermissionMode(mode: string): boolean {
    const requestId = randomUUID()
    return this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_permission_mode', mode },
    })
  }

  setModel(model: string): boolean {
    const requestId = randomUUID()
    return this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_model', model },
    })
  }

  interrupt(): boolean {
    return this.write({
      type: 'control_request',
      request_id: randomUUID(),
      request: { subtype: 'interrupt' },
    })
  }

  async close(): Promise<void> {
    const child = this.child
    if (!child) return
    this.disposed = true
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && child.pid) {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
              windowsHide: true,
            })
          } else {
            child.kill('SIGTERM')
          }
        } catch {
          // ignore
        }
        resolve()
      }, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    this.child = null
  }
}
