'use strict'

const vscode = require('vscode')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const { FoolCodeSession } = require('./foolcodeSession')
const { IdeServer } = require('./ideServer')
const { VSCodeIdeHost } = require('./vscodeIdeHost')
const { getChatHtml } = require('./webviewHtml')
const {
  createRecorder,
  loadVoiceConfig,
  transcribeFile,
  voiceNeedsDownload,
} = require('./voiceInput')
const {
  ensureModelSettings,
  inspectModelSettings,
  providerHasCredentials,
  buildModelConfigPrompt,
  buildModelConfigGuide,
} = require('./modelSettings')
const {
  collectCliErrorText,
  classifyModelError,
  buildModelErrorGuidance,
} = require('./modelErrors')
const {
  loadProviders,
  readSelection,
  updateSelection,
  resolveCurrentRouting,
  providerFromEnv,
  isFirstPartyBaseUrl,
  DEFAULT_PROVIDER_LABEL,
} = require('./providers')
const {
  listSessions,
  findSession,
  deleteSession,
  loadTranscriptItems,
} = require('./sessionHistory')
const {
  countLines,
  normalizeToolPath,
  trackPendingToolUses,
  commitToolResults,
  trackTranscriptItems,
  summarizeChanges,
} = require('./changeTracker')
const { parsePorcelainZ, parseNumstatZ } = require('./gitChanges')
const { restoreFiles, readBackupContent } = require('./fileRestore')
const {
  createHeartbeatState,
  startTurn,
  endTurn,
  noteActivity,
  toolStarted,
  toolFinished,
  toolLabel,
  snapshot: heartbeatSnapshot,
  describeSnapshot,
} = require('./heartbeat')
const {
  samePath,
  baselineKey,
  resolveBaseline,
  clearAcceptedHunksFor,
  acceptedSignaturesFor,
} = require('./reviewBaseline')
const {
  serializeReviewState,
  restoreReviewState,
} = require('./reviewState')
const {
  mentionForFile,
  mentionForSelection,
} = require('./composerReference')
const {
  normalizeFiles,
  buildFileMentions,
  collectPickedAttachments,
  writeDroppedUploads,
  parseUriList,
  resolveUriTargets,
} = require('./attachments')
const {
  splitLines,
  computeHunks,
  hunkSignature,
  applyAcceptedHunksToLines,
  revertHunk,
} = require('./lineDiff')

const VIEW_ID = 'foolcode.chatView'
const OUTPUT_CHANNEL = 'FoolCode'
const STATUS_BAR_IDLE_TEXT = '$(comment-discussion) FoolCode'
const STATUS_BAR_IDLE_TOOLTIP = '打开 FoolCode 聊天面板'
const HISTORY_LIMIT = 400
const MAX_IMAGES = 5
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const CUSTOM_MODEL_ID = '__custom__'
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

/** True when `child` is `parent` itself or lives inside it. */
function isUnder(child, parent) {
  const relative = path.relative(parent, child)
  return (
    relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  )
}

function isGlobPattern(value) {
  return /[*?[\]]/.test(String(value || ''))
}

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

function readConfig() {
  const config = vscode.workspace.getConfiguration('foolcode')
  const heartbeatSeconds = Number(config.get('heartbeatSeconds'))
  return {
    workingDirectory: String(config.get('workingDirectory') || '').trim(),
    bunPath: String(config.get('bunPath') || 'bun').trim() || 'bun',
    permissionMode: String(config.get('permissionMode') || 'default'),
    envFile: String(config.get('envFile') || '').trim(),
    language: String(config.get('language') || '').trim(),
    extraArgs: Array.isArray(config.get('extraArgs')) ? config.get('extraArgs') : [],
    includeSelection: config.get('includeSelection') !== false,
    showEditDiff: config.get('showEditDiff') !== false,
    registerAsIde: config.get('registerAsIde') !== false,
    preferredLocation: String(
      config.get('preferredLocation') || 'secondarySidebar',
    ),
    // Heartbeat cadence while a turn runs. 0 turns it off.
    heartbeatSeconds: Number.isFinite(heartbeatSeconds)
      ? heartbeatSeconds
      : 30,
    heartbeatToast: config.get('heartbeatToast') === true,
  }
}

function bundledCliPath(context) {
  return path.join(context.extensionUri.fsPath, 'bundled', 'foolcode.js')
}

/**
 * The extension always runs the CLI bundled inside the VSIX. There is no
 * checkout mode: the extension never runs the FoolCode sources from a local
 * clone of the repository.
 */
function resolveBundledCli(context) {
  const bundlePath = bundledCliPath(context)
  return fs.existsSync(bundlePath) ? { bundlePath } : undefined
}

