'use strict'

/**
 * Long-turn heartbeat: tracks how long the current turn has been running,
 * what it is doing right now, and how long it has been since the last
 * activity. The extension posts a snapshot on a timer so the user can tell
 * "still working" from "hung" without staring at the transcript.
 *
 * Pure logic on purpose — no vscode API here, so it can be unit tested.
 */

/** Longest tool label we show; longer values are truncated. */
const LABEL_LIMIT = 48

function createHeartbeatState() {
  return {
    active: false,
    startedAt: 0,
    lastActivityAt: 0,
    tools: new Map(),
  }
}

function startTurn(state, now = Date.now()) {
  if (!state) return state
  state.active = true
  state.startedAt = now
  state.lastActivityAt = now
  state.tools.clear()
  return state
}

function endTurn(state) {
  if (!state) return state
  state.active = false
  state.startedAt = 0
  state.lastActivityAt = 0
  state.tools.clear()
  return state
}

/** Any CLI message counts as activity: it proves the turn is not stuck. */
function noteActivity(state, now = Date.now()) {
  if (!state || !state.active) return state
  state.lastActivityAt = now
  return state
}

function toolStarted(state, tool, now = Date.now()) {
  if (!state || !state.active || !tool || !tool.id) return state
  state.tools.set(tool.id, {
    name: String(tool.name || 'tool'),
    label: String(tool.label || '').slice(0, LABEL_LIMIT),
  })
  noteActivity(state, now)
  return state
}

function toolFinished(state, id, now = Date.now()) {
  if (!state || !state.active || !id) return state
  if (state.tools.delete(id)) noteActivity(state, now)
  return state
}

/**
 * A short label for a tool call: the command for Bash, the file for the file
 * tools, the tool name otherwise. Never includes whole environment dumps.
 */
function toolLabel(name, input) {
  const tool = String(name || '')
  const data = input && typeof input === 'object' ? input : {}
  if (tool === 'Bash' || tool === 'PowerShellTool') {
    return String(data.command || data.description || '')
  }
  if (tool === 'Read' || tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
    return String(data.file_path || data.notebook_path || '')
  }
  if (tool === 'Glob' || tool === 'Grep') {
    return String(data.pattern || '')
  }
  if (tool === 'Agent' || tool === 'Task') {
    return String(data.description || data.subagent_type || '')
  }
  return ''
}

function snapshot(state, now = Date.now()) {
  if (!state || !state.active) {
    return { active: false, elapsedMs: 0, idleMs: 0, tools: [], since: 0 }
  }
  // 0 is a valid timestamp here (tests start at the epoch), so do not use
  // `||` to detect a missing value.
  const since = Number.isFinite(state.startedAt) ? state.startedAt : now
  const lastActivity = Number.isFinite(state.lastActivityAt)
    ? state.lastActivityAt
    : since
  return {
    active: true,
    elapsedMs: Math.max(0, now - since),
    idleMs: Math.max(0, now - lastActivity),
    tools: [...state.tools.values()],
    since,
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`
  return `${seconds} 秒`
}

/** "Bash" / "Bash、Read" / "Bash 等 5 个工具" */
function describeTools(tools) {
  const list = Array.isArray(tools) ? tools : []
  if (list.length === 0) return ''
  const names = list.map(tool => tool.name).filter(Boolean)
  if (names.length === 0) return ''
  if (names.length <= 3) return names.join('、')
  return `${names.slice(0, 3).join('、')} 等 ${names.length} 个工具`
}

/**
 * One line for the chat panel / status bar.
 *
 *   "Bash · 已用时 12 分 30 秒"
 *   "Bash · 已用时 12 分 30 秒（4 分钟无响应）"
 */
function describeSnapshot(snap) {
  if (!snap || !snap.active) return ''
  const parts = []
  const tools = describeTools(snap.tools)
  if (tools) parts.push(tools)
  parts.push(`已用时 ${formatElapsed(snap.elapsedMs)}`)
  if (snap.idleMs >= 60 * 1000) {
    parts.push(`${formatElapsed(snap.idleMs)}无新进展`)
  }
  return parts.join(' · ')
}

module.exports = {
  LABEL_LIMIT,
  createHeartbeatState,
  startTurn,
  endTurn,
  noteActivity,
  toolStarted,
  toolFinished,
  toolLabel,
  snapshot,
  formatElapsed,
  describeTools,
  describeSnapshot,
}
