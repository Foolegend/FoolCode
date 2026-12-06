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

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

function addChange(changes, filePath, added, removed) {
  if (!filePath) return
  const entry = changes.get(filePath) || {
    path: filePath,
    added: 0,
    removed: 0,
    edits: 0,
  }
  entry.added += Math.max(0, added || 0)
  entry.removed += Math.max(0, removed || 0)
  entry.edits += 1
  changes.set(filePath, entry)
}

/** Record one tool_use call. Unknown tools are ignored. */
function trackToolUse(changes, name, input) {
  if (!changes || !input || typeof input !== 'object') return changes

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
      EDIT_TOOLS.has(block.name)
    ) {
      pending.set(block.id, { name: block.name, input: block.input })
    }
  }
  return pending
}

/** Commit finished edit calls whose tool_result arrived without an error. */
function commitToolResults(changes, pending, message) {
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
    trackToolUse(changes, call.name, call.input)
  }
  return changes
}

/**
 * Rebuild the change summary from replay items loaded out of a transcript
 * (the shape produced by sessionHistory.loadTranscriptItems).
 */
function trackTranscriptItems(items) {
  const changes = new Map()
  const pending = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.type !== 'event' || !item.event) continue
    if (item.event.type === 'assistant') {
      trackPendingToolUses(pending, item.event)
    } else if (item.event.type === 'user') {
      commitToolResults(changes, pending, item.event)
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
  trackToolUse,
  trackAssistantMessage,
  trackPendingToolUses,
  commitToolResults,
  trackTranscriptItems,
  summarizeChanges,
}
