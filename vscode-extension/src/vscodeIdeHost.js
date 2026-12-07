'use strict'

/**
 * VS Code implementation of the IDE host used by IdeServer.
 *
 * Provides diagnostics, file opening, tab closing, and diff editors. Diff
 * documents are served from an in-memory TextDocumentContentProvider:
 *   foolcode-diff     interactive diffs opened by the CLI (openDiff)
 *   foolcode-preview  read-only previews shown automatically for edits
 */

const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const {
  resolveBaselineSource,
  BaselineSources,
} = require('./reviewBaseline')

const DIFF_SCHEME = 'foolcode-diff'
const PREVIEW_SCHEME = 'foolcode-preview'

function tabUri(tab) {
  const input = tab && tab.input
  if (!input) return undefined
  if (input instanceof vscode.TabInputTextDiff) return input.modified
  if (input instanceof vscode.TabInputText) return input.uri
  if (input instanceof vscode.TabInputCustom) return input.uri
  if (input instanceof vscode.TabInputNotebook) return input.uri
  return undefined
}

/** Every document a tab holds. A diff tab has a left and a right side. */
function tabUris(tab) {
  const input = tab && tab.input
  if (!input) return []
  if (input instanceof vscode.TabInputTextDiff) {
    return [input.original, input.modified].filter(Boolean)
  }
  const uri = tabUri(tab)
  return uri ? [uri] : []
}

function severityName(severity) {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'Error'
    case vscode.DiagnosticSeverity.Warning:
      return 'Warning'
    case vscode.DiagnosticSeverity.Information:
      return 'Info'
    case vscode.DiagnosticSeverity.Hint:
      return 'Hint'
    default:
      return 'Info'
  }
}

function diagnosticCode(code) {
  if (code === undefined || code === null) return undefined
  if (typeof code === 'object') return String(code.value ?? '')
  return String(code)
}

class VSCodeIdeHost {
  constructor(options) {
    this.workspaceFolders = options.workspaceFolders || []
    this.contents = new Map()
    this.pendingDiffs = new Map()
    this.previewToolUris = new Map()
    // Left side of the working-tree diffs, keyed by document uri. Each entry
    // re-reads its file's baseline on demand, so an accepted file's diff
    // empties out instead of showing a stale snapshot.
    this.baselineSources = new BaselineSources()
    this.contentChanged = new vscode.EventEmitter()
    this.disposables = []
  }

