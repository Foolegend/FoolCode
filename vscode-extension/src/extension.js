'use strict'

const vscode = require('vscode')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { FoolCodeSession } = require('./foolcodeSession')
const { IdeServer } = require('./ideServer')
const { VSCodeIdeHost } = require('./vscodeIdeHost')
const { getChatHtml } = require('./webviewHtml')
const { ensureModelSettings } = require('./modelSettings')
const {
  listSessions,
  findSession,
  deleteSession,
  loadTranscriptItems,
} = require('./sessionHistory')
const {
  trackPendingToolUses,
  commitToolResults,
  trackTranscriptItems,
  summarizeChanges,
} = require('./changeTracker')
const { restoreFiles, readBackupContent } = require('./fileRestore')
const {
  samePath,
  baselineKey,
  resolveBaseline,
  clearAcceptedHunksFor,
} = require('./reviewBaseline')
const {
  splitLines,
  computeHunks,
  hunkSignature,
  revertHunk,
} = require('./lineDiff')

const VIEW_ID = 'foolcode.chatView'
const OUTPUT_CHANNEL = 'FoolCode'
const HISTORY_LIMIT = 400
const MAX_IMAGES = 5
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

function normalizeImages(images) {
  if (!Array.isArray(images)) return []
  const normalized = []
  for (const image of images) {
    if (normalized.length >= MAX_IMAGES) break
    if (!image || typeof image !== 'object') continue
    const mediaType = String(image.mediaType || '')
    const data = typeof image.data === 'string' ? image.data : ''
    if (!ALLOWED_IMAGE_TYPES.has(mediaType) || data.length === 0) continue
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) continue
    const padding = (data.match(/=+$/) || [''])[0].length
    const bytes = Math.floor(((data.length - padding) * 3) / 4)
    if (bytes > MAX_IMAGE_BYTES) continue
    normalized.push({
      mediaType,
      data,
      name:
        typeof image.name === 'string' && image.name
          ? image.name
          : 'pasted-image',
    })
  }
  return normalized
}

function isFoolCodeRepo(dir) {
  try {
    return (
      fs.existsSync(path.join(dir, 'compat', 'preload.ts')) &&
      fs.existsSync(path.join(dir, 'src', 'entrypoints', 'cli.tsx'))
    )
  } catch {
    return false
  }
}

function climbToRepo(start) {
  if (!start) return undefined
  let dir = path.resolve(start)
  for (let i = 0; i < 8; i += 1) {
    if (isFoolCodeRepo(dir)) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return undefined
}

function readConfig() {
  const config = vscode.workspace.getConfiguration('foolcode')
  return {
    repoPath: String(config.get('repoPath') || '').trim(),
    workingDirectory: String(config.get('workingDirectory') || '').trim(),
    bunPath: String(config.get('bunPath') || 'bun').trim() || 'bun',
    permissionMode: String(config.get('permissionMode') || 'default'),
    envFile: String(config.get('envFile') || '').trim(),
    extraArgs: Array.isArray(config.get('extraArgs')) ? config.get('extraArgs') : [],
    includeSelection: config.get('includeSelection') !== false,
    showEditDiff: config.get('showEditDiff') !== false,
    registerAsIde: config.get('registerAsIde') !== false,
    preferredLocation: String(
      config.get('preferredLocation') || 'secondarySidebar',
    ),
    cliSource: String(config.get('cliSource') || 'auto'),
  }
}

function bundledCliPath(context) {
  return path.join(context.extensionUri.fsPath, 'bundled', 'foolcode.js')
}

function resolveCliSource(context, config) {
  const bundlePath = bundledCliPath(context)
  const hasBundle = fs.existsSync(bundlePath)
  const repoPath = findRepoPath(config)

  if (config.cliSource === 'bundled') {
    return hasBundle ? { mode: 'bundled', bundlePath } : undefined
  }
  if (config.cliSource === 'checkout') {
    return repoPath ? { mode: 'checkout', repoPath } : undefined
  }
  // auto: prefer a local checkout (picks up source edits), otherwise the
  // self-contained bundle shipped inside the VSIX.
  if (repoPath) return { mode: 'checkout', repoPath }
  if (hasBundle) return { mode: 'bundled', bundlePath }
  return undefined
}

function pickCwd(config, source) {
  if (config.workingDirectory) return config.workingDirectory
  const folders = vscode.workspace.workspaceFolders
  if (folders && folders.length > 0) return folders[0].uri.fsPath
  return (source && source.repoPath) || os.homedir()
}

function configHomePath() {
  return process.env.FOOL_CONFIG_DIR || path.join(os.homedir(), '.fool')
}

function formatRelativeTime(time) {
  const delta = Date.now() - time
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (!Number.isFinite(delta) || delta < minute) return '刚刚'
  if (delta < hour) return `${Math.floor(delta / minute)} 分钟前`
  if (delta < day) return `${Math.floor(delta / hour)} 小时前`
  if (delta < 30 * day) return `${Math.floor(delta / day)} 天前`
  return new Date(time).toLocaleDateString()
}

function shorten(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function restoreFailureText(result) {
  switch (result && result.reason) {
    case 'no-snapshot':
      return '该会话没有此文件的检查点（需要新会话启用文件检查点）'
    case 'restore-failed':
      return `恢复失败: ${result.error}`
    case 'delete-failed':
      return `删除失败: ${result.error}`
    case 'invalid-arguments':
      return '参数无效'
    default:
      return (result && (result.error || result.reason)) || '未知错误'
  }
}

function resolveEnvFile(config, source, cwd) {
  if (config.envFile) return config.envFile
  const candidates = []
  if (source && source.repoPath) {
    candidates.push(path.join(source.repoPath, '.env'))
  }
  if (cwd) candidates.push(path.join(cwd, '.env'))
  for (const folder of vscode.workspace.workspaceFolders || []) {
    candidates.push(path.join(folder.uri.fsPath, '.env'))
  }
  candidates.push(path.join(os.homedir(), '.fool', '.env'))
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      // keep looking
    }
  }
  return candidates[0]
}

/** .env files the extension may load, used to decide whether to seed config. */
function modelEnvCandidates(config) {
  const candidates = []
  if (config.envFile) candidates.push(config.envFile)

  const repoPath = findRepoPath(config)
  if (repoPath) candidates.push(path.join(repoPath, '.env'))

  const cwd = pickCwd(config, repoPath ? { repoPath } : undefined)
  if (cwd) candidates.push(path.join(cwd, '.env'))

  for (const folder of vscode.workspace.workspaceFolders || []) {
    candidates.push(path.join(folder.uri.fsPath, '.env'))
  }

  const configHome =
    process.env.FOOL_CONFIG_DIR || path.join(os.homedir(), '.fool')
  candidates.push(path.join(configHome, '.env'))

  return [...new Set(candidates)]
}

