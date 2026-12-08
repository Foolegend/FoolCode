'use strict'

/**
 * Tracks files modified by the agent during a conversation.
 *
 * The webview cannot read the filesystem, so the extension watches the CLI's
 * assistant messages for Edit/Write/MultiEdit/NotebookEdit tool calls and
 * keeps a per-file summary. Line counts are estimated from the tool input:
 * edit inputs describe exactly which lines were inserted and removed, and
 * Write content is counted as additions (the previous content is unknown).
 *
 * This module has no dependency on `vscode` so it can be tested headlessly.
 */

function countLines(value) {
  if (typeof value !== 'string' || value.length === 0) return 0
  return value.split('\n').length
}

function filePathFromInput(input) {
  if (!input || typeof input !== 'object') return ''
  for (const key of ['file_path', 'filePath', 'notebook_path', 'path']) {
    if (typeof input[key] === 'string' && input[key]) return input[key]
  }
  return ''
}

/**
 * Rewrite a path an agent passed in a tool call into something Node can stat.
 *
 * Under Git Bash / MSYS a Windows path is spelled `/d/project/x`, which Node
 * reads as "current drive + \d\project\x" - a directory that does not exist,
 * so the review list reported a file that is right there as deleted. Only
 * win32 rewrites it: on POSIX `/d/project/x` is a real absolute path and is
 * left alone, and `//server/share` stays UNC because the drive letter must be
 * the only thing between the leading slash and the next separator.
 *
 * @param {string} filePath
 * @param {string} [platform] defaults to the host platform
 */
