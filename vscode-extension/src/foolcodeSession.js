'use strict'

/**
 * Drives a FoolCode CLI child process over the SDK stream-json protocol.
 *
 * The CLI is started in print/SDK mode:
 *   bun run --preload compat/preload.ts src/entrypoints/cli.tsx
 *     --print --verbose --input-format stream-json --output-format stream-json
 *     --include-partial-messages --permission-prompt-tool stdio
 *
 * User turns are written to stdin as NDJSON; every stdout line is a JSON
 * message (system/assistant/user/stream_event/result/control_request...).
 * Tool permission requests arrive as `control_request` with subtype
 * `can_use_tool` and must be answered with a matching `control_response`.
 *
 * This module has no dependency on `vscode` so it can be exercised headlessly.
 */

const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')

function parseDotEnv(text) {
  const out = {}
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

function readEnvFile(filePath) {
  try {
    return parseDotEnv(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return {}
  }
}

function findExecutableOnWindows(command) {
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map(extension => extension.toLowerCase())
  const hasExtension = /\.[^\\/]+$/.test(command)
  const names = hasExtension
    ? [command]
    : extensions.map(extension => `${command}${extension}`)
  const isPath = path.isAbsolute(command) || /[\\/]/.test(command)

  if (isPath) {
    for (const name of names) {
      if (fs.existsSync(name)) return name
    }
    return undefined
  }

  const directories = (process.env.PATH || '').split(path.delimiter)
  for (const directory of directories) {
    if (!directory) continue
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return undefined
}

function quoteForCmd(value) {
  const text = String(value)
  if (!/[\s"&|<>^]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

function isExecutableFile(candidate) {
  try {
    if (!fs.statSync(candidate).isFile()) return false
    fs.accessSync(candidate, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Well-known Bun install locations.
 *
 * VS Code launched from a desktop icon (rather than a terminal) does not
 * source the user's shell profile, so ~/.bun/bin is usually missing from
 * PATH even though `bun` works in the integrated terminal.
 */
function bunFallbackCandidates() {
  const candidates = []
  const isWindows = process.platform === 'win32'
  const executable = isWindows ? 'bun.exe' : 'bun'
  const home = process.env.HOME || process.env.USERPROFILE

  if (process.env.FOOLCODE_BUN) candidates.push(process.env.FOOLCODE_BUN)
  if (process.env.BUN_INSTALL) {
    candidates.push(path.join(process.env.BUN_INSTALL, 'bin', executable))
  }
  if (home) candidates.push(path.join(home, '.bun', 'bin', executable))
  if (isWindows && process.env.APPDATA) {
    candidates.push(
      path.join(
        process.env.APPDATA,
        'npm',
        'node_modules',
        'bun',
        'bin',
        'bun.exe',
      ),
    )
  }
  return candidates
}

function findExecutableOnPosix(command) {
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue
    const candidate = path.join(directory, command)
    if (isExecutableFile(candidate)) return candidate
  }
  return undefined
}

/** Resolve a bare `bun` to an absolute path, falling back to known installs. */
function resolveBunPath(bunPath) {
  if (path.isAbsolute(bunPath) || /[\\/]/.test(bunPath)) return bunPath

  const onPath =
    process.platform === 'win32'
      ? findExecutableOnWindows(bunPath)
      : findExecutableOnPosix(bunPath)
  if (onPath) return onPath

  for (const candidate of bunFallbackCandidates()) {
    if (fs.existsSync(candidate)) return candidate
  }
  return bunPath
}

/**
 * Resolve the Bun command and how to launch it.
 *
 * npm installs Bun on Windows as a `.cmd` shim, which CreateProcess cannot
 * execute directly. When only a .cmd/.bat is found we go through cmd.exe
 * (`shell: true`) with every argument quoted.
 */
function resolveBunCommand(bunPath, args) {
  const resolved = resolveBunPath(bunPath)

  if (process.platform !== 'win32') {
    return { file: resolved, args, useShell: false }
  }

  const windowsResolved = findExecutableOnWindows(resolved)
  if (!windowsResolved) {
    return { file: resolved, args, useShell: true }
  }

  if (/\.(cmd|bat)$/i.test(windowsResolved)) {
    const commandLine = [windowsResolved, ...args].map(quoteForCmd).join(' ')
    return { file: commandLine, args: [], useShell: true }
  }

  return { file: windowsResolved, args, useShell: false }
}

class FoolCodeSession extends EventEmitter {
  constructor(options) {
    super()
    this.options = options || {}
    this.child = null
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.pendingPermissions = new Map()
    this.sessionId = null
    this.model = null
    this.permissionMode = this.options.permissionMode || 'default'
    this.startedAt = 0
    this.disposed = false
    this.initializeRequestId = null
    this.pendingModeChanges = new Map()
    this.pendingModelChanges = new Map()
  }

  /**
   * Ask the CLI for its slash commands and agents over the SDK control
   * protocol. This does not call the model; the response populates the slash
   * menu before the first user message.
   */
  requestInitialize() {
    if (this.initializeRequestId) return this.initializeRequestId
    const requestId = randomUUID()
    this.initializeRequestId = requestId
    this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'initialize' },
    })
    return requestId
  }

  start() {
    if (this.child) return
    const bundlePath = this.options.bundlePath
    if (!bundlePath) {
      throw new Error(
        'FoolCode CLI is not configured (the bundled CLI path is missing).',
      )
    }
    // Self-contained bundle shipped inside the VSIX: no source checkout and
    // no node_modules required. The bundle already contains compat/preload.ts.
    if (!fs.existsSync(bundlePath)) {
      throw new Error(`Bundled FoolCode CLI not found: ${bundlePath}`)
    }
    const cwd = this.options.cwd || process.cwd()
    const args = [bundlePath]

    const envFile = this.options.envFile
    const env = {
      ...process.env,
      ...(envFile ? readEnvFile(envFile) : {}),
      ...(this.options.env || {}),
    }
    // A null value removes a variable that an env file or the process
    // environment brought in. The extension uses it so a credential meant for
    // one vendor is never sent to another one.
    for (const [key, value] of Object.entries(env)) {
      if (value === null || value === undefined) delete env[key]
    }
    // Do not force FOOL_CODE_PROVIDER_MANAGED_BY_HOST. When it is unset,
    // ~/.fool/settings.json can supply model routing through its "env" block.
    // A project .env can opt into host-managed routing by setting the flag
    // itself; that makes the CLI ignore provider keys from settings.json.
    env.FORCE_COLOR = '0'
    env.NO_COLOR = '1'
    // Print/SDK sessions only checkpoint file history when this flag is set.
    // The extension uses those snapshots to reject individual file changes;
    // respect an explicit opt-out from the user's environment.
    if (env.FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING === undefined) {
      env.FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING = '1'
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
      // Allow switching to bypassPermissions at runtime. This only makes the
      // mode available; it does not enable it unless the user selects it.
      '--allow-dangerously-skip-permissions',
    )
    if (this.permissionMode && this.permissionMode !== 'default') {
      args.push('--permission-mode', this.permissionMode)
    }
    if (this.options.model) {
      // Start on a specific model. The CLI also accepts it through
      // ANTHROPIC_MODEL, but the flag is explicit about the session's model.
      args.push('--model', this.options.model)
    }
    if (this.options.mcpConfig) {
      args.push('--mcp-config', this.options.mcpConfig)
    }
    if (this.options.appendSystemPrompt) {
      args.push('--append-system-prompt', this.options.appendSystemPrompt)
    }
    if (this.options.resume) {
      // In print mode the CLI accepts either a session UUID or a .jsonl path.
      // The extension passes the path so resume also works when the transcript
      // lives outside the current project directory.
      args.push('--resume', this.options.resume)
    }
    if (Array.isArray(this.options.extraArgs)) {
      args.push(...this.options.extraArgs)
    }

    this.startedAt = Date.now()
    const launch = resolveBunCommand(this.options.bunPath || 'bun', args)
    const child = spawn(launch.file, launch.args, {
      cwd,
      env,
      windowsHide: true,
      shell: launch.useShell,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child

    let exited = false
    const finalize = (code, signal) => {
      if (exited) return
      exited = true
      this.child = null
      this.emit('exit', {
        code,
        signal,
        durationMs: Date.now() - this.startedAt,
      })
    }

    child.on('spawn', () => {
      this.emit('started', {
        pid: child.pid,
        args,
        file: launch.file,
        bundlePath,
      })
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => this.onStdout(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => this.onStderr(chunk))
    child.on('error', error => {
      this.emit('error', error)
      // ENOENT and friends never produce an 'exit' event; unblock close().
      if (child.pid === undefined) finalize(null, null)
    })
    child.on('exit', (code, signal) => finalize(code, signal))
  }

  onStdout(chunk) {
    this.stdoutBuffer += chunk
    let newline
    while ((newline = this.stdoutBuffer.indexOf('\n')) >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '')
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (!line.trim()) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        this.emit('stderr', `[non-JSON stdout] ${line}\n`)
        continue
      }
      this.onMessage(message)
    }
  }

  onMessage(message) {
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

    if (message.type === 'control_response' && message.response) {
      const requestedMode = this.pendingModeChanges.get(
        message.response.request_id,
      )
      if (requestedMode) {
        this.pendingModeChanges.delete(message.response.request_id)
        if (message.response.subtype === 'success') {
          this.emit('permissionModeChanged', { mode: requestedMode })
        } else {
          this.emit('permissionModeError', {
            mode: requestedMode,
            error: message.response.error || 'Unknown error',
          })
        }
      }

      const requestedModel = this.pendingModelChanges.get(
        message.response.request_id,
      )
      if (requestedModel) {
        this.pendingModelChanges.delete(message.response.request_id)
        if (message.response.subtype === 'success') {
          this.emit('modelChanged', { model: requestedModel })
        } else {
          this.emit('modelError', {
            model: requestedModel,
            error: message.response.error || 'Unknown error',
          })
        }
      }

      if (
        this.initializeRequestId &&
        message.response.request_id === this.initializeRequestId
      ) {
        if (
          message.response.subtype === 'success' &&
          message.response.response
        ) {
          this.emit('commands', message.response.response)
        } else {
          this.emit('commands', { commands: [], agents: [] })
        }
      }
    }

    this.emit('message', message)
  }

  onStderr(chunk) {
    this.stderrBuffer += chunk
    let newline
    while ((newline = this.stderrBuffer.indexOf('\n')) >= 0) {
      const line = this.stderrBuffer.slice(0, newline + 1)
      this.stderrBuffer = this.stderrBuffer.slice(newline + 1)
      this.emit('stderr', line)
    }
  }

  write(message) {
    const child = this.child
    if (!child || !child.stdin || child.stdin.destroyed) return false
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
      return true
    } catch {
      return false
    }
  }

  sendUserMessage(content) {
    return this.write({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
    })
  }

  sendUserText(text) {
    return this.sendUserMessage([{ type: 'text', text }])
  }

  respondPermission(requestId, decision, message, answers) {
    const request = this.pendingPermissions.get(requestId)
    if (!request) return false
    this.pendingPermissions.delete(requestId)

    const toolUseID = request.tool_use_id
    let response
    if (decision === 'allow' || decision === 'always') {
      let updatedInput =
        request.input && typeof request.input === 'object'
          ? request.input
          : {}
      // AskUserQuestion collects its result from `input.answers`; merge the
      // host-collected answers into the original questions object.
      if (
        answers &&
        typeof answers === 'object' &&
        !Array.isArray(answers) &&
        Object.keys(answers).length > 0
      ) {
        updatedInput = { ...updatedInput, answers }
      }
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

  respondControlError(requestId, message) {
    return this.write({
      type: 'control_response',
      response: {
        subtype: 'error',
        request_id: requestId,
        error: message || 'Unsupported control request',
      },
    })
  }

  setPermissionMode(mode) {
    this.permissionMode = mode
    const requestId = randomUUID()
    this.pendingModeChanges.set(requestId, mode)
    return this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_permission_mode', mode },
    })
  }

  /**
   * Switch the model of the running session.
   *
   * The CLI keeps the override until the process ends, so the conversation and
   * its context survive the switch. Only the main loop model changes; the
   * background "small fast" model still comes from the environment the
   * process was started with.
   */
  setModel(model) {
    const value = String(model || '').trim()
    if (!value) return false
    const requestId = randomUUID()
    this.pendingModelChanges.set(requestId, value)
    return this.write({
      type: 'control_request',
      request_id: requestId,
      request: { subtype: 'set_model', model: value },
    })
  }

  interrupt() {
    return this.write({
      type: 'control_request',
      request_id: randomUUID(),
      request: { subtype: 'interrupt' },
    })
  }

  /**
   * Last-resort stop used when the CLI does not acknowledge an interrupt.
   * Kills the process tree and cancels pending permission prompts; the normal
   * `exit` event finalizes the session.
   */
  forceStop() {
    const child = this.child
    if (!child) return false
    for (const requestId of this.pendingPermissions.keys()) {
      this.emit('permissionCancelled', { requestId })
    }
    this.pendingPermissions.clear()
    try {
      child.stdin.destroy()
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && child.pid) {
      try {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
        })
      } catch {
        // ignore
      }
    } else {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
    }
    return true
  }

  async close() {
    const child = this.child
    if (!child) return
    this.disposed = true
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    const killTimer = setTimeout(() => {
      if (!this.child) return
      if (process.platform === 'win32') {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
          })
        } catch {
          // ignore
        }
      } else {
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
      }
    }, 1500)
    await new Promise(resolve => {
      if (!this.child) {
        clearTimeout(killTimer)
        resolve()
        return
      }
      const hardTimeout = setTimeout(() => {
        clearTimeout(killTimer)
        resolve()
      }, 5000)
      child.once('exit', () => {
        clearTimeout(killTimer)
        clearTimeout(hardTimeout)
        resolve()
      })
    })
  }
}

module.exports = {
  FoolCodeSession,
  parseDotEnv,
  readEnvFile,
}