const IDE_SYSTEM_PROMPT = [
  'You are running inside the FoolCode VS Code extension.',
  'An MCP server named "ide" exposes VS Code capabilities:',
  '- mcp__ide__getDiagnostics({ uri? }) returns language diagnostics for the workspace as JSON.',
  'Use mcp__ide__getDiagnostics after changing code to catch type, lint, and compile errors.',
].join(' ')

function findRepoPath(config) {
  const folders = (vscode.workspace.workspaceFolders || []).map(folder =>
    folder.uri.fsPath,
  )
  const candidates = []
  if (config.repoPath) candidates.push(config.repoPath)
  if (config.workingDirectory) candidates.push(config.workingDirectory)
  candidates.push(...folders)
  const active = vscode.window.activeTextEditor
  if (active && active.document.uri.scheme === 'file') {
    candidates.push(path.dirname(active.document.uri.fsPath))
  }
  for (const candidate of candidates) {
    const repo = climbToRepo(candidate)
    if (repo) return repo
  }
  return undefined
}

class ChatViewProvider {
  constructor(context, output) {
    this.context = context
    this.output = output
    this.surfaces = new Set()
    this.panel = undefined
    this.session = undefined
    this.sessionId = undefined
    this.resumeTarget = undefined
    this.status = 'idle'
    this.history = []
    this.changes = new Map()
    this.pendingToolUses = new Map()
    this.acceptedHunks = new Set()
    this.acceptedBaselines = new Map()
    this.snapshotCache = new Map()
    this.changeLensEmitter = new vscode.EventEmitter()
    this.changeLensEvent = this.changeLensEmitter.event
    this.codeLensPrompted = false
    this.stderrTail = []
    this.disposed = false
    this.ideServer = undefined
    this.ideHost = undefined
    this.ideReady = Promise.resolve()
    this.previewedToolIds = new Set()
    this.commandsPayload = null
    this.interruptTimer = null
    this.forcingStop = false
    this.sessionPromise = null
    this.sessionSwitch = null
    this.sessionEpoch = 0
    this.activePermissionMode = undefined
  }

  setIdeServer(ideServer, ideHost) {
    this.ideServer = ideServer
    this.ideHost = ideHost
  }