function normalizeToolPath(filePath, platform = process.platform) {
  if (platform !== 'win32' || typeof filePath !== 'string') return filePath
  const match = /^\/([A-Za-z])(\/|$)/.exec(filePath)
  if (!match) return filePath
  const rest = filePath.slice(2).replace(/\//g, '\\')
  return `${match[1]}:${rest || '\\'}`
}

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

// Bash is tracked too: deletions happen there, and a deleted file has to show
// up in the changed-files list just like an edited one.
const TRACKED_TOOLS = new Set([...EDIT_TOOLS, 'Bash'])

// Commands whose non-flag arguments are paths that may disappear. `rm` is the
// POSIX spelling; the rest are the Windows cmd and PowerShell ones.
const DELETE_COMMANDS = new Set(['rm', 'del', 'erase', 'rd', 'rmdir'])
const WINDOWS_DELETE_COMMANDS = new Set(['del', 'erase', 'rd', 'rmdir'])
const POWERSHELL_DELETE_COMMANDS = new Set(['remove-item', 'ri'])

/** Split on ; && || | and newlines, ignoring separators inside quotes. */
function splitCommandSegments(command) {
  const segments = []
  let current = ''
  let quote = ''
  for (let index = 0; index < command.length; index++) {
    const char = command[index]
    if (quote) {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    const isSeparator =
      char === ';' ||
      char === '\n' ||
      char === '|' ||
      (char === '&' && command[index + 1] === '&')
    if (isSeparator) {
      if (char === '&') index++
      segments.push(current)
      current = ''
      continue
    }
    current += char
  }
  segments.push(current)
  return segments
}

/** Split one segment into words, honouring quotes and escaped spaces. */
function tokenizeSegment(segment) {
  const tokens = []
  let current = ''
  let started = false
  let quote = ''
  for (let index = 0; index < segment.length; index++) {
    const char = segment[index]
    if (quote) {
      if (char === quote) {
        quote = ''
        continue
      }
      current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (char === '\\' && /[\s"']/.test(segment[index + 1] || '')) {
      current += segment[++index]
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (started) tokens.push(current)
  return tokens
}

function commandName(token) {
  return String(token || '')
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')
}

/**
 * Paths a shell command may delete. Directories and globs are kept as written:
 * the caller expands them against git and the already-tracked files, because
 * by the time the tool result arrives the directory is gone.
 */
function deleteTargetsFromCommand(command) {
  const targets = new Set()
  for (const segment of splitCommandSegments(String(command || ''))) {
    // Command substitutions and backticks hide the real paths.
    if (/\$\(|`/.test(segment)) continue
    const tokens = tokenizeSegment(segment)
    let index = 0
    // Skip leading VAR=value assignments.
    while (
      index < tokens.length &&
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])
    ) {
      index++
    }
    const head = commandName(tokens[index])
    let rest
    let windows = false
    if (head === 'git') {
      if (commandName(tokens[index + 1]) !== 'rm') continue
      rest = tokens.slice(index + 2)
    } else if (DELETE_COMMANDS.has(head)) {
      windows = WINDOWS_DELETE_COMMANDS.has(head)
      rest = tokens.slice(index + 1)
    } else if (POWERSHELL_DELETE_COMMANDS.has(head)) {
      rest = tokens.slice(index + 1)
    } else {
      continue
    }

    const add = token => {
      if (!token || token === '--') return
      // cmd flags (/s /q); POSIX `rm` paths may legitimately start with `/`.
      if (windows && token.startsWith('/')) return
      // Redirections and substitutions we cannot resolve.
      if (/[<>$`]/.test(token)) return
      targets.add(token)
    }

    for (let position = 0; position < rest.length; position++) {
      const token = rest[position]
      if (token.startsWith('-')) {
        // PowerShell's -Path takes the path as its value.
        if (/^-path$/i.test(token) && position + 1 < rest.length) {
          add(rest[++position])
        }
        continue
      }
      add(token)
    }
  }
  return [...targets]
}

function addChange(changes, filePath, added, removed) {
  // Key on the normalized path so the same file spelled two ways (`/d/x` and
  // `d:\x`) accumulates into one entry instead of two.
  const key = normalizeToolPath(filePath)
  if (!key) return
  const entry = changes.get(key) || {
    path: key,
    added: 0,
    removed: 0,
    edits: 0,
  }
  entry.added += Math.max(0, added || 0)
  entry.removed += Math.max(0, removed || 0)
  entry.edits += 1
  changes.set(key, entry)
}

/**
 * Record one tool_use call. Unknown tools are ignored.
 *
 * `deletions` is an optional Set that collects the paths a Bash command may
 * delete; the caller resolves them against the filesystem.
 */
function trackToolUse(changes, name, input, deletions) {
  if (!changes || !input || typeof input !== 'object') return changes

  if (name === 'Bash') {
    if (!deletions) return changes
    for (const target of deleteTargetsFromCommand(input.command)) {
      deletions.add(target)
    }
    return changes
  }

  if (name === 'Edit') {
    const filePath = filePathFromInput(input)
    addChange(
      changes,
      filePath,
      countLines(input.new_string),
      countLines(input.old_string),
    )
    return changes
  }

  if (name === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? input.edits : []
    let added = 0
    let removed = 0
    for (const edit of edits) {
      if (!edit || typeof edit !== 'object') continue
      added += countLines(edit.new_string)
      removed += countLines(edit.old_string)
    }
    addChange(changes, filePathFromInput(input), added, removed)
    return changes
  }

  if (name === 'Write') {
    addChange(changes, filePathFromInput(input), countLines(input.content), 0)
    return changes
  }

  if (name === 'NotebookEdit') {
    addChange(
      changes,
      filePathFromInput(input),
      countLines(input.new_source),
      0,
    )
  }
  return changes
}

/** Record every edit tool call in an assistant message (live or replayed). */
function trackAssistantMessage(changes, message) {
  if (!changes || !message || message.type !== 'assistant') return changes
  const content =
    message.message && Array.isArray(message.message.content)
      ? message.message.content
      : []
  for (const block of content) {
    if (block && block.type === 'tool_use') {
      trackToolUse(changes, block.name, block.input)
    }
  }
  return changes
}

/**
 * Remember edit tool calls from an assistant message until their tool result
 * arrives. Tools that are denied or interrupted never return a successful
 * result, so they do not inflate the changed-file list.
 */
function trackPendingToolUses(pending, message) {
  if (!pending || !message || message.type !== 'assistant') return pending
  const content =
    message.message && Array.isArray(message.message.content)
      ? message.message.content
      : []
  for (const block of content) {
    if (
      block &&
      block.type === 'tool_use' &&
      block.id &&
      TRACKED_TOOLS.has(block.name)
    ) {
      pending.set(block.id, { name: block.name, input: block.input })
    }
  }
  return pending
}

/** Commit finished edit calls whose tool_result arrived without an error. */
function commitToolResults(changes, pending, message, deletions) {
  if (!changes || !pending || !message) return changes
  const content =
    message.message && Array.isArray(message.message.content)
      ? message.message.content
      : []
  for (const block of content) {
    if (!block || block.type !== 'tool_result') continue
    const call = pending.get(block.tool_use_id)
    if (!call) continue
    pending.delete(block.tool_use_id)
    if (block.is_error) continue
    trackToolUse(changes, call.name, call.input, deletions)
  }
  return changes
}

/**
 * Rebuild the change summary from replay items loaded out of a transcript
 * (the shape produced by sessionHistory.loadTranscriptItems).
 *
 * `deletions` is an optional Set that collects the paths Bash commands in the
 * transcript may have deleted.
 */
function trackTranscriptItems(items, deletions) {
  const changes = new Map()
  const pending = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.type !== 'event' || !item.event) continue
    if (item.event.type === 'assistant') {
      trackPendingToolUses(pending, item.event)
    } else if (item.event.type === 'user') {
      commitToolResults(changes, pending, item.event, deletions)
    }
  }
  return changes
}

function summarizeChanges(changes) {
  if (!changes) return []
  return [...changes.values()].map(entry => ({ ...entry }))
}

module.exports = {
  countLines,
  normalizeToolPath,
  deleteTargetsFromCommand,
  trackToolUse,
  trackAssistantMessage,
  trackPendingToolUses,
  commitToolResults,
  trackTranscriptItems,
  summarizeChanges,
}