  register() {
    const provider = {
      onDidChange: this.contentChanged.event,
      provideTextDocumentContent: uri => this.provideContent(uri),
    }
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, provider),
      vscode.workspace.registerTextDocumentContentProvider(
        PREVIEW_SCHEME,
        provider,
      ),
      vscode.window.tabGroups.onDidChangeTabs(event =>
        this.handleTabsChanged(event),
      ),
    )
  }

  /**
   * Content of a virtual diff document.
   *
   * Working-tree diffs ask their baseline provider for the current content,
   * so the diff follows the baseline instead of freezing it at open time.
   */
  provideContent(uri) {
    const key = uri.toString()
    const source = this.baselineSources.get(key)
    if (source) {
      const { hasBaseline, content } = resolveBaselineSource(source.provider)
      if (hasBaseline) {
        this.contents.set(key, content)
        return content
      }
    }
    return this.contents.get(key) || ''
  }

  /**
   * Tell VS Code that a file's baseline changed so an open diff re-reads it.
   *
   * @returns {boolean} whether an open diff was refreshed
   */
  refreshBaseline(filePath) {
    const absolute = this.resolvePath(filePath)
    if (!absolute) return false
    let refreshed = false
    for (const source of this.baselineSources.forFile(absolute)) {
      this.contentChanged.fire(source.uri)
      refreshed = true
    }
    return refreshed
  }

  dispose() {
    for (const disposable of this.disposables) {
      try {
        disposable.dispose()
      } catch {
        // ignore
      }
    }
    this.disposables = []
    for (const pending of this.pendingDiffs.values()) {
      pending.resolve([{ type: 'text', text: 'TAB_CLOSED' }])
    }
    this.pendingDiffs.clear()
    this.baselineSources.clear()
    this.contentChanged.dispose()
  }

  resolvePath(input) {
    if (!input) return undefined
    const expanded = input.startsWith('~')
      ? path.join(process.env.USERPROFILE || process.env.HOME || '', input.slice(1))
      : input
    if (path.isAbsolute(expanded)) return path.normalize(expanded)
    const base =
      (this.workspaceFolders.length > 0 ? this.workspaceFolders[0] : undefined) ||
      process.cwd()
    return path.resolve(base, expanded)
  }

  getDiagnostics(args) {
    const wanted = args && args.uri ? String(args.uri) : undefined
    const wantedPath = wanted ? this.uriToPath(wanted) : undefined
    const files = []

    for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
      if (uri.scheme !== 'file') continue
      if (wanted) {
        if (uri.toString() !== wanted && uri.fsPath !== wantedPath && uri.fsPath !== wanted) {
          continue
        }
      }
      if (!wanted && diagnostics.length === 0) continue
      files.push({
        uri: uri.toString(),
        diagnostics: diagnostics.map(diagnostic => ({
          message: diagnostic.message,
          severity: severityName(diagnostic.severity),
          source: diagnostic.source,
          code: diagnosticCode(diagnostic.code),
          range: {
            start: {
              line: diagnostic.range.start.line,
              character: diagnostic.range.start.character,
            },
            end: {
              line: diagnostic.range.end.line,
              character: diagnostic.range.end.character,
            },
          },
        })),
      })
    }

    if (wanted && files.length === 0) {
      const fileUri = wanted.startsWith('file:')
        ? vscode.Uri.parse(wanted)
        : vscode.Uri.file(wantedPath || wanted)
      files.push({ uri: fileUri.toString(), diagnostics: [] })
    }

    return [{ type: 'text', text: JSON.stringify(files) }]
  }

  uriToPath(uri) {
    try {
      if (uri.startsWith('file:')) return vscode.Uri.parse(uri).fsPath
    } catch {
      // ignore
    }
    return uri
  }

  async openFile(args) {
    const filePath = this.resolvePath(args.filePath)
    if (!filePath) throw new Error('filePath is required')
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(filePath),
    )
    const editor = await vscode.window.showTextDocument(document, {
      preview: args.preview !== false,
      preserveFocus: args.makeFrontmost === false,
    })
    if (args.startText) {
      const text = document.getText()
      const start = text.indexOf(args.startText)
      if (start >= 0) {
        let endOffset = start + args.startText.length
        if (args.endText) {
          const endIndex = text.indexOf(
            args.endText,
            start + args.startText.length,
          )
          if (endIndex >= 0) endOffset = endIndex + args.endText.length
        }
        const from = document.positionAt(start)
        const to = document.positionAt(endOffset)
        editor.selection = new vscode.Selection(from, to)
        editor.revealRange(
          new vscode.Range(from, to),
          vscode.TextEditorRevealType.InCenter,
        )
      }
    }
    return [{ type: 'text', text: `Opened ${filePath}` }]
  }

  closeTab(args) {
    const wanted = String((args && args.tab_name) || '')
    if (!wanted) return [{ type: 'text', text: 'TAB_NOT_FOUND' }]
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tabUri(tab)
        const label = tab.label || ''
        if (
          label === wanted ||
          (uri && (uri.fsPath === wanted || uri.fsPath.endsWith(wanted) || path.basename(uri.fsPath) === wanted))
        ) {
          void vscode.window.tabGroups.close(tab)
          return [{ type: 'text', text: 'TAB_CLOSED' }]
        }
      }
    }
    return [{ type: 'text', text: 'TAB_NOT_FOUND' }]
  }

  async closeAllDiffTabs() {
    const tabs = []
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tabUri(tab)
        if (uri && (uri.scheme === DIFF_SCHEME || uri.scheme === PREVIEW_SCHEME)) {
          tabs.push(tab)
        }
      }
    }
    for (const tab of tabs) {
      await vscode.window.tabGroups.close(tab)
    }
    return [{ type: 'text', text: 'TABS_CLOSED' }]
  }

  async openDiff(args) {
    const oldPath = this.resolvePath(args.old_file_path || args.new_file_path)
    const newPath = this.resolvePath(args.new_file_path || args.old_file_path)
    if (!oldPath && !newPath) throw new Error('old_file_path or new_file_path is required')

    const rightUri = this.makeDiffUri(newPath || oldPath)
    const content =
      typeof args.new_file_contents === 'string'
        ? args.new_file_contents
        : newPath && fs.existsSync(newPath)
          ? fs.readFileSync(newPath, 'utf8')
          : ''
    this.contents.set(rightUri.toString(), content)

    const leftUri = this.makeLeftUri(oldPath || newPath)
    const title =
      args.tab_name ||
      `FoolCode: ${path.basename(newPath || oldPath)}`

    const promise = new Promise(resolve => {
      this.pendingDiffs.set(rightUri.toString(), { resolve })
    })
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      title,
      { preview: false },
    )
    return promise
  }

  makeDiffUri(filePath) {
    return vscode.Uri.from({
      scheme: DIFF_SCHEME,
      path: `/${randomUUID()}/${path.basename(filePath || 'diff')}`,
    })
  }

  makeLeftUri(filePath) {
    if (filePath && fs.existsSync(filePath)) return vscode.Uri.file(filePath)
    const uri = vscode.Uri.from({
      scheme: DIFF_SCHEME,
      path: `/${randomUUID()}/empty`,
    })
    this.contents.set(uri.toString(), '')
    return uri
  }

  /**
   * Show a read-only diff preview for an Edit/Write tool call. Returns the
   * right-hand URI so the caller can close the tab later (e.g. on deny).
   */
  async openPreviewDiff(input, toolUseId) {
    if (!input || typeof input !== 'object') return undefined
    const filePath = this.resolvePath(
      input.file_path || input.filePath || input.path,
    )
    if (!filePath) return undefined
    if (toolUseId && this.previewToolUris.has(toolUseId)) return undefined

    let before = ''
    try {
      before = fs.readFileSync(filePath, 'utf8')
    } catch {
      before = ''
    }

    let after
    if (typeof input.content === 'string') {
      after = input.content
    } else if (
      typeof input.old_string === 'string' &&
      typeof input.new_string === 'string'
    ) {
      if (input.replace_all) {
        after = before.split(input.old_string).join(input.new_string)
      } else {
        const index = before.indexOf(input.old_string)
        if (index < 0) return undefined
        after =
          before.slice(0, index) +
          input.new_string +
          before.slice(index + input.old_string.length)
      }
    } else {
      return undefined
    }

    const rightUri = vscode.Uri.from({
      scheme: PREVIEW_SCHEME,
      path: `/${randomUUID()}/${path.basename(filePath)}`,
    })
    const key = rightUri.toString()
    this.contents.set(key, after)
    if (toolUseId) this.previewToolUris.set(toolUseId, key)

    await vscode.commands.executeCommand(
      'vscode.diff',
      this.makeLeftUri(filePath),
      rightUri,
      `FoolCode: ${path.basename(filePath)} (proposed)`,
      { preview: true },
    )
    return key
  }

  /**
   * Diff a file's working-tree contents against a baseline. Used by the chat's
   * changed-files list; falls back to git HEAD when no baseline is supplied,
   * and to opening the file outside a git checkout or for binary content.
   *
   * `baselineSource` may be a plain string or a function returning the file's
   * current baseline. A function is re-read whenever the baseline changes, so
   * accepting the file empties the diff instead of leaving a stale snapshot
   * on screen.
   */
  async openWorkingTreeDiff(filePath, baselineSource) {
    const absolute = this.resolvePath(filePath)
    if (!absolute) return false
    const exists = fs.existsSync(absolute)

    const { hasBaseline, content } = resolveBaselineSource(baselineSource)
    const before = hasBaseline ? content : this.readGitHeadContent(absolute)
    if (before === undefined || before.includes('\u0000')) {
      if (!exists) {
        void vscode.window.showWarningMessage(
          `FoolCode: 文件已删除，且没有可用的修改前内容: ${absolute}`,
        )
        return false
      }
      await vscode.window.showTextDocument(vscode.Uri.file(absolute), {
        preview: true,
      })
      return true
    }

    const leftUri = vscode.Uri.from({
      scheme: PREVIEW_SCHEME,
      path: `/${randomUUID()}/before-${path.basename(absolute)}`,
    })
    this.contents.set(leftUri.toString(), before)
    if (typeof baselineSource === 'function') {
      this.baselineSources.set(leftUri.toString(), {
        uri: leftUri,
        filePath: absolute,
        provider: baselineSource,
      })
    }
    // A deleted file has no working-tree side, so diff the baseline against an
    // empty document instead of refusing to open.
    let rightUri = vscode.Uri.file(absolute)
    if (!exists) {
      rightUri = vscode.Uri.from({
        scheme: PREVIEW_SCHEME,
        path: `/${randomUUID()}/deleted-${path.basename(absolute)}`,
      })
      this.contents.set(rightUri.toString(), '')
    }
    const label = !exists
      ? '已删除'
      : hasBaseline
        ? '本次会话的改动'
        : 'working tree'
    await vscode.commands.executeCommand(
      'vscode.diff',
      leftUri,
      rightUri,
      `FoolCode: ${path.basename(absolute)} (${label})`,
      { preview: true },
    )
    return true
  }

  /**
   * Content of filePath at HEAD. Returns undefined outside a git repo and an
   * empty string when the file is not tracked at HEAD (new/untracked).
   */
  readGitHeadContent(filePath) {
    const dir = path.dirname(filePath)
    let root
    try {
      root = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      return undefined
    }

    const relative = path.relative(root, filePath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return undefined
    }

    const gitPath = relative.split(path.sep).join('/')
    try {
      return execFileSync('git', ['-C', root, 'show', `HEAD:${gitPath}`], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024,
      })
    } catch {
      return ''
    }
  }

  closePreviewForTool(toolUseId) {
    const key = this.previewToolUris.get(toolUseId)
    if (!key) return
    this.previewToolUris.delete(toolUseId)
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = tabUri(tab)
        if (uri && uri.toString() === key) {
          void vscode.window.tabGroups.close(tab)
          return
        }
      }
    }
  }

  async executeCode() {
    throw new Error(
      'executeCode is only available for Jupyter notebooks, which this extension does not drive.',
    )
  }

  handleTabsChanged(event) {
    for (const tab of event.closed) {
      for (const uri of tabUris(tab)) {
        if (uri.scheme !== DIFF_SCHEME && uri.scheme !== PREVIEW_SCHEME) continue
        const key = uri.toString()
        const pending = this.pendingDiffs.get(key)
        if (pending) {
          this.pendingDiffs.delete(key)
          pending.resolve([{ type: 'text', text: 'TAB_CLOSED' }])
        }
        this.contents.delete(key)
        this.baselineSources.delete(key)
      }
    }
  }

  activeDiff() {
    const group = vscode.window.tabGroups.activeTabGroup
    const tab = group && group.activeTab
    if (!tab || !(tab.input instanceof vscode.TabInputTextDiff)) return undefined
    const modified = tab.input.modified
    if (modified.scheme !== DIFF_SCHEME) return undefined
    return { tab, modified, key: modified.toString() }
  }

  async acceptActiveDiff() {
    const active = this.activeDiff()
    if (!active) return
    const content = this.contents.get(active.key) || ''
    const pending = this.pendingDiffs.get(active.key)
    if (pending) {
      this.pendingDiffs.delete(active.key)
      pending.resolve([
        { type: 'text', text: 'FILE_SAVED' },
        { type: 'text', text: content },
      ])
    }
    await vscode.window.tabGroups.close(active.tab)
  }

  async rejectActiveDiff() {
    const active = this.activeDiff()
    if (!active) return
    const pending = this.pendingDiffs.get(active.key)
    if (pending) {
      this.pendingDiffs.delete(active.key)
      pending.resolve([{ type: 'text', text: 'DIFF_REJECTED' }])
    }
    await vscode.window.tabGroups.close(active.tab)
  }
}

module.exports = {
  VSCodeIdeHost,
  DIFF_SCHEME,
  PREVIEW_SCHEME,
}