  resolveWebviewView(webviewView) {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    }
    webviewView.webview.html = getChatHtml(
      webviewView.webview,
      this.context.extensionUri,
    )
    const remove = this.attachWebview(webviewView.webview)
    webviewView.onDidDispose(remove)
  }

  attachWebview(webview) {
    const surface = {
      post: message => {
        try {
          void webview.postMessage(message)
        } catch {
          // surface disposed
        }
      },
    }
    this.surfaces.add(surface)
    const listener = webview.onDidReceiveMessage(message => {
      if (message && message.type === 'ready') {
        this.sendInitialState(surface)
      } else {
        this.onWebviewMessage(message)
      }
    })
    return () => {
      this.surfaces.delete(surface)
      listener.dispose()
    }
  }

  sendInitialState(surface) {
    surface.post({ type: 'config', config: this.configPayload() })
    surface.post({ type: 'replay', items: this.history })
    surface.post({
      type: 'changes',
      files: summarizeChanges(this.changes),
    })
    if (this.commandsPayload) {
      surface.post({ type: 'commands', ...this.commandsPayload })
    }
    surface.post({ type: 'status', status: this.status })
  }

  post(message, replayable = true) {
    if (this.disposed) return
    for (const surface of this.surfaces) {
      surface.post(message)
    }
    if (replayable) {
      this.history.push(message)
      if (this.history.length > HISTORY_LIMIT) {
        this.history.splice(0, this.history.length - HISTORY_LIMIT)
      }
    }
  }

  postStatus(status, detail) {
    this.status = status
    this.post({ type: 'status', status, detail }, false)
  }

  postError(message) {
    this.post({ type: 'error', message })
    this.output.appendLine(`[error] ${message}`)
  }

  configPayload() {
    const config = readConfig()
    const source = resolveCliSource(this.context, config)
    return {
      repoPath: source && source.repoPath,
      bundlePath: source && source.bundlePath,
      cliSource: source ? source.mode : 'none',
      cliAvailable: Boolean(source),
      cwd: source ? pickCwd(config, source) : undefined,
      bunPath: config.bunPath,
      permissionMode: config.permissionMode,
    }
  }

  postConfig() {
    this.post({ type: 'config', config: this.configPayload() }, false)
  }

  onWebviewMessage(message) {
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'send':
        this.handleSend(message.text, message.images)
        break
      case 'openTab':
        this.openChatTab()
        break
      case 'loadCommands':
        void this.ensureSession().then(session => {
          if (session) session.requestInitialize()
        })
        break
      case 'permissionDecision':
        this.handlePermissionDecision(message)
        break
      case 'interrupt':
        this.handleInterrupt()
        break
      case 'newSession':
        this.newSession()
        break
      case 'showSessions':
        void this.showSessionPicker()
        break
      case 'deleteSessionPicker':
        void this.showDeleteSessionPicker()
        break
      case 'setPermissionMode':
        this.handleSetPermissionMode(message.mode)
        break
      case 'openFile':
        this.handleOpenFile(message)
        break
      case 'openExternal':
        this.handleOpenExternal(message.url)
        break
      case 'openEditDiff':
        if (this.ideHost) {
          void this.ideHost.openPreviewDiff(message.input).catch(error =>
            this.output.appendLine(`Diff preview failed: ${error}`),
          )
        }
        break
      case 'openChangeDiff':
        this.maybeOfferCodeLens()
        if (this.ideHost) {
          const target = message.path
          void this.ideHost
            .openWorkingTreeDiff(target, () => {
              const base = this.diffBase(target)
              return base ? base.content : undefined
            })
            .catch(error =>
              this.output.appendLine(`Diff open failed: ${error}`),
            )
        }
        break
      case 'acceptChange':
        this.acceptChange(message.path)
        break
      case 'acceptAllChanges':
        this.acceptAllChanges()
        break
      case 'rejectChange':
        void this.rejectChanges([message.path])
        break
      case 'rejectAllChanges':
        void this.rejectChanges([...this.changes.keys()])
        break
      case 'selectRepo':
        this.handleSelectRepo()
        break
      case 'revealChat':
        void this.revealDefault()
        break
      case 'openSettings':
        vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:foolcode-local.foolcode-vscode',
        )
        break
      default:
        break
    }
  }

  async handleSend(text, images) {
    const userText = typeof text === 'string' ? text.trim() : ''
    const imageList = normalizeImages(images)
    if (!userText && imageList.length === 0) return

    const session = await this.ensureSession()
    if (!session) {
      this.postStatus('idle')
      return
    }

    const selection = readConfig().includeSelection
      ? this.selectionContext()
      : ''
    const promptText = selection ? `${selection}\n\n${userText}` : userText

    const content = []
    if (promptText) {
      content.push({ type: 'text', text: promptText })
    }
    for (const image of imageList) {
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: image.mediaType,
          data: image.data,
        },
      })
    }

    this.post({ type: 'userMessage', text: userText, images: imageList })
    this.postStatus('working')
    const written = session.sendUserMessage(content)
    if (!written) {
      this.postError('FoolCode process is not ready. Try restarting the session.')
      this.postStatus('idle')
    }
  }

  selectionContext() {
    const editor = vscode.window.activeTextEditor
    if (!editor || editor.selection.isEmpty) return ''
    const text = editor.document.getText(editor.selection)
    if (!text.trim()) return ''
    const file = editor.document.uri.fsPath
    const start = editor.selection.start.line + 1
    const end = editor.selection.end.line + 1
    const language = editor.document.languageId || 'text'
    return [
      `<vscode_selection file="${file}" lines="${start}-${end}" language="${language}">`,
      '```' + language,
      text,
      '```',
      '</vscode_selection>',
    ].join('\n')
  }

  ensureSession() {
    if (this.sessionSwitch) {
      // A previous process is still shutting down; wait so a resumed or new
      // session cannot start while the old one still owns the transcript.
      return this.sessionSwitch.catch(() => {}).then(() => {
        this.sessionSwitch = null
        return this.ensureSession()
      })
    }
    if (this.session) return Promise.resolve(this.session)
    if (!this.sessionPromise) {
      let promise
      promise = this.createSession().finally(() => {
        if (this.sessionPromise === promise) this.sessionPromise = null
      })
      this.sessionPromise = promise
    }
    return this.sessionPromise
  }

  async createSession() {
    const epoch = this.sessionEpoch

    await this.ideReady.catch(() => {})

    if (epoch !== this.sessionEpoch || this.disposed) return undefined

    const config = readConfig()
    const source = resolveCliSource(this.context, config)
    if (!source) {
      this.postError(
        'FoolCode CLI not found. Reinstall the extension (its bundled CLI is missing) or set "foolcode.repoPath" to a checkout containing compat/preload.ts and src/entrypoints/cli.tsx.',
      )
      this.postConfig()
      this.postStatus('idle')
      return undefined
    }

    const cwd = pickCwd(config, source)
    const envFile = resolveEnvFile(config, source, cwd)
    const ideAvailable = Boolean(this.ideServer && this.ideServer.port)
    this.post(
      {
        type: 'info',
        repoPath: source.repoPath,
        bundlePath: source.bundlePath,
        cliSource: source.mode,
        cwd,
        envFile,
      },
      false,
    )
    this.postStatus('starting')

    let session
    try {
      session = new FoolCodeSession({
        repoPath: source.repoPath,
        bundlePath: source.bundlePath,
        cwd,
        bunPath: config.bunPath,
        permissionMode: config.permissionMode,
        envFile,
        resume: this.resumeTarget,
        extraArgs: config.extraArgs,
        mcpConfig: ideAvailable
          ? JSON.stringify(this.ideServer.mcpConfig)
          : undefined,
        appendSystemPrompt: ideAvailable ? IDE_SYSTEM_PROMPT : undefined,
      })
      session.start()
      session.requestInitialize()
      // Safety net: never leave the UI stuck on "starting" if the CLI starts
      // but the initialize response is lost.
      setTimeout(() => {
        if (this.session === session && this.status === 'starting') {
          this.postStatus('idle')
        }
      }, 8000)
    } catch (error) {
      this.postError(error && error.message ? error.message : String(error))
      this.postStatus('idle')
      if (this.session === session) this.session = undefined
      return undefined
    }

    this.session = session
    this.stderrTail = []
    this.commandsPayload = null

    session.on('message', message => {
      if (this.session !== session) return
      this.handleCliMessage(message)
    })
    session.on('permissionModeChanged', ({ mode }) => {
      if (this.session !== session) return
      this.activePermissionMode = mode
      this.output.appendLine(`Permission mode set to ${mode}`)
    })
    session.on('permissionModeError', ({ mode, error }) => {
      if (this.session !== session) return
      this.output.appendLine(
        `Failed to switch permission mode to ${mode}: ${error}`,
      )
      this.post(
        {
          type: 'notice',
          text: `无法切换到 ${mode}：${error}`,
        },
        false,
      )
      const fallback = this.activePermissionMode || 'default'
      void vscode.workspace
        .getConfiguration('foolcode')
        .update('permissionMode', fallback, vscode.ConfigurationTarget.Global)
      this.postConfig()
    })
    session.on('commands', payload => {
      if (this.session !== session) return
      this.commandsPayload = {
        commands: Array.isArray(payload.commands) ? payload.commands : [],
        agents: Array.isArray(payload.agents) ? payload.agents : [],
      }
      this.post({ type: 'commands', ...this.commandsPayload }, false)
      // The slash menu may have pre-started the CLI. Once its command list is
      // available there is no active turn, so leave the "starting" state and
      // let the user send.
      if (this.status === 'starting') this.postStatus('idle')
    })
    session.on('permissionRequest', ({ requestId, request }) => {
      if (this.session !== session) return
      this.post({
        type: 'permissionRequest',
        requestId,
        toolName: request.tool_name,
        toolUseId: request.tool_use_id,
        input: request.input,
        suggestions: Array.isArray(request.permission_suggestions)
          ? request.permission_suggestions
          : [],
        description: request.description || '',
        title: request.title || '',
      })
    })
    session.on('permissionCancelled', ({ requestId }) => {
      if (this.session !== session) return
      this.post({ type: 'permissionCancelled', requestId })
    })
    session.on('controlRequest', message => {
      if (this.session !== session) return
      // We do not use hooks/elicitation from the extension yet; answer instead
      // of leaving the CLI waiting forever.
      session.respondControlError(
        message.request_id,
        `Unsupported control request: ${message.request && message.request.subtype}`,
      )
    })
    session.on('stderr', text => {
      if (this.session !== session) return
      this.output.append(text)
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) this.stderrTail.push(line)
      }
      if (this.stderrTail.length > 60) {
        this.stderrTail.splice(0, this.stderrTail.length - 60)
      }
    })
    session.on('error', error => {
      if (this.session !== session) return
      this.postError(
        `Failed to start FoolCode: ${error && error.message ? error.message : String(error)}`,
      )
      this.postStatus('idle')
    })
    session.on('exit', ({ code, signal }) => {
      if (this.session !== session) return
      if (this.interruptTimer) {
        clearTimeout(this.interruptTimer)
        this.interruptTimer = null
      }
      this.session = undefined
      this.pendingToolUses.clear()
      if (this.disposed) return
      const abnormal = !this.forcingStop && code !== 0 && signal !== 'SIGTERM'
      if (abnormal) {
        const tail = this.stderrTail.slice(-8).join('\n')
        this.postError(
          `FoolCode process exited (code ${code}${
            signal ? `, signal ${signal}` : ''
          }).${tail ? `\n\n${tail}` : ''}`,
        )
      }
      this.forcingStop = false
      this.postStatus('exited')
    })

    if (epoch !== this.sessionEpoch || this.disposed) {
      // The session was superseded (or the extension was disposed) while the
      // CLI was starting; do not resurrect it or clobber a newer session.
      void session.close()
      if (this.session === session) this.session = undefined
      return undefined
    }

    return session
  }

  handleCliMessage(message) {
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'control_request':
      case 'control_cancel_request':
      case 'control_response':
        return
      case 'system':
        if (message.subtype === 'init') {
          this.activePermissionMode =
            message.permissionMode || this.activePermissionMode
          if (message.session_id) this.sessionId = message.session_id
          this.post(
            {
              type: 'info',
              repoPath: this.configPayload().repoPath,
              cliSource: this.configPayload().cliSource,
              cwd: message.cwd,
              model: message.model,
              sessionId: message.session_id,
              permissionMode: message.permissionMode,
              tools: Array.isArray(message.tools) ? message.tools.length : undefined,
            },
            false,
          )
        } else if (message.subtype === 'status' && message.permissionMode) {
          this.activePermissionMode = message.permissionMode
        }
        this.post({ type: 'event', event: message })
        return
      case 'assistant':
        this.maybePreviewEdits(message)
        trackPendingToolUses(this.pendingToolUses, message)
        this.post({ type: 'event', event: message })
        return
      case 'result': {
        if (this.interruptTimer) {
          clearTimeout(this.interruptTimer)
          this.interruptTimer = null
        }
        this.forcingStop = false
        this.post({ type: 'event', event: message })
        this.postStatus('idle')
        return
      }
      default:
        if (message.type === 'user') {
          commitToolResults(this.changes, this.pendingToolUses, message)
          this.post(
            { type: 'changes', files: summarizeChanges(this.changes) },
            false,
          )
        }
        this.post({ type: 'event', event: message })
    }
  }

  maybePreviewEdits(message) {
    if (!this.ideHost || !readConfig().showEditDiff) return
    const content =
      message.message && Array.isArray(message.message.content)
        ? message.message.content
        : []
    for (const block of content) {
      if (!block || block.type !== 'tool_use') continue
      if (
        block.name !== 'Edit' &&
        block.name !== 'Write' &&
        block.name !== 'MultiEdit'
      ) {
        continue
      }
      if (this.previewedToolIds.has(block.id)) continue
      this.previewedToolIds.add(block.id)
      void this.ideHost
        .openPreviewDiff(block.input, block.id)
        .catch(error =>
          this.output.appendLine(`Diff preview failed: ${error}`),
        )
    }
  }

  handleInterrupt() {
    const session = this.session
    if (!session) return
    session.interrupt()
    if (this.status !== 'working' && this.status !== 'starting') return

    if (this.interruptTimer) clearTimeout(this.interruptTimer)
    this.interruptTimer = setTimeout(() => {
      this.interruptTimer = null
      if (this.session !== session) return
      if (this.status !== 'working' && this.status !== 'starting') return

      this.output.appendLine(
        'Interrupt was not acknowledged; force-stopping the FoolCode process.',
      )
      this.forcingStop = true
      this.post(
        {
          type: 'notice',
          text: 'FoolCode did not stop cleanly. The process was restarted; the next message starts a new session.',
        },
        false,
      )
      session.forceStop()
      setTimeout(() => {
        if (this.session === session) {
          this.session = undefined
          this.forcingStop = false
          this.postStatus('exited')
        }
      }, 2500)
    }, 3500)
  }

  handlePermissionDecision(message) {
    if (!this.session) return
    const requestId = String(message.requestId || '')
    const decision = String(message.decision || 'deny')
    const allowed =
      decision === 'allow' ||
      decision === 'always' ||
      decision === 'deny'
    if (!requestId || !allowed) return
    const answers =
      message.answers &&
      typeof message.answers === 'object' &&
      !Array.isArray(message.answers)
        ? message.answers
        : undefined
    const ok = this.session.respondPermission(
      requestId,
      decision,
      message.message,
      answers,
    )
    if (decision === 'deny' && this.ideHost && message.toolUseId) {
      this.ideHost.closePreviewForTool(String(message.toolUseId))
    }
    if (ok) {
      this.post({
        type: 'permissionResolved',
        requestId,
        decision,
      })
    }
  }

  async handleSetPermissionMode(mode) {
    const allowed = [
      'default',
      'acceptEdits',
      'plan',
      'bypassPermissions',
    ]
    if (!allowed.includes(mode)) return
    try {
      await vscode.workspace
        .getConfiguration('foolcode')
        .update('permissionMode', mode, vscode.ConfigurationTarget.Global)
    } catch (error) {
      this.output.appendLine(`Failed to save permission mode: ${error}`)
    }
    if (this.session) this.session.setPermissionMode(mode)
    this.postConfig()
  }

  async handleOpenFile(message) {
    const requested = String(message.path || '')
    if (!requested) return
    const config = readConfig()
    const source = resolveCliSource(this.context, config)
    const base = pickCwd(config, source)
    const absolute = path.isAbsolute(requested)
      ? requested
      : path.resolve(base || '', requested)
    try {
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(absolute),
      )
      const line = Number.isFinite(message.line) ? Math.max(0, message.line - 1) : 0
      const selection = new vscode.Range(line, 0, line, 0)
      await vscode.window.showTextDocument(document, {
        preview: true,
        selection,
      })
    } catch (error) {
      this.output.appendLine(`Failed to open ${absolute}: ${error}`)
      vscode.window.showErrorMessage(`FoolCode: could not open ${absolute}`)
    }
  }

  async handleOpenExternal(url) {
    if (typeof url !== 'string') return
    if (!/^https?:\/\//i.test(url)) return
    await vscode.env.openExternal(vscode.Uri.parse(url))
  }

  async handleSelectRepo() {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Use as FoolCode repository',
    })
    if (!picked || picked.length === 0) return
    const folder = picked[0].fsPath
    if (!isFoolCodeRepo(folder)) {
      vscode.window.showErrorMessage(
        'That folder does not look like a FoolCode checkout (compat/preload.ts and src/entrypoints/cli.tsx were not found).',
      )
      return
    }
    await vscode.workspace
      .getConfiguration('foolcode')
      .update('repoPath', folder, vscode.ConfigurationTarget.Global)
    this.postConfig()
  }

  openChatTab() {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside)
      return
    }
    const panel = vscode.window.createWebviewPanel(
      'foolcode.chatPanel',
      'Chat',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      {
        enableScripts: true,
        localResourceRoots: [this.context.extensionUri],
        retainContextWhenHidden: true,
      },
    )
    panel.iconPath = vscode.Uri.joinPath(
      this.context.extensionUri,
      'media',
      'icon.svg',
    )
    panel.webview.html = getChatHtml(panel.webview, this.context.extensionUri)
    const remove = this.attachWebview(panel.webview)
    panel.onDidDispose(() => {
      this.panel = undefined
      remove()
    })
    this.panel = panel
  }

  async revealDefault() {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside)
      return
    }
    if (readConfig().preferredLocation === 'tab') {
      this.openChatTab()
      return
    }
    try {
      await vscode.commands.executeCommand('foolcode.chatView.focus')
    } catch {
      // ignore
    }
  }

  /** Stop the current CLI process so the next message starts a fresh one. */
  resetSessionState() {
    this.sessionEpoch += 1
    this.sessionPromise = null
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer)
      this.interruptTimer = null
    }
    this.forcingStop = false
    const closing = this.session
      ? this.session.close().catch(() => {})
      : Promise.resolve()
    this.session = undefined
    this.stderrTail = []
    this.pendingToolUses = new Map()
    this.previewedToolIds.clear()
    this.commandsPayload = null
    return closing
  }

  newSession() {
    this.sessionId = undefined
    this.resumeTarget = undefined
    this.sessionSwitch = this.resetSessionState()
    this.history = []
    this.changes = new Map()
    this.clearReviewState()
    this.post({ type: 'reset' }, false)
    this.post({ type: 'changes', files: [] }, false)
    this.postConfig()
    this.postStatus('idle')
  }

  fireChangeLenses() {
    this.changeLensEmitter.fire()
  }

  clearReviewState() {
    this.acceptedHunks.clear()
    this.acceptedBaselines.clear()
    this.snapshotCache.clear()
    this.fireChangeLenses()
  }

  postChanges() {
    this.post(
      { type: 'changes', files: summarizeChanges(this.changes) },
      false,
    )
    this.fireChangeLenses()
  }

  /**
   * The content a file's review diff is measured against.
   *
   * Priority: the content the file was accepted at, then the session's first
   * checkpoint (the agent's own changes). Undefined means "no baseline" and
   * the caller falls back to git HEAD.
   *
   * `existed` is false when the file was not there at the baseline, so
   * reverting to the baseline should delete it instead of restoring it.
   */
  diffBase(filePath) {
    const absolute = this.changeAbsolutePath(filePath, this.sessionCwd())
    return resolveBaseline({
      accepted: this.acceptedBaselines.get(baselineKey(absolute)),
      snapshot: this.changeSnapshot(absolute),
    })
  }

  /**
   * Remember a file's current content as its baseline. The file then shows no
   * differences, and later edits to it are measured against what was accepted
   * rather than against the start of the session.
   */
  acceptFileBaseline(key) {
    const absolute = this.changeAbsolutePath(key, this.sessionCwd())
    try {
      this.acceptedBaselines.set(
        baselineKey(absolute),
        fs.readFileSync(absolute, 'utf8'),
      )
    } catch {
      this.acceptedBaselines.delete(baselineKey(absolute))
    }
    this.clearAcceptedHunksFor(absolute)
  }

  /** Drop the per-hunk acceptances recorded for one file. */
  clearAcceptedHunksFor(absolute) {
    clearAcceptedHunksFor(this.acceptedHunks, absolute)
  }

  acceptChange(path) {
    if (typeof path !== 'string' || !path) return
    const key = this.findChangeKey(path) || path
    if (!this.changes.has(key)) return
    this.acceptFileBaseline(key)
    this.changes.delete(key)
    this.refreshOpenDiff(key)
    this.postChanges()
  }

  acceptAllChanges() {
    if (this.changes.size === 0) return
    for (const key of [...this.changes.keys()]) {
      this.acceptFileBaseline(key)
      this.refreshOpenDiff(key)
    }
    this.changes.clear()
    this.postChanges()
  }

  /**
   * Re-read an open diff so it shows the file's current baseline.
   *
   * Without this the diff keeps the snapshot it was opened with, so an
   * accepted file would still be shown as changed.
   */
  refreshOpenDiff(key) {
    if (!this.ideHost) return
    this.ideHost.refreshBaseline(this.changeAbsolutePath(key, this.sessionCwd()))
  }

  /** Absolute path for a change key (tool inputs may be relative). */
  changeAbsolutePath(filePath, cwd) {
    return path.isAbsolute(filePath)
      ? path.normalize(filePath)
      : path.resolve(cwd || this.sessionCwd(), filePath)
  }

  /** The key in `this.changes` matching an absolute path, if tracked. */
  findChangeKey(absolutePath) {
    const cwd = this.sessionCwd()
    for (const key of this.changes.keys()) {
      if (samePath(this.changeAbsolutePath(key, cwd), absolutePath)) {
        return key
      }
    }
    return undefined
  }

  /** Pre-edit content for a file, from the session's first checkpoint. */
  changeSnapshot(absolutePath) {
    const transcript = this.currentTranscriptPath()
    if (!transcript) return undefined
    const key = `${transcript}|${absolutePath}`
    const cached = this.snapshotCache.get(key)
    // Cache hits forever; cache misses briefly so a snapshot that is still
    // being flushed gets picked up on the next CodeLens refresh.
    if (cached && (cached.found || Date.now() - cached.checkedAt < 2000)) {
      return cached
    }
    const result = readBackupContent({
      configHome: configHomePath(),
      transcriptPath: transcript,
      cwd: this.sessionCwd(),
      filePath: absolutePath,
    })
    const entry = { ...result, checkedAt: Date.now() }
    this.snapshotCache.set(key, entry)
    return entry
  }

  /** Offer to enable CodeLens in diff editors the first time a diff is opened. */
  maybeOfferCodeLens() {
    if (this.codeLensPrompted) return
    const config = vscode.workspace.getConfiguration('diffEditor')
    if (config.get('codeLens') === true) return
    this.codeLensPrompted = true
    void vscode.window
      .showInformationMessage(
        'FoolCode: 在 diff 编辑器中显示逐行 Accept/Reject 需要启用 diffEditor.codeLens。',
        '启用',
      )
      .then(choice => {
        if (choice !== '启用') return
        void config
          .update('codeLens', true, vscode.ConfigurationTarget.Global)
          .then(undefined, error =>
            this.output.appendLine(
              `Could not enable diffEditor.codeLens: ${error}`,
            ),
          )
      })
  }

  provideChangeLenses(document) {
    if (!document || document.uri.scheme !== 'file') return []
    if (this.changes.size === 0) return []

    const absolute = path.normalize(document.uri.fsPath)
    if (!this.findChangeKey(absolute)) return []

    const base = this.diffBase(absolute)
    if (!base) return []

    const beforeText = base.content
    const afterText = document.getText()
    if (beforeText === afterText) return []

    const beforeLines = splitLines(beforeText)
    const afterLines = afterText.split(/\r?\n/)
    const hunks = computeHunks(beforeText, afterText)
    const lenses = []
    for (const hunk of hunks) {
      const signature = hunkSignature(hunk, beforeLines, afterLines)
      if (this.acceptedHunks.has(`${absolute}:${signature}`)) continue
      const line = Math.max(0, Math.min(hunk.newStart, document.lineCount - 1))
      const range = new vscode.Range(line, 0, line, 0)
      lenses.push(
        new vscode.CodeLens(range, {
          title: '✓ Accept change',
          command: 'foolcode.acceptHunk',
          arguments: [absolute, signature],
        }),
        new vscode.CodeLens(range, {
          title: '✕ Reject change',
          command: 'foolcode.rejectHunk',
          arguments: [absolute, signature],
        }),
      )
    }
    return lenses
  }

  acceptHunk(filePath, signature) {
    const absolute = path.normalize(filePath)
    this.acceptedHunks.add(`${absolute}:${signature}`)
    this.fireChangeLenses()
  }

  async rejectHunk(filePath, signature) {
    const absolute = path.normalize(filePath)
    const key = this.findChangeKey(absolute)
    if (!key) return

    const base = this.diffBase(absolute)
    if (!base) {
      void vscode.window.showWarningMessage(
        'FoolCode: 该文件没有可用的修改前快照，无法单独撤销这一处。',
      )
      return
    }

    let document
    try {
      document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(absolute),
      )
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 无法打开 ${absolute}: ${error && error.message ? error.message : error}`,
      )
      return
    }

    const beforeText = base.content
    const afterText = document.getText()
    const beforeLines = splitLines(beforeText)
    const afterLines = afterText.split(/\r?\n/)
    const hunks = computeHunks(beforeText, afterText)
    const hunk = hunks.find(
      item => hunkSignature(item, beforeLines, afterLines) === signature,
    )
    if (!hunk) {
      void vscode.window.showInformationMessage(
        'FoolCode: 文件内容已变化，请重新查看后重试。',
      )
      this.fireChangeLenses()
      return
    }

    const reverted = revertHunk(afterLines, beforeLines, hunk)
    const eol =
      document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
    const newText = reverted.join(eol)

    try {
      if (!base.existed && newText === '') {
        const edit = new vscode.WorkspaceEdit()
        edit.deleteFile(document.uri, { ignoreIfNotExists: true })
        await vscode.workspace.applyEdit(edit)
      } else {
        const edit = new vscode.WorkspaceEdit()
        const fullRange = new vscode.Range(
          document.positionAt(0),
          document.positionAt(afterText.length),
        )
        edit.replace(document.uri, fullRange, newText)
        if (!(await vscode.workspace.applyEdit(edit))) {
          throw new Error('applyEdit was rejected')
        }
        await document.save()
      }
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 撤销失败: ${error && error.message ? error.message : error}`,
      )
      return
    }

    let currentText = newText
    try {
      if (!document.isClosed) currentText = document.getText()
    } catch {
      // Keep the computed text if the document was closed.
    }
    const remaining = computeHunks(beforeText, currentText)
    if (remaining.length === 0) {
      this.changes.delete(key)
      this.clearAcceptedHunksFor(absolute)
    } else {
      const entry = this.changes.get(key)
      if (entry) {
        entry.added = remaining.reduce((sum, item) => sum + item.newLines, 0)
        entry.removed = remaining.reduce((sum, item) => sum + item.oldLines, 0)
      }
    }
    this.postChanges()
  }

  /** Transcript holding the current session's file-history checkpoints. */
  currentTranscriptPath() {
    if (
      this.resumeTarget &&
      this.resumeTarget.toLowerCase().endsWith('.jsonl') &&
      fs.existsSync(this.resumeTarget)
    ) {
      return this.resumeTarget
    }
    if (!this.sessionId) return undefined
    const info = findSession(
      configHomePath(),
      this.sessionCwd(),
      this.sessionId,
    )
    return info ? info.filePath : undefined
  }

  async rejectChanges(paths) {
    const unique = [
      ...new Set(
        (Array.isArray(paths) ? paths : []).filter(
          item => typeof item === 'string' && item,
        ),
      ),
    ]
    if (unique.length === 0) return

    const transcriptPath = this.currentTranscriptPath()
    if (!transcriptPath) {
      void vscode.window.showErrorMessage(
        'FoolCode: 找不到当前会话的转录文件，无法撤销修改。',
      )
      return
    }

    const preview = unique
      .slice(0, 10)
      .map(item => `· ${shorten(item, 72)}`)
      .join('\n')
    const more =
      unique.length > 10 ? `\n… 以及另外 ${unique.length - 10} 个` : ''
    const detail =
      unique.length === 1
        ? '将恢复到本次会话中该文件首次被修改前的内容；会话中新建的文件会被删除。'
        : `将恢复以下文件到本次会话首次修改前的内容，会话中新建的文件会被删除：\n${preview}${more}`

    const confirm = await vscode.window.showWarningMessage(
      unique.length === 1
        ? `撤销对「${shorten(unique[0], 72)}」的修改？`
        : `撤销 ${unique.length} 个文件的修改？`,
      { modal: true, detail },
      '撤销',
    )
    if (confirm !== '撤销') return

    const cwd = this.sessionCwd()
    const failures = []
    let restored = 0

    // Files that were accepted earlier go back to the content they were
    // accepted at; the rest go back to the session's first checkpoint.
    const accepted = []
    const pending = []
    for (const filePath of unique) {
      const absolute = this.changeAbsolutePath(filePath, cwd)
      if (this.acceptedBaselines.has(baselineKey(absolute))) {
        accepted.push(filePath)
      }
      else pending.push(filePath)
    }

    for (const filePath of accepted) {
      const absolute = this.changeAbsolutePath(filePath, cwd)
      const content = this.acceptedBaselines.get(baselineKey(absolute))
      try {
        fs.writeFileSync(absolute, content)
        this.clearAcceptedHunksFor(absolute)
        restored += 1
        this.changes.delete(filePath)
        this.output.appendLine(
          `Restored ${filePath} (accepted baseline)`,
        )
      } catch (error) {
        failures.push({
          filePath,
          result: {
            ok: false,
            reason: 'restore-failed',
            error: error.message,
          },
        })
      }
    }

    if (pending.length > 0) {
      const results = await restoreFiles({
        configHome: configHomePath(),
        transcriptPath,
        cwd,
        filePaths: pending,
      })
      for (const { filePath, result } of results) {
        if (result.ok) {
          restored += 1
          this.changes.delete(filePath)
          this.output.appendLine(
            `Restored ${filePath}${result.deleted ? ' (deleted)' : ''}`,
          )
        } else {
          failures.push({ filePath, result })
        }
      }
    }

    this.postChanges()

    if (failures.length === 0) {
      void vscode.window.showInformationMessage(
        restored === 1
          ? 'FoolCode: 已撤销该文件的修改。'
          : `FoolCode: 已撤销 ${restored} 个文件的修改。`,
      )
      return
    }

    const details = failures
      .map(
        failure =>
          `- ${shorten(failure.filePath, 72)}: ${restoreFailureText(failure.result)}`,
      )
      .join('\n')
    this.output.appendLine(`Failed to restore files:\n${details}`)
    if (restored === 0) {
      void vscode.window.showErrorMessage(
        `FoolCode: 撤销失败：${restoreFailureText(failures[0].result)}`,
      )
    } else {
      void vscode.window.showWarningMessage(
        `FoolCode: 已撤销 ${restored} 个文件，${failures.length} 个失败。详见输出面板。`,
      )
    }
  }

  /** Working directory used for both launching the CLI and finding sessions. */
  sessionCwd() {
    const config = readConfig()
    return pickCwd(config, resolveCliSource(this.context, config))
  }

  async showSessionPicker() {
    const cwd = this.sessionCwd()
    let sessions
    try {
      sessions = listSessions(configHomePath(), cwd, { limit: 30 })
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 读取历史会话失败: ${error && error.message ? error.message : error}`,
      )
      return
    }
    if (sessions.length === 0) {
      void vscode.window.showInformationMessage(
        `FoolCode: ${cwd} 下没有可恢复的历史会话。`,
      )
      return
    }

    const picked = await vscode.window.showQuickPick(
      sessions.map(session => ({
        label: `$(history) ${shorten(session.summary, 72)}`,
        description: `${formatRelativeTime(session.lastModified)} · ${session.sessionId.slice(0, 8)}`,
        detail: session.filePath,
        session,
      })),
      {
        placeHolder: '选择要恢复的 FoolCode 会话',
        matchOnDescription: true,
        matchOnDetail: true,
      },
    )
    if (!picked) return
    await this.resumeSession(picked.session)
  }

  async showDeleteSessionPicker() {
    const cwd = this.sessionCwd()
    let sessions
    try {
      sessions = listSessions(configHomePath(), cwd, { limit: 50 })
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 读取历史会话失败: ${error && error.message ? error.message : error}`,
      )
      return
    }
    if (sessions.length === 0) {
      void vscode.window.showInformationMessage(
        `FoolCode: ${cwd} 下没有可删除的历史会话。`,
      )
      return
    }

    const picked = await vscode.window.showQuickPick(
      sessions.map(session => ({
        label: `$(trash) ${shorten(session.summary, 72)}`,
        description: `${formatRelativeTime(session.lastModified)} · ${session.sessionId.slice(0, 8)}`,
        detail: session.filePath,
        session,
      })),
      {
        placeHolder: '选择要删除的 FoolCode 会话（可多选）',
        matchOnDescription: true,
        matchOnDetail: true,
        canPickMany: true,
      },
    )
    if (!picked || picked.length === 0) return

    const confirm = await this.confirmDeleteSessions(picked)
    if (!confirm) return

    const selectedIds = new Set(picked.map(item => item.session.sessionId))
    const deletingActive =
      this.session && selectedIds.has(this.session.sessionId)
    // A resumed-but-exited conversation still points at its transcript; deleting
    // that file would make the next message fail to resume, so reset the chat.
    const deletingResumeTarget =
      this.resumeTarget &&
      picked.some(item => item.session.filePath === this.resumeTarget)
    if (deletingActive || deletingResumeTarget) {
      this.newSession()
      await (this.sessionSwitch || Promise.resolve()).catch(() => {})
      this.sessionSwitch = null
    }

    const failures = []
    let deleted = 0
    for (const item of picked) {
      let result
      try {
        result = deleteSession(configHomePath(), cwd, item.session.sessionId)
      } catch (error) {
        result = { ok: false, error: error.message }
      }
      if (result.ok) {
        deleted++
        this.output.appendLine(`Deleted session ${item.session.sessionId}`)
      } else {
        failures.push({
          summary: item.session.summary,
          error: result.error,
        })
      }
    }

    if (failures.length === 0) {
      void vscode.window.showInformationMessage(
        deleted === 1
          ? 'FoolCode: 会话已删除。'
          : `FoolCode: 已删除 ${deleted} 个会话。`,
      )
    } else {
      const details = failures
        .map(failure => `- ${shorten(failure.summary, 72)}: ${failure.error}`)
        .join('\n')
      this.output.appendLine(`Failed to delete sessions:\n${details}`)
      if (deleted === 0) {
        void vscode.window.showErrorMessage(
          `FoolCode: 删除会话失败: ${failures[0].error}`,
        )
      } else {
        void vscode.window.showWarningMessage(
          `FoolCode: 已删除 ${deleted} 个会话，${failures.length} 个失败。详见输出面板。`,
        )
      }
    }
  }

  async confirmDeleteSessions(picked) {
    if (picked.length === 1) {
      return (
        (await vscode.window.showWarningMessage(
          `删除会话「${shorten(picked[0].session.summary, 72)}」？`,
          {
            modal: true,
            detail: '会同时删除转录文件和该会话的文件历史快照，且不可恢复。',
          },
          '删除',
        )) === '删除'
      )
    }

    const preview = picked
      .slice(0, 10)
      .map(item => `· ${shorten(item.session.summary, 72)}`)
      .join('\n')
    const more = picked.length > 10 ? `\n… 以及另外 ${picked.length - 10} 个` : ''
    return (
      (await vscode.window.showWarningMessage(
        `删除 ${picked.length} 个会话？`,
        {
          modal: true,
          detail: `会同时删除这些会话的转录文件和文件历史快照，且不可恢复。\n${preview}${more}`,
        },
        '删除',
      )) === '删除'
    )
  }

  async resumeSession(session) {
    const info =
      session && session.filePath
        ? session
        : findSession(configHomePath(), this.sessionCwd(), session)
    if (!info) {
      void vscode.window.showErrorMessage('FoolCode: 找不到该会话的转录文件。')
      return
    }

    let items
    try {
      items = loadTranscriptItems(info.filePath, {
        limit: HISTORY_LIMIT - 1,
      })
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 无法读取会话转录: ${error && error.message ? error.message : error}`,
      )
      return
    }

    this.sessionId = info.sessionId
    this.resumeTarget = info.filePath
    this.sessionSwitch = this.resetSessionState()
    this.changes = trackTranscriptItems(items)
    this.clearReviewState()
    this.history = [
      {
        type: 'systemNote',
        variant: 'info',
        text: `已恢复会话 ${info.sessionId.slice(0, 8)}（${formatRelativeTime(info.lastModified)}）。`,
      },
      ...items,
    ]

    this.post({ type: 'reset' }, false)
    this.post({ type: 'replay', items: this.history }, false)
    this.post(
      { type: 'changes', files: summarizeChanges(this.changes) },
      false,
    )
    this.postConfig()
    this.postStatus('idle')
    this.output.appendLine(`Resumed session ${info.sessionId} from ${info.filePath}`)

    await this.sessionSwitch.catch(() => {})
    this.sessionSwitch = null
    await this.revealDefault()
    // Start the CLI immediately so slash commands and the resumed context are
    // ready before the user types.
    void this.ensureSession()
  }

  dispose() {
    this.disposed = true
    this.sessionEpoch += 1
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer)
      this.interruptTimer = null
    }
    if (this.panel) {
      this.panel.dispose()
      this.panel = undefined
    }
    if (this.session) {
      void this.session.close()
      this.session = undefined
    }
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel(OUTPUT_CHANNEL)
  const provider = new ChatViewProvider(context, output)

  // Per-hunk Accept/Reject actions are CodeLenses. VS Code hides CodeLens in
  // diff editors unless this setting is on. It has no built-in default of its
  // own here, so enable it in the user settings when the user has not set it
  // explicitly (an explicit `false` is respected).
  const diffEditorConfig = vscode.workspace.getConfiguration('diffEditor')
  const codeLensSetting = diffEditorConfig.inspect('codeLens')
  const codeLensConfigured =
    codeLensSetting &&
    (codeLensSetting.globalValue !== undefined ||
      codeLensSetting.workspaceValue !== undefined ||
      codeLensSetting.workspaceFolderValue !== undefined)
  if (!codeLensConfigured) {
    void diffEditorConfig
      .update('codeLens', true, vscode.ConfigurationTarget.Global)
      .then(undefined, error =>
        output.appendLine(`Could not enable diffEditor.codeLens: ${error}`),
      )
  }

  const workspaceFolders = (vscode.workspace.workspaceFolders || []).map(
    folder => folder.uri.fsPath,
  )
  const config = readConfig()
  const ideHost = new VSCodeIdeHost({ workspaceFolders })
  ideHost.register()

  const configHome =
    process.env.FOOL_CONFIG_DIR || path.join(os.homedir(), '.fool')

  const modelConfig = ensureModelSettings(
    configHome,
    modelEnvCandidates(config),
    message => output.appendLine(message),
  )
  if (modelConfig.needsAttention) {
    void vscode.window
      .showWarningMessage(
        `FoolCode: 模型配置模板已写入 ${modelConfig.settingsPath}。请补全 env.ANTHROPIC_AUTH_TOKEN（当前为占位值），然后新开会话。自动压缩阈值上限已设为 FOOL_CODE_AUTO_COMPACT_WINDOW=1000000，可按需调整。`,
        '打开 settings.json',
        '稍后',
      )
      .then(choice => {
        if (choice !== '打开 settings.json') return
        return vscode.workspace
          .openTextDocument(modelConfig.settingsPath)
          .then(document => vscode.window.showTextDocument(document))
          .then(undefined, error => {
            void vscode.window.showErrorMessage(
              `FoolCode: 无法打开 ${modelConfig.settingsPath}: ${error}`,
            )
          })
      })
  }

  const ideServer = new IdeServer({
    host: ideHost,
    workspaceFolders,
    // The extension host's parent is the VS Code window process, which is an
    // ancestor of integrated terminals. Writing that pid lets FoolCode's
    // ancestry check accept this lockfile when run in a VS Code terminal.
    pid: process.ppid && process.ppid > 0 ? process.ppid : process.pid,
    configHome: config.registerAsIde ? configHome : undefined,
    ideName: 'Visual Studio Code',
  })
  provider.setIdeServer(ideServer, ideHost)
  provider.ideReady = ideServer
    .start()
    .then(() => {
      output.appendLine(`IDE MCP server listening at ${ideServer.url}`)
      if (ideServer.lockfile) {
        output.appendLine(`IDE lockfile: ${ideServer.lockfile}`)
      }
    })
    .catch(error => {
      output.appendLine(`IDE MCP server failed to start: ${error}`)
      void ideServer.stop()
    })

  let selectionTimer
  const selectionListener = vscode.window.onDidChangeTextEditorSelection(
    event => {
      if (!ideServer.port) return
      clearTimeout(selectionTimer)
      selectionTimer = setTimeout(() => {
        const editor = event.textEditor
        if (!editor) return
        const selection = editor.selection
        const text = selection.isEmpty
          ? ''
          : editor.document.getText(selection)
        ideServer.notifySelection({
          selection: selection.isEmpty
            ? null
            : {
                start: {
                  line: selection.start.line,
                  character: selection.start.character,
                },
                end: {
                  line: selection.end.line,
                  character: selection.end.character,
                },
              },
          text,
          filePath: editor.document.uri.fsPath,
        })
      }, 150)
    },
  )

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('foolcode.openChat', async () => {
      await provider.revealDefault()
    }),
    vscode.commands.registerCommand('foolcode.openChatTab', async () => {
      provider.openChatTab()
    }),
    vscode.commands.registerCommand('foolcode.newSession', async () => {
      provider.newSession()
      await provider.revealDefault()
    }),
    vscode.commands.registerCommand('foolcode.resumeSession', async () => {
      await provider.showSessionPicker()
    }),
    vscode.languages.registerCodeLensProvider(
      { scheme: 'file' },
      {
        onDidChangeCodeLenses: provider.changeLensEvent,
        provideCodeLenses: document => provider.provideChangeLenses(document),
      },
    ),
    vscode.commands.registerCommand(
      'foolcode.acceptHunk',
      (filePath, signature) => provider.acceptHunk(filePath, signature),
    ),
    vscode.commands.registerCommand(
      'foolcode.rejectHunk',
      (filePath, signature) => provider.rejectHunk(filePath, signature),
    ),
    vscode.commands.registerCommand('foolcode.deleteSession', async () => {
      await provider.showDeleteSessionPicker()
    }),
    vscode.commands.registerCommand('foolcode.stop', async () => {
      if (provider.session) provider.session.interrupt()
    }),
    vscode.commands.registerCommand('foolcode.diff.accept', () =>
      ideHost.acceptActiveDiff(),
    ),
    vscode.commands.registerCommand('foolcode.diff.reject', () =>
      ideHost.rejectActiveDiff(),
    ),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('foolcode')) {
        if (provider.surfaces.size > 0) provider.postConfig()
      }
    }),
    selectionListener,
    {
      dispose: () => {
        clearTimeout(selectionTimer)
        provider.dispose()
        ideHost.dispose()
        void ideServer.stop()
      },
    },
  )
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
}