function pickCwd(config) {
  if (config.workingDirectory) return config.workingDirectory
  const folders = vscode.workspace.workspaceFolders
  if (folders && folders.length > 0) return folders[0].uri.fsPath
  return os.homedir()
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
      return '本次会话没有该文件的检查点（Bash / git 删除的文件不会产生检查点）'
    case 'not-in-git':
      return 'git 历史里也没有该文件，无法恢复'
    case 'not-a-repo':
      return '当前目录不是 git 仓库，无法从历史恢复'
    case 'exists':
      return '文件仍然存在，无需恢复'
    case 'empty':
      return 'git 中的文件内容为空，无需恢复'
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

function resolveEnvFile(config, cwd) {
  if (config.envFile) return config.envFile
  const candidates = []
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

  const cwd = pickCwd(config)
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

function languageSystemPrompt(language) {
  if (!language) return ''
  return [
    '# Language',
    `Always respond in ${language}. Use ${language} for all explanations, comments, and communications with the user, as well as your internal thinking and reasoning. Technical terms and code identifiers should remain in their original form.`,
  ].join('\n')
}

function buildAppendSystemPrompt(config, ideAvailable) {
  return [
    ideAvailable ? IDE_SYSTEM_PROMPT : '',
    languageSystemPrompt(config.language),
  ]
    .filter(Boolean)
    .join('\n\n')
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
    this.gitStatusCache = null
    this.pendingToolUses = new Map()
    this.deleteTargets = new Set()
    this.acceptedHunks = new Set()
    this.acceptedBaselines = new Map()
    this.acceptedDeletions = new Set()
    this.reviewStateWritePending = false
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
    // Insertions from the file/selection context menus. Queued until a
    // webview reports it is ready, otherwise postMessage would drop them.
    this.pendingComposerText = []
    this.interruptTimer = null
    this.forcingStop = false
    // Set when the user asks to stop the current turn so the resulting
    // error_during_execution (the CLI reports an aborted request that way)
    // is shown as "Interrupted" instead of a red failure bubble.
    this.stopRequested = false
    // Messages submitted while a turn is running wait here and are sent one
    // at a time once the CLI emits the `result` for the current turn.
    this.queuedMessages = []
    this.turnActive = false
    this.sessionPromise = null
    this.sessionSwitch = null
    this.sessionEpoch = 0
    this.activePermissionMode = undefined
    // Model/provider state. `providers` are the configured vendors,
    // `activeProviderId` the selected one ('' = the CLI's own configuration),
    // `activeModelId` the model the user picked and `reportedModel` the one
    // the CLI last told us about.
    this.providers = []
    this.activeProviderId = ''
    this.activeModelId = ''
    this.reportedModel = ''
    this.cliModels = []
    this.currentRouting = { baseUrl: '', model: '', token: '' }
    // Long-turn heartbeat. The CLI stays silent while a tool runs, so the
    // extension times the turn itself and reports "still working, doing X,
    // running for Y" — the user can tell progress from a hang without
    // watching the transcript.
    this.heartbeat = createHeartbeatState()
    this.heartbeatTimer = null
    this.heartbeatIntervalMs = 0
    this.statusBar = undefined
    this.toastMilestones = new Set()
    // Voice input: at most one recording at a time; the webview toggles it.
    this.voiceRecorder = undefined
    this.voiceState = 'idle'
    this.pickingAttachments = false
    // First-run model configuration status. Refreshed from disk so a banner
    // can stay visible until the user fills in a credential.
    this.modelConfig = undefined
    this.promptingModelConfig = false
    // Set after an API failure has already been reported as a config problem
    // so a result message for the same turn does not prompt twice.
    this.modelErrorReported = false
  }

  findProvider(providerId) {
    const id = String(providerId || '')
    if (!id) return undefined
    return this.providers.find(provider => provider.id === id)
  }

  /**
   * Reload the provider configuration and the routing the CLI would use on
   * its own. Called at activation and whenever the settings change.
   */
  loadProviderConfig() {
    const config = readConfig()
    const configHome = configHomePath()
    const result = loadProviders({
      configHome,
      log: message => this.output.appendLine(message),
    })
    this.currentRouting = resolveCurrentRouting({
      envFile: resolveEnvFile(config, pickCwd(config)),
      configHome,
    })

    // A routing-only `env` block, `.env` file or process environment is shown
    // as one implicit provider, so the picker always speaks in providers. The
    // CLI resolves it from the environment on its own; this entry is display
    // only and is never written to settings.json.
    const providers = result.providers.slice()
    if (providers.length === 0) {
      const implicit = providerFromEnv(this.currentRouting)
      if (implicit) providers.push(implicit)
    }
    this.providers = providers

    // The selection lives in settings.json so a terminal run sees it too.
    const selection = readSelection(configHome)
    const selected = this.findProvider(selection.providerId)
    if (!selected && selection.providerId) {
      this.output.appendLine(
        `Unknown model provider "${selection.providerId}"; falling back to "${
          providers[0] ? providers[0].id : 'the default configuration'
        }".`,
      )
    }
    this.activeProviderId = selected
      ? selected.id
      : providers.length > 0
        ? providers[0].id
        : ''
    this.activeModelId = selection.modelId
    return this.providers
  }

  /** Re-read the model configuration status from disk without writing. */
  refreshModelConfig(extra = {}) {
    const config = readConfig()
    const status = inspectModelSettings(
      configHomePath(),
      modelEnvCandidates(config),
    )
    this.modelConfig = { ...status, ...extra }
    return this.modelConfig
  }

  /**
   * True when the user still needs to configure a model credential before
   * sending messages. Checks both the global credential sources and the
   * currently selected explicit provider.
   */
  modelConfigNeedsAttention() {
    const status = this.modelConfig || this.refreshModelConfig()
    if (status.needsAttention || status.reason === 'invalid-settings') {
      return true
    }
    const provider = this.findProvider(this.activeProviderId)
    if (provider && !provider.implicit && !providerHasCredentials(provider)) {
      return true
    }
    return false
  }

  /** Model-configuration state safe to hand to the webview. */
  modelConfigPayload() {
    const status = this.modelConfig || this.refreshModelConfig()
    const provider = this.findProvider(this.activeProviderId)
    return {
      needsAttention: this.modelConfigNeedsAttention(),
      settingsPath: status.settingsPath || path.join(configHomePath(), 'settings.json'),
      reason: status.reason || '',
      providerId: provider ? provider.id : '',
      providerLabel: provider ? provider.label : '',
      activeProviderHasCredentials: provider
        ? providerHasCredentials(provider)
        : true,
    }
  }

  /** Prompt the user to fill in model credentials, with guide actions. */
  showModelConfigPrompt(options = {}) {
    const created = Boolean(options.created)
    if (this.promptingModelConfig) return
    const status = this.modelConfig || this.refreshModelConfig()
    if (!options.force && !this.modelConfigNeedsAttention()) return
    const providerLabel =
      (status && status.activeProviderLabel) ||
      (this.findProvider(this.activeProviderId) || {}).label ||
      ''
    let message = options.message
    let detail = options.detail
    if (!message) {
      const prompt = buildModelConfigPrompt({
        settingsPath: status.settingsPath,
        created,
        providerLabel,
        reason: status.reason,
      })
      message = prompt.message
      detail = prompt.detail
    }
    const modal = options.modal !== undefined ? Boolean(options.modal) : created
    const buttons = ['打开 settings.json', '查看配置说明', '稍后']

    this.promptingModelConfig = true
    const pending = modal
      ? vscode.window.showWarningMessage(
          message,
          { modal: true, detail },
          ...buttons,
        )
      : vscode.window.showWarningMessage(
          `${message}${detail ? `\n${detail}` : ''}`,
          ...buttons,
        )
    void Promise.resolve(pending)
      .then(choice => {
        if (choice === '打开 settings.json') return this.openModelConfig()
        if (choice === '查看配置说明') return this.openModelConfigGuide()
        return undefined
      })
      .catch(error => {
        this.output.appendLine(`Model config prompt failed: ${error}`)
      })
      .finally(() => {
        this.promptingModelConfig = false
      })
  }

  /**
   * Detect authentication/model/endpoint failures reported by the CLI/API and
   * explain which settings field to check. Returns true when handled.
   */
  reportModelConfigError(text) {
    if (this.modelErrorReported) return false
    const problem = classifyModelError(text)
    if (!problem) return false
    this.modelErrorReported = true
    const status = this.modelConfig || this.refreshModelConfig()
    const provider = this.findProvider(this.activeProviderId)
    const providerLabel =
      (provider && provider.label) || status.activeProviderLabel || ''
    const settingsPath =
      status.settingsPath || path.join(configHomePath(), 'settings.json')
    const { message, detail } = buildModelErrorGuidance(problem, {
      settingsPath,
      providerLabel,
    })
    this.post(
      { type: 'notice', text: `${message}\n${detail}` },
      false,
    )
    this.output.appendLine(`[model config] ${problem.title}: ${text}`)
    this.showModelConfigPrompt({
      force: true,
      modal: false,
      message,
      detail,
    })
    return true
  }

  /** Open (or create) the CLI settings file holding the providers list. */
  async openModelConfig() {
    const config = readConfig()
    const result = ensureModelSettings(
      configHomePath(),
      modelEnvCandidates(config),
      message => this.output.appendLine(message),
    )
    this.refreshModelConfig()
    this.postConfig()
    try {
      const document = await vscode.workspace.openTextDocument(
        result.settingsPath,
      )
      await vscode.window.showTextDocument(document)
    } catch (error) {
      void vscode.window.showErrorMessage(
        `FoolCode: 无法打开 ${result.settingsPath}: ${error}`,
      )
    }
  }

  /** Open the step-by-step markdown guide for configuring a model. */
  async openModelConfigGuide() {
    const status = this.modelConfig || this.refreshModelConfig()
    const providerLabel = status.activeProviderLabel || ''
    const content = buildModelConfigGuide({
      settingsPath: status.settingsPath,
      providerLabel,
    })
    try {
      const document = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content,
      })
      await vscode.window.showTextDocument(document)
    } catch (error) {
      this.output.appendLine(`Could not open the model config guide: ${error}`)
      void vscode.window.showErrorMessage(
        `FoolCode: 无法打开模型配置说明: ${error}`,
      )
    }
  }

  /** The model the session should use right now. */
  modelSelection() {
    const provider = this.findProvider(this.activeProviderId)
    if (provider) {
      return {
        providerId: provider.id,
        modelId: this.activeModelId || provider.defaultModel,
      }
    }
    return {
      providerId: '',
      modelId:
        this.activeModelId ||
        this.reportedModel ||
        this.currentRouting.model ||
        '',
    }
  }

  /**
   * The model groups the picker offers, one per provider.
   *
   * The default group holds the models the CLI itself reports, but only when
   * the requests go to Anthropic's own API: those ids mean nothing to a
   * third-party endpoint.
   */
  modelGroups() {
    const groups = []
    const selection = this.modelSelection()

    // Nothing configured yet (no providers, no routing): fall back to what the
    // CLI reports so the picker is still usable.
    if (this.providers.length === 0) {
      const models = []
      if (isFirstPartyBaseUrl(this.currentRouting.baseUrl)) {
        for (const model of this.cliModels) {
          const id = String(model && model.value ? model.value : '')
          if (!id) continue
          models.push({ id, label: String(model.displayName || id) })
        }
      }
      for (const id of [
        selection.modelId,
        this.reportedModel,
        this.currentRouting.model,
      ]) {
        if (!id || models.some(model => model.id === id)) continue
        models.unshift({ id, label: id })
      }
      if (models.length > 0) {
        groups.push({
          id: '',
          label: DEFAULT_PROVIDER_LABEL,
          models,
        })
      }
      return groups
    }

    for (const provider of this.providers) {
      const models = provider.models.map(model => ({ ...model }))
      if (
        provider.id === this.activeProviderId &&
        selection.modelId &&
        !models.some(model => model.id === selection.modelId)
      ) {
        models.unshift({ id: selection.modelId, label: selection.modelId })
      }
      groups.push({
        id: provider.id,
        label: provider.label,
        models,
      })
    }
    return groups
  }

  /** Provider configuration safe to hand to the webview (no credentials). */
  modelPayload() {
    const selection = this.modelSelection()
    return {
      type: 'models',
      groups: this.modelGroups(),
      active: selection,
      current: this.reportedModel || this.currentRouting.model || '',
    }
  }

  postModels() {
    this.post(this.modelPayload(), false)
  }

  /**
   * Store the selection in settings.json. The CLI (both the one this panel
   * launches and a terminal run) reads these keys, so one write keeps every
   * entry point in sync.
   */
  persistSelection() {
    const provider = this.findProvider(this.activeProviderId)
    const providerId = provider && !provider.implicit ? provider.id : ''
    const modelId = this.modelSelection().modelId
    try {
      updateSelection(configHomePath(), { providerId, modelId })
    } catch (error) {
      this.output.appendLine(`Failed to save the model selection: ${error}`)
    }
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
      ready: false,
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
        surface.ready = true
        this.sendInitialState(surface)
        this.flushComposerTo(surface)
      } else {
        this.onWebviewMessage(message, surface)
      }
    })
    return () => {
      this.surfaces.delete(surface)
      listener.dispose()
      if (this.surfaces.size === 0) this.cancelVoice()
    }
  }

  sendInitialState(surface) {
    // Re-read settings.json so edits made outside VS Code show up the next
    // time the chat is opened, without reloading the window.
    this.loadProviderConfig()
    this.refreshModelConfig()
    surface.post({ type: 'config', config: this.configPayload() })
    surface.post(this.modelPayload())
    surface.post({ type: 'replay', items: this.history })
    surface.post({
      type: 'changes',
      files: this.changesForWebview(),
    })
    if (this.commandsPayload) {
      surface.post({ type: 'commands', ...this.commandsPayload })
    }
    surface.post({ type: 'status', status: this.status })
    surface.post({ type: 'queue', items: this.queueForWebview() })
    if (this.voiceState !== 'idle') {
      surface.post({ type: 'voiceState', state: this.voiceState })
    }
    // A panel that is opened (or reloaded) mid-turn must show how far along
    // the turn already is, not just "working".
    if (this.heartbeat.active) {
      const snap = heartbeatSnapshot(this.heartbeat)
      surface.post({
        type: 'heartbeat',
        heartbeat: snap,
        summary: describeSnapshot(snap),
      })
    }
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
    if (status === 'working') {
      this.startHeartbeat()
    } else {
      this.stopHeartbeat()
    }
  }

  queueForWebview() {
    return this.queuedMessages.map(entry => ({
      text: entry.text,
      imageCount: entry.images.length,
      files: entry.files.map(file => file.name),
    }))
  }

  postQueue() {
    this.post({ type: 'queue', items: this.queueForWebview() }, false)
  }

  enqueuePrompt(entry) {
    this.queuedMessages.push(entry)
    this.postQueue()
  }

  /** Drop queued messages and return how many were discarded. */
  discardQueuedMessages() {
    const count = this.queuedMessages.length
    if (count === 0) return 0
    this.queuedMessages = []
    this.postQueue()
    return count
  }

  /**
   * Send the next queued prompt now that the previous turn ended. Returns
   * true when a message was dispatched (the caller leaves the status alone
   * so it stays "working" without an idle flicker).
   */
  flushNextQueued() {
    if (this.queuedMessages.length === 0) return false
    const next = this.queuedMessages.shift()
    this.postQueue()
    void this.dispatchPrompt(next)
    return true
  }

  /**
   * Heartbeat interval in milliseconds. 0 disables the heartbeat entirely
   * (the status bar and the chat panel then only show the plain status).
   */
  heartbeatInterval() {
    const seconds = Number(readConfig().heartbeatSeconds)
    if (!Number.isFinite(seconds) || seconds <= 0) return 0
    return Math.max(5, seconds) * 1000
  }

  startHeartbeat() {
    if (!this.heartbeat.active) {
      startTurn(this.heartbeat)
      this.toastMilestones.clear()
    }
    this.heartbeatIntervalMs = this.heartbeatInterval()
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (!this.heartbeatIntervalMs) {
      // Disabled: still publish one snapshot so the panel shows the start time.
      this.postHeartbeat()
      return
    }
    this.heartbeatTimer = setInterval(
      () => this.postHeartbeat(),
      this.heartbeatIntervalMs,
    )
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref()
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    endTurn(this.heartbeat)
    this.toastMilestones.clear()
    this.updateStatusBar('')
  }

  postHeartbeat() {
    const snap = heartbeatSnapshot(this.heartbeat)
    const summary = describeSnapshot(snap)
    this.post({ type: 'heartbeat', heartbeat: snap, summary }, false)
    this.updateStatusBar(summary)
    this.maybeToast(snap, summary)
  }

  updateStatusBar(summary) {
    if (!this.statusBar) return
    if (!summary) {
      // Idle state stays visible so FoolCode has a permanent entry point in
      // the status bar, like the chat button other extensions provide.
      this.statusBar.text = STATUS_BAR_IDLE_TEXT
      this.statusBar.tooltip = STATUS_BAR_IDLE_TOOLTIP
      this.statusBar.show()
      return
    }
    this.statusBar.text = `$(sync~spin) FoolCode · ${summary}`
    this.statusBar.tooltip = 'FoolCode 正在执行这一轮 — 点击打开聊天面板'
    this.statusBar.show()
  }

  /**
   * Optional toast at a few milestones so a long turn is noticed even when
   * the chat panel is in the background. Off by default — the status bar and
   * the in-panel line are enough for most people.
   */
  maybeToast(snap, summary) {
    if (!snap || !snap.active || !summary) return
    if (!readConfig().heartbeatToast) return
    const minutes = snap.elapsedMs / 60000
    for (const mark of [2, 10, 30]) {
      if (minutes < mark || this.toastMilestones.has(mark)) continue
      this.toastMilestones.add(mark)
      void vscode.window.showInformationMessage(`FoolCode: ${summary}`)
      return
    }
  }

  postError(message) {
    this.post({ type: 'error', message })
    this.output.appendLine(`[error] ${message}`)
  }

  postVoiceState(state) {
    this.voiceState = state
    this.post({ type: 'voiceState', state }, false)
  }

  postVoiceError(error) {
    const message =
      error && error.message ? error.message : String(error || '未知错误')
    this.output.appendLine(`[voice] ${message}`)
    this.post({ type: 'voiceError', message }, false)
  }

  async handleVoiceStart() {
    if (this.disposed || this.voiceState !== 'idle') return
    let recorder
    try {
      recorder = createRecorder()
    } catch (error) {
      this.postVoiceError(error)
      return
    }
    this.voiceRecorder = recorder
    this.postVoiceState('starting')
    try {
      await recorder.start()
    } catch (error) {
      if (this.voiceRecorder !== recorder) return
      this.voiceRecorder = undefined
      recorder.cancel()
      this.postVoiceState('idle')
      this.postVoiceError(error)
      return
    }
    if (this.voiceRecorder !== recorder || this.disposed) {
      recorder.cancel()
      return
    }
    this.postVoiceState('recording')
  }

  async handleVoiceStop() {
    const recorder = this.voiceRecorder
    if (!recorder || this.voiceState !== 'recording') return
    this.voiceRecorder = undefined
    this.postVoiceState('transcribing')
    let text = ''
    try {
      const wavPath = await recorder.stop()
      const config = loadVoiceConfig(configHomePath())
      if (config.error) this.output.appendLine(`[voice] ${config.error}`)
      const postLoading = detail => {
        this.post({ type: 'voiceState', state: 'loading', detail }, false)
      }
      const postTranscribing = detail => {
        this.post({ type: 'voiceState', state: 'transcribing', detail }, false)
      }
      if (voiceNeedsDownload(config)) {
        let lastDetailAt = 0
        text = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'FoolCode 离线语音模型',
            cancellable: true,
          },
          (progress, token) => {
            const controller = new AbortController()
            token.onCancellationRequested(() => controller.abort())
            return transcribeFile(wavPath, config, {
              signal: controller.signal,
              onStatus: detail => {
                if (!detail) return
                progress.report({ message: detail })
                if (detail.includes('下载')) postLoading(detail)
                else postTranscribing(detail)
              },
              onProgress: info => {
                if (!info || !info.message) return
                const now = Date.now()
                if (!info.done && now - lastDetailAt < 250) return
                lastDetailAt = now
                progress.report({ message: info.message })
                postLoading(info.message)
              },
            })
          },
        )
      } else {
        text = await transcribeFile(wavPath, config, {
          onStatus: detail => {
            if (detail) postTranscribing(detail)
          },
        })
      }
    } catch (error) {
      recorder.cleanup()
      this.postVoiceState('idle')
      this.postVoiceError(error)
      return
    }
    recorder.cleanup()
    if (this.disposed) return
    if (text && text.trim()) {
      this.post({ type: 'voiceText', text: text.trim() }, false)
    } else {
      this.postVoiceError('没有识别到语音内容。')
    }
    this.postVoiceState('idle')
  }

  cancelVoice() {
    if (!this.voiceRecorder) return
    this.voiceRecorder.cancel()
    this.voiceRecorder = undefined
    if (!this.disposed && this.voiceState !== 'idle') {
      this.post({ type: 'voiceState', state: 'idle' }, false)
    }
    this.voiceState = 'idle'
  }

  configPayload() {
    const config = readConfig()
    const source = resolveBundledCli(this.context)
    return {
      bundlePath: source && source.bundlePath,
      cliAvailable: Boolean(source),
      cwd: source ? pickCwd(config) : undefined,
      bunPath: config.bunPath,
      permissionMode: config.permissionMode,
      providers: this.providers.map(provider => ({
        id: provider.id,
        label: provider.label,
        models: provider.models,
      })),
      activeProvider: this.activeProviderId,
      activeModel: this.modelSelection().modelId,
      modelConfig: this.modelConfigPayload(),
    }
  }

  postConfig() {
    this.post({ type: 'config', config: this.configPayload() }, false)
  }

  onWebviewMessage(message, surface) {
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'send':
        this.handleSend(message.text, message.images, message.files)
        break
      case 'pickAttachments':
        void this.handlePickAttachments(surface)
        break
      case 'dropAttachments':
        void this.handleDropAttachments(surface, message.paths, message.uris)
        break
      case 'dropUploads':
        void this.handleDropUploads(surface, message.files)
        break
      case 'voiceStart':
        void this.handleVoiceStart()
        break
      case 'voiceStop':
        void this.handleVoiceStop()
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
      case 'selectModel':
        void this.handleSelectModel(message)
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
      case 'revealChat':
        void this.revealDefault()
        break
      case 'openSettings':
        vscode.commands.executeCommand(
          'workbench.action.openSettings',
          '@ext:foolcode-local.foolcode-vscode',
        )
        break
      case 'openModelConfig':
        void this.openModelConfig()
        break
      case 'openModelConfigGuide':
        void this.openModelConfigGuide()
        break
      case 'modelConfigHelp':
        this.showModelConfigPrompt({ force: true })
        break
      default:
        break
    }
  }

  /** Ask VS Code for files and send the picked ones back to the composer. */
  async handlePickAttachments(surface) {
    if (this.pickingAttachments) return
    this.pickingAttachments = true
    let uris
    try {
      uris = await vscode.window.showOpenDialog({
        canSelectMany: true,
        canSelectFiles: true,
        canSelectFolders: false,
        title: '添加附件',
        openLabel: '添加',
        defaultUri: vscode.Uri.file(this.sessionCwd()),
      })
    } finally {
      this.pickingAttachments = false
    }
    if (!surface) return
    if (!uris || uris.length === 0) {
      surface.post({ type: 'attachmentsPicked', items: [], warnings: [] })
      return
    }
    const { items, warnings } = await collectPickedAttachments(
      uris.map(uri => uri.fsPath),
    )
    surface.post({ type: 'attachmentsPicked', items, warnings })
  }

  /** Resolve paths/uris/file uploads into attachment items for the composer. */
  async attachmentsFromTargets(paths, uris, uploads) {
    const targets = []
    for (const raw of Array.isArray(paths) ? paths : []) {
      if (typeof raw !== 'string' || !raw) continue
      targets.push(
        path.isAbsolute(raw) ? raw : path.resolve(this.sessionCwd(), raw),
      )
    }
    for (const target of resolveUriTargets(uris)) targets.push(target)
    const warnings = []
    if (Array.isArray(uploads) && uploads.length > 0) {
      const written = writeDroppedUploads(uploads)
      warnings.push(...written.warnings)
      targets.push(...written.paths)
    }
    if (targets.length === 0) return { items: [], warnings }
    const result = await collectPickedAttachments(targets)
    return {
      items: result.items,
      warnings: [...warnings, ...result.warnings],
    }
  }

  /**
   * Attachments dropped onto the composer. The webview can only see File
   * paths / uri-list entries, so resolve them to local paths here and reuse
   * the same image/@file pipeline as the file picker.
   */
  async handleDropAttachments(surface, paths, uris) {
    const targets = []
    for (const raw of Array.isArray(paths) ? paths : []) {
      if (typeof raw !== 'string' || !raw) continue
      if (path.isAbsolute(raw)) {
        targets.push(raw)
      } else {
        targets.push(path.resolve(this.sessionCwd(), raw))
      }
    }
    for (const target of resolveUriTargets(uris)) targets.push(target)
    if (!surface) return
    if (targets.length === 0) {
      const types = Array.isArray(uris) ? uris.join(', ') : ''
      surface.post({
        type: 'attachmentsPicked',
        items: [],
        warnings: [
          `无法解析拖入的路径${types ? `（${types.slice(0, 120)}）` : ''}。`,
        ],
      })
      return
    }
    try {
      const { items, warnings } = await collectPickedAttachments(targets)
      surface.post({ type: 'attachmentsPicked', items, warnings })
    } catch (error) {
      surface.post({
        type: 'attachmentsPicked',
        items: [],
        warnings: [`添加拖入的附件失败：${error && error.message ? error.message : error}`],
      })
    }
  }

  /** Files dropped from the OS without a readable path: persist and attach. */
  async handleDropUploads(surface, files) {
    if (!surface) return
    try {
      const { paths, warnings: writeWarnings } = writeDroppedUploads(files)
      if (paths.length === 0) {
        if (writeWarnings.length > 0) {
          surface.post({
            type: 'attachmentsPicked',
            items: [],
            warnings: writeWarnings,
          })
        }
        return
      }
      const { items, warnings } = await collectPickedAttachments(paths)
      surface.post({
        type: 'attachmentsPicked',
        items,
        warnings: [...writeWarnings, ...warnings],
      })
    } catch (error) {
      surface.post({
        type: 'attachmentsPicked',
        items: [],
        warnings: [`添加拖入的附件失败：${error && error.message ? error.message : error}`],
      })
    }
  }

  async handleSend(text, images, files) {
    const userText = typeof text === 'string' ? text.trim() : ''
    const imageList = normalizeImages(images)
    const fileList = normalizeFiles(files)
    if (!userText && imageList.length === 0 && fileList.length === 0) return

    // Never hand a send to the CLI with a placeholder/missing credential; that
    // only surfaces as a confusing API error. Point the user at the config.
    this.refreshModelConfig()
    if (this.modelConfigNeedsAttention()) {
      const status = this.modelConfig
      const settingsPath =
        status && status.settingsPath
          ? status.settingsPath
          : path.join(configHomePath(), 'settings.json')
      this.post(
        {
          type: 'notice',
          text: `尚未配置模型凭据：请在 ${settingsPath} 的 providers 中填入 authToken 或 apiKey，保存后再发送。`,
        },
        false,
      )
      this.showModelConfigPrompt({ force: true })
      if (!this.turnActive && this.status !== 'working') {
        this.postStatus('idle')
      }
      return
    }

    // A turn is already running: wait for its result instead of sending the
    // prompt into the CLI mid-turn (which would cut the current answer short).
    if (this.turnActive || this.status === 'working') {
      this.enqueuePrompt({
        text: userText,
        images: imageList,
        files: fileList,
        selection: readConfig().includeSelection
          ? this.selectionContext()
          : '',
      })
      return
    }

    await this.dispatchPrompt({
      text: userText,
      images: imageList,
      files: fileList,
    })
  }

  async dispatchPrompt(entry) {
    const { text: userText, images: imageList, files: fileList } = entry
    this.stopRequested = false
    this.modelErrorReported = false
    this.turnActive = true
    const session = await this.ensureSession()
    if (!session) {
      this.turnActive = false
      if (this.discardQueuedMessages() > 0) {
        this.post(
          {
            type: 'notice',
            text: 'FoolCode 无法启动，已取消排队中的消息。',
          },
          false,
        )
      }
      this.postStatus('idle')
      return
    }

    const selection =
      entry.selection !== undefined
        ? entry.selection
        : readConfig().includeSelection
          ? this.selectionContext()
          : ''
    const mentionText = buildFileMentions(fileList, this.sessionCwd())
    const promptParts = []
    if (selection) promptParts.push(selection)
    if (mentionText) promptParts.push(mentionText)
    if (userText) promptParts.push(userText)
    const promptText = promptParts.join('\n\n')

    const content = []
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
    // The CLI extracts @file mentions from the *last* content block, so the
    // text has to come after images for references to expand when both are
    // present.
    if (promptText) {
      content.push({ type: 'text', text: promptText })
    }

    this.post({
      type: 'userMessage',
      text: userText,
      images: imageList,
      files: fileList,
    })
    this.postStatus('working')
    const written = session.sendUserMessage(content)
    if (!written) {
      this.turnActive = false
      this.postError('FoolCode process is not ready. Try restarting the session.')
      if (this.discardQueuedMessages() > 0) {
        this.post(
          {
            type: 'notice',
            text: 'FoolCode 进程未就绪，已取消排队中的消息。',
          },
          false,
        )
      }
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

    // Providers live in settings.json; pick up edits before deriving the
    // process environment from them.
    this.loadProviderConfig()

    const config = readConfig()
    const source = resolveBundledCli(this.context)
    if (!source) {
      this.postError(
        'FoolCode CLI not found. Reinstall the extension — its bundled CLI is missing.',
      )
      this.postConfig()
      this.postStatus('idle')
      return undefined
    }

    const cwd = pickCwd(config)
    const envFile = resolveEnvFile(config, cwd)
    const ideAvailable = Boolean(this.ideServer && this.ideServer.port)
    this.post(
      {
        type: 'info',
        bundlePath: source.bundlePath,
        cwd,
        envFile,
      },
      false,
    )
    this.postStatus('starting')

    let session
    try {
      session = new FoolCodeSession({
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
        appendSystemPrompt:
          buildAppendSystemPrompt(config, ideAvailable) || undefined,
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
      this.cliModels = Array.isArray(payload.models) ? payload.models : []
      this.post({ type: 'commands', ...this.commandsPayload }, false)
      this.postModels()
      // The slash menu may have pre-started the CLI. Once its command list is
      // available there is no active turn, so leave the "starting" state and
      // let the user send.
      if (this.status === 'starting') this.postStatus('idle')
    })
    session.on('modelChanged', ({ model }) => {
      if (this.session !== session) return
      this.reportedModel = String(model || '')
      this.output.appendLine(`Model switched to ${model}`)
      this.postModels()
    })
    session.on('modelError', ({ model, error }) => {
      if (this.session !== session) return
      this.activeModelId = ''
      this.persistSelection()
      this.output.appendLine(`Failed to switch model to ${model}: ${error}`)
      this.post(
        { type: 'notice', text: `无法切换到模型 ${model}：${error}` },
        false,
      )
      this.postModels()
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
      this.turnActive = false
      this.postError(
        `Failed to start FoolCode: ${error && error.message ? error.message : String(error)}`,
      )
      this.discardQueuedMessages()
      this.postStatus('idle')
    })
    session.on('exit', ({ code, signal }) => {
      if (this.session !== session) return
      if (this.interruptTimer) {
        clearTimeout(this.interruptTimer)
        this.interruptTimer = null
      }
      this.session = undefined
      this.turnActive = false
      this.discardQueuedMessages()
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
    this.trackHeartbeatActivity(message)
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
          if (message.model) {
            this.reportedModel = String(message.model)
            this.postModels()
          }
          this.post(
            {
              type: 'info',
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
      case 'assistant': {
        const inner =
          message.message && typeof message.message === 'object'
            ? message.message
            : {}
        if (inner.isApiErrorMessage || inner.error || message.error) {
          this.reportModelConfigError(collectCliErrorText(message))
        }
        this.maybePreviewEdits(message)
        trackPendingToolUses(this.pendingToolUses, message)
        this.post({ type: 'event', event: message })
        return
      }
      case 'result': {
        if (this.interruptTimer) {
          clearTimeout(this.interruptTimer)
          this.interruptTimer = null
        }
        this.forcingStop = false
        // A user-requested stop aborts the in-flight request, which the CLI
        // reports as error_during_execution. Tell the webview so it renders
        // "Interrupted" rather than the raw abort stack.
        const interrupted =
          this.stopRequested && message.subtype === 'error_during_execution'
        this.stopRequested = false
        if (
          !interrupted &&
          (message.is_error || message.subtype === 'error_during_execution')
        ) {
          this.reportModelConfigError(collectCliErrorText(message))
        }
        this.post({
          type: 'event',
          event: message,
          ...(interrupted && { interrupted: true }),
        })
        this.turnActive = false
        if (!this.flushNextQueued()) {
          this.postStatus('idle')
        } else {
          // Keep the UI in "working", but give the next turn a fresh heartbeat.
          this.stopHeartbeat()
        }
        return
      }
      default:
        if (message.type === 'user') {
          commitToolResults(
            this.changes,
            this.pendingToolUses,
            message,
            this.deleteTargets,
          )
          this.pruneAcceptedChanges()
          this.post(
            { type: 'changes', files: this.changesForWebview() },
            false,
          )
        }
        this.post({ type: 'event', event: message })
    }
  }

  /**
   * Feed the heartbeat with what the CLI is doing: tool_use blocks mark a
   * tool as running, tool_result blocks retire it, and any message at all
   * counts as activity (proof the turn is not wedged).
   */
  trackHeartbeatActivity(message) {
    if (!this.heartbeat.active) return
    noteActivity(this.heartbeat)
    const content =
      message.message && Array.isArray(message.message.content)
        ? message.message.content
        : []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_use' && block.id) {
        toolStarted(this.heartbeat, {
          id: block.id,
          name: block.name,
          label: toolLabel(block.name, block.input),
        })
      } else if (block.type === 'tool_result' && block.tool_use_id) {
        toolFinished(this.heartbeat, block.tool_use_id)
      }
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
    if (this.discardQueuedMessages() > 0) {
      this.post(
        { type: 'notice', text: '已取消排队中的消息。' },
        false,
      )
    }
    this.stopRequested = true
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

  /**
   * Apply a model choice from the header picker.
   *
   * Within one provider the CLI can switch models on its own, so the running
   * session keeps its context. Switching provider means switching endpoint
   * and credential, which live in the process environment: the CLI has to be
   * restarted, and it is restarted on the current transcript so the
   * conversation survives.
   */
  async handleSelectModel(message) {
    const providerId = String((message && message.providerId) || '')
    let modelId = String((message && message.modelId) || '').trim()
    if (!modelId) return

    if (modelId === CUSTOM_MODEL_ID) {
      const entered = await vscode.window.showInputBox({
        title: 'FoolCode: 使用自定义模型',
        prompt: '输入模型 ID',
        placeHolder: '例如 deepseek-v4-pro[1m]',
        value: this.activeModelId || '',
      })
      modelId = entered ? entered.trim() : ''
      if (!modelId) {
        this.postModels()
        return
      }
    }

    const provider = this.findProvider(providerId)
    if (providerId && !provider) {
      this.postModels()
      return
    }
    if (provider && !providerHasCredentials(provider)) {
      const settingsPath =
        (this.modelConfig && this.modelConfig.settingsPath) ||
        path.join(configHomePath(), 'settings.json')
      void vscode.window
        .showErrorMessage(
          `FoolCode: 供应商「${provider.label}」还没有配置可用的 apiKey 或 authToken。请到 ${settingsPath} 中填写，保存后新建会话。`,
          '打开 settings.json',
        )
        .then(choice => {
          if (choice === '打开 settings.json') return this.openModelConfig()
        })
      this.postModels()
      return
    }

    if (providerId === this.activeProviderId) {
      await this.applyModel(modelId)
      return
    }
    await this.switchProvider(providerId, modelId)
  }

  /** Switch the model of the running session (same provider). */
  async applyModel(modelId) {
    this.activeModelId = modelId
    this.persistSelection()
    if (this.session) {
      if (!this.session.setModel(modelId)) {
        this.activeModelId = ''
        this.persistSelection()
        void vscode.window.showErrorMessage(
          'FoolCode: 无法切换模型（FoolCode 进程未就绪）。',
        )
      }
    }
    this.postModels()
  }

  /** Restart the CLI on another provider, keeping the conversation. */
  async switchProvider(providerId, modelId) {
    if (this.status === 'working' || this.status === 'starting') {
      const answer = await vscode.window.showWarningMessage(
        '切换供应商会重启 FoolCode CLI，并继续当前会话。',
        { modal: true },
        '切换',
      )
      if (answer !== '切换') {
        this.postModels()
        return
      }
    }

    const transcript = this.currentTranscriptPath()
    this.activeProviderId = providerId
    this.activeModelId = modelId
    this.persistSelection()

    this.sessionSwitch = this.resetSessionState()
    if (transcript) {
      this.resumeTarget = transcript
      // Rebuild the changed-files list from the transcript: the tracker only
      // saw the turns of the process that just went away.
      try {
        const items = loadTranscriptItems(transcript, {
          limit: HISTORY_LIMIT - 1,
        })
        this.deleteTargets = new Set()
        this.changes = trackTranscriptItems(items, this.deleteTargets)
        // The transcript counts every edit the session ever made. Drop the
        // files whose current content matches the baseline the user already
        // accepted, and recount the rest against that baseline, so accepted
        // work does not come back for review after a provider switch.
        this.recountChangesFromDisk()
        this.post(
          { type: 'changes', files: this.changesForWebview() },
          false,
        )
      } catch (error) {
        this.output.appendLine(
          `Could not re-read the transcript after the provider switch: ${error}`,
        )
      }
    }

    this.postModels()
    this.output.appendLine(
      `Switched model provider to ${providerId || 'default'} (${modelId}).`,
    )

    await this.sessionSwitch.catch(() => {})
    this.sessionSwitch = null
    void this.ensureSession()
  }

  /** Command palette entry point: pick a model from a quick pick. */
  async pickModel() {
    this.loadProviderConfig()
    const items = []
    for (const group of this.modelGroups()) {
      items.push({ label: group.label, kind: vscode.QuickPickItemKind.Separator })
      for (const model of group.models) {
        items.push({
          label: model.label,
          description: model.id,
          detail: group.label,
          providerId: group.id,
          modelId: model.id,
        })
      }
    }
    items.push({
      label: '自定义模型…',
      description: '输入任意模型 ID',
      providerId: this.activeProviderId,
      modelId: CUSTOM_MODEL_ID,
    })

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: '选择模型 / 供应商',
      matchOnDescription: true,
      matchOnDetail: true,
    })
    if (!picked || picked.kind === vscode.QuickPickItemKind.Separator) return
    await this.handleSelectModel({
      providerId: picked.providerId,
      modelId: picked.modelId,
    })
  }

  async resolveOpenFile(requested, base) {
    const candidates = []
    if (path.isAbsolute(requested)) {
      candidates.push(requested)
    } else {
      if (base) candidates.push(path.resolve(base, requested))
      for (const folder of vscode.workspace.workspaceFolders || []) {
        candidates.push(path.resolve(folder.uri.fsPath, requested))
      }
    }
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate
    }
    if (!path.isAbsolute(requested)) {
      const normalized = requested.replace(/\\/g, '/').replace(/^\.\//, '')
      const basename = normalized.split('/').pop()
      if (basename) {
        const pattern = `**/${basename.replace(/[\\*?[\]{}()]/g, '\\$&')}`
        const matches = await vscode.workspace.findFiles(pattern, undefined, 50)
        const compare = value =>
          process.platform === 'win32' ? value.toLowerCase() : value
        const suffix = `/${compare(normalized)}`
        const exact = matches.find(uri =>
          compare(uri.fsPath.replace(/\\/g, '/')).endsWith(suffix),
        )
        const picked =
          exact ||
          (normalized.includes('/')
            ? undefined
            : matches
                .slice()
                .sort((a, b) => a.fsPath.length - b.fsPath.length)[0])
        if (picked) return picked.fsPath
      }
    }
    return candidates[0] || requested
  }

  async handleOpenFile(message) {
    const requested = String(message.path || '')
    if (!requested) return
    const config = readConfig()
    const absolute = await this.resolveOpenFile(requested, pickCwd(config))
    try {
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(absolute),
      )
      const maxLine = Math.max(0, document.lineCount - 1)
      const line = Number.isFinite(message.line)
        ? Math.min(Math.max(0, message.line - 1), maxLine)
        : 0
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

  /**
   * Insert `@file` / `@file#Lx-y` reference text into the chat composer.
   * Queued until a surface is ready; the CLI expands the reference when the
   * next prompt is processed, so no session is required here.
   */
  appendToComposer(text) {
    const value = typeof text === 'string' ? text.trim() : ''
    if (!value) return
    const ready = [...this.surfaces].filter(surface => surface.ready)
    if (ready.length === 0) {
      this.pendingComposerText.push(value)
      return
    }
    for (const surface of ready) {
      surface.post({ type: 'appendComposer', text: value })
    }
  }

  flushComposerTo(surface) {
    if (this.pendingComposerText.length === 0) return
    const queued = this.pendingComposerText
    this.pendingComposerText = []
    for (const text of queued) {
      surface.post({ type: 'appendComposer', text })
    }
  }

  /** Explorer context menu: add the clicked file/folder to the composer. */
  async addFileToComposer(resource) {
    const uri =
      resource instanceof vscode.Uri
        ? resource
        : vscode.window.activeTextEditor
          ? vscode.window.activeTextEditor.document.uri
          : undefined
    if (!uri || uri.scheme !== 'file') return
    const mention = mentionForFile(uri.fsPath, this.sessionCwd())
    if (!mention) return
    await this.revealDefault()
    this.appendToComposer(mention)
  }

  /** Editor context menu: add the selected lines to the composer. */
  async addSelectionToComposer() {
    const editor = vscode.window.activeTextEditor
    if (!editor || editor.selection.isEmpty) return
    const document = editor.document
    const { start, end } = editor.selection
    // A selection ending at column 0 does not include that line.
    const lastLine =
      end.character === 0 && end.line > start.line ? end.line : end.line + 1
    let text = ''
    if (document.uri.scheme === 'file') {
      text = mentionForSelection(
        document.uri.fsPath,
        this.sessionCwd(),
        start.line + 1,
        lastLine,
      )
    } else {
      const selected = document.getText(editor.selection)
      if (!selected.trim()) return
      const fence = '```'
      text = `${fence}${document.languageId || ''}\n${selected.replace(/\s+$/, '')}\n${fence}`
    }
    if (!text) return
    await this.revealDefault()
    this.appendToComposer(text)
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
    this.stopRequested = false
    this.turnActive = false
    this.discardQueuedMessages()
    const closing = this.session
      ? this.session.close().catch(() => {})
      : Promise.resolve()
    this.session = undefined
    this.stderrTail = []
    this.pendingToolUses = new Map()
    this.deleteTargets = new Set()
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
    this.deleteTargets = new Set()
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
    this.acceptedDeletions.clear()
    this.snapshotCache.clear()
    this.fireChangeLenses()
  }

  /** Workspace-storage key holding one session's accepted review state. */
  reviewStateStorageKey(sessionId) {
    return `foolcode.reviewState.${sessionId}`
  }

  /**
   * Persist which files/hunks of the current session were accepted. Stored per
   * session so resuming a conversation does not bring accepted work back for
   * review. Baseline content is kept (up to a cap) so the diff stays exact.
   */
  persistReviewState() {
    // Coalesce synchronous batches (acceptAllChanges accepts file by file):
    // one write with the final state avoids an out-of-order write race.
    if (!this.sessionId || this.reviewStateWritePending) return
    this.reviewStateWritePending = true
    queueMicrotask(() => {
      this.reviewStateWritePending = false
      const sessionId = this.sessionId
      if (!sessionId) return
      const value = serializeReviewState(
        this.acceptedHunks,
        this.acceptedBaselines,
        this.acceptedDeletions,
      )
      const empty =
        value.acceptedHunks.length === 0 &&
        value.acceptedFiles.length === 0 &&
        value.acceptedDeletions.length === 0
      void this.context.workspaceState.update(
        this.reviewStateStorageKey(sessionId),
        empty ? undefined : value,
      )
    })
  }

  /**
   * Replace the in-memory review state with what was persisted for this
   * session. Runs on resume, after the state was rebuilt from the transcript.
   */
  loadReviewState(sessionId) {
    this.clearReviewState()
    if (!sessionId) return
    const stored = this.context.workspaceState.get(
      this.reviewStateStorageKey(sessionId),
    )
    if (!stored) return
    const restored = restoreReviewState(stored, filePath =>
      fs.readFileSync(filePath, 'utf8'),
    )
    this.acceptedHunks = restored.acceptedHunks
    this.acceptedBaselines = restored.acceptedBaselines
    this.acceptedDeletions = restored.acceptedDeletions
    this.fireChangeLenses()
  }

  postChanges() {
    this.post(
      { type: 'changes', files: this.changesForWebview() },
      false,
    )
    this.fireChangeLenses()
  }

  /** Forget the cached git status and re-post the changed-files list. */
  refreshChangesFromGit() {
    this.gitStatusCache = null
    this.postChanges()
  }

  /**
   * The changed-files list as the webview sees it.
   *
   * Deletions are resolved here: the tracker only knows which paths a Bash
   * command may have removed, and a file that disappeared after being edited
   * has to be reported as deleted instead of as a stale edit.
   */
  changesForWebview() {
    this.mergeChangeKeys()
    this.resolveDeletions()
    this.mergeGitChanges()
    return summarizeChanges(this.changes)
  }

  /**
   * Fold change keys that describe the same file into one entry.
   *
   * A path reaches the tracker spelled one way per tool call, and Git Bash
   * (`/d/project/x`) and Windows (`d:\project\x`) spellings are the same file.
   * Keys become the resolved absolute path - what the rest of the review flow
   * already works with - so the file is listed once instead of once per
   * spelling.
   */
  mergeChangeKeys() {
    const cwd = this.sessionCwd()
    const merged = new Map()
    for (const [key, entry] of [...this.changes]) {
      const absolute = this.changeAbsolutePath(key, cwd)
      const mergeKey = baselineKey(absolute)
      const existing = merged.get(mergeKey)
      if (!existing) {
        merged.set(mergeKey, { key: absolute, entry: { ...entry, path: absolute } })
        continue
      }
      existing.entry.added += entry.added || 0
      existing.entry.removed += entry.removed || 0
      existing.entry.edits += entry.edits || 0
    }
    // Rebuild in place: other code may still hold this Map.
    this.changes.clear()
    for (const { key, entry } of merged.values()) {
      this.changes.set(key, entry)
    }
  }

  /** Mark tracked files that are gone, and expand pending delete targets. */
  resolveDeletions() {
    const cwd = this.sessionCwd()
    for (const [key, entry] of [...this.changes.entries()]) {
      const absolute = this.changeAbsolutePath(key, cwd)
      if (fs.existsSync(absolute)) {
        if (entry.deleted) entry.deleted = false
        continue
      }
      if (this.acceptedDeletions.has(baselineKey(absolute))) {
        this.changes.delete(key)
        continue
      }
      // Counting the removed lines reads git, so only do it once per deletion.
      if (!entry.deleted) this.markDeleted(entry, absolute)
    }

    if (this.deleteTargets.size === 0) return
    const targets = [...this.deleteTargets]
    this.deleteTargets.clear()
    for (const target of targets) {
      const absolute = this.changeAbsolutePath(target, cwd)
      // git knows the tracked files under a path that is already gone; the
      // tracker knows the ones this session created. Anything else (temp
      // files, build output) would only add noise to the review list.
      const candidates = new Set(this.gitTrackedPaths(target, cwd))
      if (!isGlobPattern(target)) {
        if (this.findChangeKey(absolute)) candidates.add(absolute)
        for (const key of this.changes.keys()) {
          const tracked = this.changeAbsolutePath(key, cwd)
          if (isUnder(tracked, absolute)) candidates.add(tracked)
        }
      }
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) continue
        if (this.acceptedDeletions.has(baselineKey(candidate))) continue
        this.addDeletedEntry(candidate)
      }
    }
  }

  /**
   * Add working-tree changes the tracker never saw.
   *
   * The tracker only records edits made through the Edit/Write tools. Files
   * changed any other way - patched from Bash (`sed`, `python`, redirects) or
   * edited by the user directly - are missing from the list even though git
   * reports them, which made it disagree with VS Code's Source Control view.
   * Diff them against the same baseline the review flow uses and add whatever
   * is still pending.
   */
  mergeGitChanges() {
    for (const change of this.gitWorkingTreeChanges()) {
      const absolute = change.absolute
      // Already tracked: its counts came from the editing tool itself.
      if (this.findChangeKey(absolute)) continue
      const key = baselineKey(absolute)

      if (!fs.existsSync(absolute)) {
        if (!change.deleted) continue
        if (this.acceptedDeletions.has(key)) continue
        this.addDeletedEntry(absolute)
        continue
      }

      let current
      try {
        current = fs.readFileSync(absolute, 'utf8')
      } catch {
        continue
      }
      // The user accepted exactly this content already: do not bring it back
      // just because it still differs from HEAD (Accept never commits).
      const accepted = this.acceptedBaselines.get(key)
      if (accepted !== undefined && current === accepted) continue

      let added
      let removed
      const base = this.diffBase(absolute)
      if (base) {
        // A baseline the session owns (accepted content or its first
        // checkpoint): count the pending hunks against it.
        const hunks = computeHunks(base.content, current)
        if (hunks.length === 0) continue
        added = hunks.reduce((sum, hunk) => sum + hunk.newLines, 0)
        removed = hunks.reduce((sum, hunk) => sum + hunk.oldLines, 0)
      } else if (change.stat) {
        added = change.stat.added
        removed = change.stat.removed
      } else {
        // Untracked: git has nothing to compare against, so the whole file is
        // new.
        added = countLines(current)
        removed = 0
      }
      this.changes.set(absolute, {
        path: absolute,
        added,
        removed,
        edits: 0,
      })
    }
  }

  /**
   * Files git sees as changed in the working tree, as absolute paths.
   *
   * `git status` costs tens of milliseconds, and the list is re-posted after
   * every tool result, so the result is reused briefly. A stale-by-under-a-
   * second list is corrected by the next post; tracked edits do not wait on
   * this path at all.
   *
   * @returns {Array<{absolute: string, untracked: boolean, deleted: boolean, stat?: {added: number, removed: number}}>}
   */
  gitWorkingTreeChanges() {
    const cwd = this.sessionCwd()
    const now = Date.now()
    if (
      this.gitStatusCache &&
      this.gitStatusCache.cwd === cwd &&
      now - this.gitStatusCache.at < 1000
    ) {
      return this.gitStatusCache.changes
    }

    let root
    try {
      root = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      this.gitStatusCache = { cwd, at: now, changes: [] }
      return []
    }

    const gitOptions = {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    }

    let statusOutput = ''
    try {
      statusOutput = execFileSync(
        'git',
        [
          '-C',
          root,
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=normal',
        ],
        gitOptions,
      )
    } catch {
      this.gitStatusCache = { cwd, at: now, changes: [] }
      return []
    }

    // Line counts come from git: the review diff gives up on large files and
    // reports the whole file as changed.
    let numstatOutput = ''
    try {
      numstatOutput = execFileSync(
        'git',
        ['-C', root, 'diff', 'HEAD', '--numstat', '-z', '--no-renames'],
        gitOptions,
      )
    } catch {
      numstatOutput = ''
    }
    const stats = parseNumstatZ(numstatOutput)

    const changes = parsePorcelainZ(statusOutput).map(entry => ({
      absolute: path.resolve(root, entry.path),
      untracked: entry.untracked,
      deleted: entry.deleted,
      stat: stats.get(entry.path),
    }))
    this.gitStatusCache = { cwd, at: now, changes }
    return changes
  }

  /** Tracked paths matching a pathspec (index and HEAD), as absolute paths. */
  gitTrackedPaths(target, cwd) {
    let root
    try {
      root = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      return []
    }
    const absolute = this.changeAbsolutePath(target, cwd)
    const relative = path.relative(root, absolute)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return []
    }
    const pathspec = relative.split(path.sep).join('/')
    const paths = new Set()
    for (const args of [
      ['ls-files', '-z', '--full-name', '--', pathspec],
      ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', pathspec],
    ]) {
      try {
        const out = execFileSync('git', ['-C', root, ...args], {
          encoding: 'utf8',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
          maxBuffer: 64 * 1024 * 1024,
        })
        for (const entry of out.split('\0')) {
          if (entry) paths.add(path.resolve(root, entry))
        }
      } catch {
        // Unknown pathspec or a repo without HEAD: nothing to add.
      }
    }
    return [...paths]
  }

  /** Show a file that no longer exists as a deletion. */
  markDeleted(entry, absolute) {
    entry.deleted = true
    entry.added = 0
    entry.removed = this.baselineLineCount(absolute)
  }

  addDeletedEntry(absolute) {
    const key = this.findChangeKey(absolute) || absolute
    const existing = this.changes.get(key)
    if (existing && existing.deleted) return
    const entry = existing || {
      path: key,
      added: 0,
      removed: 0,
      edits: 0,
    }
    this.markDeleted(entry, absolute)
    this.changes.set(key, entry)
  }

  /** Lines the file had before this session touched it. */
  baselineLineCount(absolute) {
    let content
    try {
      const base = this.diffBase(absolute)
      content = base ? base.content : undefined
    } catch {
      content = undefined
    }
    if (content === undefined && this.ideHost) {
      try {
        content = this.ideHost.readGitHeadContent(absolute)
      } catch {
        content = undefined
      }
    }
    return countLines(content || '')
  }

  /**
   * Restore a file from git. Used when the session never edited the file, so
   * it has no file-history backup to restore from.
   *
   * The bytes come from the last state git tracked, so a deletion that was
   * already committed can still be undone, and binary files stay intact. With
   * `allowExisting` a file that still exists (changed outside the session's
   * editing tools) is rewritten to its last tracked content.
   */
  restoreFromGit(absolute, options) {
    const allowExisting = Boolean(options && options.allowExisting)
    if (!this.ideHost) return { ok: false, reason: 'not-a-repo' }
    if (!allowExisting && fs.existsSync(absolute)) {
      return { ok: false, reason: 'exists' }
    }
    let result
    try {
      result = this.ideHost.restoreFileFromGit(absolute)
    } catch (error) {
      this.output.appendLine(`Could not restore ${absolute} from git: ${error}`)
      return { ok: false, reason: 'restore-failed', error: error.message }
    }
    if (!result || !result.ok) {
      this.output.appendLine(
        `Could not restore ${absolute} from git: ${result && result.reason}`,
      )
      return result || { ok: false, reason: 'restore-failed' }
    }
    return { ok: true }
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
    const base = resolveBaseline({
      accepted: this.acceptedBaselines.get(baselineKey(absolute)),
      snapshot: this.changeSnapshot(absolute),
    })
    if (!base) return base
    return this.baselineWithAcceptedHunks(absolute, base)
  }

  /**
   * Apply the hunks the user already accepted to a baseline.
   *
   * Accepting one hunk must remove just that hunk from the diff; the rest stay
   * pending. Without this the open diff kept comparing against the original
   * snapshot, so accepted lines stayed red/green until the whole file was
   * accepted.
   */
  baselineWithAcceptedHunks(absolute, base) {
    const signatures = acceptedSignaturesFor(this.acceptedHunks, absolute)
    if (signatures.size === 0) return base

    let current
    try {
      current = fs.readFileSync(absolute, 'utf8')
    } catch {
      return base
    }

    const beforeLines = splitLines(base.content)
    const afterLines = splitLines(current)
    const hunks = computeHunks(base.content, current)
    const lines = applyAcceptedHunksToLines(
      beforeLines,
      afterLines,
      hunks,
      signatures,
    )
    // No accepted hunk is still present (the file changed again): leave the
    // baseline byte-for-byte as it was.
    if (
      lines.length === beforeLines.length &&
      lines.every((line, index) => line === beforeLines[index])
    ) {
      return base
    }
    const eol = base.content.includes('\r\n') ? '\r\n' : '\n'
    return { ...base, content: lines.join(eol) }
  }

  /**
   * Remember a file's current content as its baseline. The file then shows no
   * differences, and later edits to it are measured against what was accepted
   * rather than against the start of the session.
   */
  acceptFileBaseline(key) {
    const absolute = this.changeAbsolutePath(key, this.sessionCwd())
    const entry = this.changes.get(key)
    if ((entry && entry.deleted) || !fs.existsSync(absolute)) {
      // Accepting a deletion keeps the file gone; remember it so replaying the
      // transcript does not bring it back for review.
      this.acceptedDeletions.add(baselineKey(absolute))
      this.acceptedBaselines.delete(baselineKey(absolute))
    } else {
      try {
        this.acceptedBaselines.set(
          baselineKey(absolute),
          fs.readFileSync(absolute, 'utf8'),
        )
      } catch {
        this.acceptedBaselines.delete(baselineKey(absolute))
      }
    }
    this.clearAcceptedHunksFor(absolute)
    this.persistReviewState()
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
    // Git Bash spells Windows paths `/d/project/x`, which Node would resolve
    // to `<current drive>:\d\project\x`; normalize before judging absoluteness.
    const normalized = normalizeToolPath(filePath)
    return path.isAbsolute(normalized)
      ? path.normalize(normalized)
      : path.resolve(cwd || this.sessionCwd(), normalized)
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
    this.persistReviewState()
    this.fireChangeLenses()
    // The accepted hunk is now part of the baseline, so an open diff has to
    // re-read it (otherwise the lines stay highlighted as changed).
    this.refreshOpenDiff(absolute)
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
      this.persistReviewState()
    } else {
      const entry = this.changes.get(key)
      if (entry) {
        entry.added = remaining.reduce((sum, item) => sum + item.newLines, 0)
        entry.removed = remaining.reduce((sum, item) => sum + item.oldLines, 0)
      }
    }
    this.postChanges()
  }

  /**
   * Drop changed-file entries that already match an accepted baseline.
   *
   * A tool result can land after the user accepted the file (the edit was
   * applied, the result was still queued). Committing it would list work the
   * user already signed off on, so compare the file against its baseline and
   * forget the entry when they are equal.
   */
  pruneAcceptedChanges() {
    if (this.acceptedBaselines.size === 0) return
    const cwd = this.sessionCwd()
    for (const [key] of [...this.changes.entries()]) {
      const absolute = this.changeAbsolutePath(key, cwd)
      if (this.acceptedDeletions.has(baselineKey(absolute))) {
        this.changes.delete(key)
        continue
      }
      const accepted = this.acceptedBaselines.get(baselineKey(absolute))
      if (accepted === undefined) continue
      try {
        if (fs.readFileSync(absolute, 'utf8') === accepted) {
          this.changes.delete(key)
        }
      } catch {
        // Unreadable: leave it to the normal review flow.
      }
    }
  }

  /**
   * Recount `this.changes` against each file's current baseline.
   *
   * Used after rebuilding the tracker from a transcript: the transcript only
   * knows edit inputs, not what the user already accepted. Files that match
   * their baseline have no pending change and are dropped; the rest get the
   * same counts the diff view shows.
   */
  recountChangesFromDisk() {
    for (const [key, entry] of [...this.changes.entries()]) {
      const absolute = this.changeAbsolutePath(key, this.sessionCwd())
      const base = this.diffBase(absolute)
      if (!base) continue
      let current
      try {
        current = fs.readFileSync(absolute, 'utf8')
      } catch {
        // The file is gone: keep it in the list as a deletion unless the user
        // already accepted that deletion.
        if (this.acceptedDeletions.has(baselineKey(absolute))) {
          this.changes.delete(key)
        } else {
          this.markDeleted(entry, absolute)
        }
        continue
      }
      const hunks = computeHunks(base.content, current)
      if (hunks.length === 0) {
        this.changes.delete(key)
        continue
      }
      entry.added = hunks.reduce((sum, hunk) => sum + hunk.newLines, 0)
      entry.removed = hunks.reduce((sum, hunk) => sum + hunk.oldLines, 0)
    }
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
        const absolute = this.changeAbsolutePath(filePath, cwd)
        if (result.ok) {
          restored += 1
          this.changes.delete(filePath)
          this.acceptedDeletions.delete(baselineKey(absolute))
          this.output.appendLine(
            `Restored ${filePath}${result.deleted ? ' (deleted)' : ''}`,
          )
          continue
        }
        // A file this session never edited has no file-history backup, so it
        // can only be restored from git. That covers a deletion (git keeps the
        // last tracked version even after the deletion was committed) and a
        // file listed by the git fallback after a Bash or manual edit.
        if (result.reason === 'no-snapshot') {
          const gitRestore = this.restoreFromGit(absolute, {
            allowExisting: true,
          })
          if (gitRestore.ok) {
            restored += 1
            this.changes.delete(filePath)
            this.acceptedDeletions.delete(baselineKey(absolute))
            this.output.appendLine(`Restored ${filePath} (git history)`)
            continue
          }
          failures.push({ filePath, result: gitRestore })
          continue
        }
        failures.push({ filePath, result })
      }
    }

    this.persistReviewState()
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
    return pickCwd(readConfig())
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
        void this.context.workspaceState.update(
          this.reviewStateStorageKey(item.session.sessionId),
          undefined,
        )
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
    // Restore which files/hunks were already accepted in this session, then
    // rebuild the tracker. Without this, every resume brought accepted work
    // back as pending and the transcript's tool-input line counts disagreed
    // with the file on disk.
    this.loadReviewState(info.sessionId)
    this.deleteTargets = new Set()
    this.changes = trackTranscriptItems(items, this.deleteTargets)
    this.recountChangesFromDisk()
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
      { type: 'changes', files: this.changesForWebview() },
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
    this.cancelVoice()
    this.sessionEpoch += 1
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer)
      this.interruptTimer = null
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.statusBar) {
      this.statusBar.hide()
      this.statusBar = undefined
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

/**
 * Native tree drop target. VS Code disables pointer events on webview iframes
 * while dragging resources from its Explorer, so those drags never reach the
 * chat webview. This small view receives them through the tree drag-and-drop
 * API instead and forwards the files to the composer.
 */
function registerAttachmentDropView(context, provider) {
  const DROP_HINT = { id: 'hint' }
  const changed = new vscode.EventEmitter()
  let hintText = '拖文件到这里添加为附件（同步到输入框）'
  const treeProvider = {
    onDidChangeTreeData: changed.event,
    getTreeItem() {
      const item = new vscode.TreeItem(
        hintText,
        vscode.TreeItemCollapsibleState.None,
      )
      item.iconPath = new vscode.ThemeIcon('cloud-upload')
      item.tooltip = '拖放文件到这里，效果等同于输入框的回形针按钮'
      return item
    },
    getChildren(element) {
      return element ? [] : [DROP_HINT]
    },
  }
  const controller = {
    dragMimeTypes: [],
    dropMimeTypes: ['text/uri-list', 'files'],
    async handleDrop(target, dataTransfer) {
      const uris = []
      const uploads = []
      try {
        const uriItem = dataTransfer.get('text/uri-list')
        if (uriItem) {
          const text = await uriItem.asString()
          for (const uri of parseUriList(text)) uris.push(uri)
        }
      } catch {
        // ignore malformed uri lists
      }
      try {
        const filesItem = dataTransfer.get('files')
        if (filesItem) {
          const file = filesItem.asFile ? filesItem.asFile() : undefined
          if (file) {
            if (file.uri) {
              uris.push(file.uri.toString())
            } else if (typeof file.data === 'function') {
              const bytes = await file.data()
              uploads.push({
                name: file.name || 'attachment',
                data: Buffer.from(bytes).toString('base64'),
              })
            }
          }
        }
      } catch {
        // ignore unreadable dropped files
      }
      try {
        const { items, warnings } = await provider.attachmentsFromTargets(
          [],
          uris,
          uploads,
        )
        if (items.length > 0) {
          provider.post({ type: 'attachmentsPicked', items, warnings }, false)
          hintText = `已添加 ${items.length} 个附件，可继续拖入`
        } else if (warnings.length > 0) {
          hintText = warnings[0]
        } else {
          hintText = '未识别到可添加的文件'
        }
      } catch (error) {
        hintText =
          '添加失败：' + (error && error.message ? error.message : error)
      }
      changed.fire(undefined)
      return true
    },
  }
  const view = vscode.window.createTreeView('foolcode.attachmentDropZone', {
    treeDataProvider: treeProvider,
    dragAndDropController: controller,
    showCollapseAll: false,
    canSelectMany: false,
  })
  context.subscriptions.push(view, changed)
}

function activate(context) {
  const output = vscode.window.createOutputChannel(OUTPUT_CHANNEL)
  const provider = new ChatViewProvider(context, output)
  registerAttachmentDropView(context, provider)

  // The status bar carries the heartbeat, so the user sees how long the
  // current turn has been running even when the chat panel is in the
  // background.
  const statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  )
  statusBar.name = 'FoolCode'
  statusBar.text = STATUS_BAR_IDLE_TEXT
  statusBar.tooltip = STATUS_BAR_IDLE_TOOLTIP
  statusBar.command = 'foolcode.openChat'
  statusBar.show()
  provider.statusBar = statusBar
  context.subscriptions.push(statusBar)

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

  // Load the provider list before seeding the model settings: a credential in
  // the settings.json `providers` list is just as valid as one in `.env` or
  // the `env` block, and the first-run template must not overwrite it.
  provider.loadProviderConfig()
  const modelConfig = ensureModelSettings(
    configHome,
    modelEnvCandidates(config),
    message => output.appendLine(message),
  )
  if (modelConfig.created) {
    // Pick up the just-written template so the picker is populated right away.
    provider.loadProviderConfig()
  }
  provider.refreshModelConfig({ created: Boolean(modelConfig.created) })
  if (provider.providers.length > 0) {
    output.appendLine(
      `Model providers: ${provider.providers
        .map(item => item.id)
        .join(', ')}`,
    )
  }
  if (provider.modelConfigNeedsAttention() || modelConfig.needsAttention) {
    provider.showModelConfigPrompt({ created: Boolean(modelConfig.created) })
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
    // An edit saved outside the agent's tools never reaches the tracker, so
    // re-read git on save to keep the changed-files list in step with Source
    // Control. Saving the model settings file also clears the config banner.
    vscode.workspace.onDidSaveTextDocument(document => {
      provider.refreshChangesFromGit()
      const settingsPath = path.join(configHomePath(), 'settings.json')
      if (!samePath(document.uri.fsPath, settingsPath)) return
      provider.loadProviderConfig()
      provider.refreshModelConfig()
      provider.modelErrorReported = false
      provider.postConfig()
      provider.postModels()
      if (!provider.modelConfigNeedsAttention()) {
        provider.post(
          { type: 'notice', text: '模型配置已更新，可以开始对话了。' },
          false,
        )
      }
    }),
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
    vscode.commands.registerCommand('foolcode.selectModel', async () => {
      await provider.revealDefault()
      await provider.pickModel()
    }),
    vscode.commands.registerCommand('foolcode.openModelConfig', async () => {
      await provider.openModelConfig()
    }),
    vscode.commands.registerCommand('foolcode.modelConfigGuide', async () => {
      await provider.openModelConfigGuide()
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
      if (!provider.session) return
      if (provider.discardQueuedMessages() > 0) {
        provider.post(
          { type: 'notice', text: '已取消排队中的消息。' },
          false,
        )
      }
      provider.stopRequested = true
      provider.session.interrupt()
    }),
    vscode.commands.registerCommand('foolcode.addFileToInput', resource =>
      provider.addFileToComposer(resource),
    ),
    vscode.commands.registerCommand('foolcode.addSelectionToInput', () =>
      provider.addSelectionToComposer(),
    ),
    vscode.commands.registerCommand('foolcode.diff.accept', () =>
      ideHost.acceptActiveDiff(),
    ),
    vscode.commands.registerCommand('foolcode.diff.reject', () =>
      ideHost.rejectActiveDiff(),
    ),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('foolcode')) {
        provider.loadProviderConfig()
        if (provider.surfaces.size > 0) {
          provider.postConfig()
          provider.postModels()
        }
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
