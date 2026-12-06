'use strict'

/**
 * Discovery and transcript replay for the FoolCode CLI's saved sessions.
 *
 * The CLI persists every conversation as JSONL under
 * `<configHome>/projects/<sanitized-cwd>/<session-id>.jsonl`. The extension
 * launches the CLI with `--print`, so it does not get the interactive
 * `/resume` picker; instead it lists those files itself and resumes one by
 * passing the transcript path back to the CLI.
 *
 * This module has no dependency on `vscode` so it can be tested headlessly.
 */

const fs = require('node:fs')
const path = require('node:path')

const MAX_SANITIZED_LENGTH = 200
const DEFAULT_LIST_LIMIT = 30
const DEFAULT_ITEM_LIMIT = 400
const MAX_HEAD_BYTES = 64 * 1024
const MAX_TAIL_BYTES = 16 * 1024
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value)
}

function canonicalizePath(dir) {
  try {
    return fs.realpathSync.native(dir).normalize('NFC')
  } catch {
    return path.resolve(dir).normalize('NFC')
  }
}

/**
 * Mirror of the CLI's project-directory encoding
 * (`src/utils/sessionStoragePortable.ts`). Paths longer than 200 characters
 * get a Bun-specific hash suffix in the CLI, which Node cannot reproduce;
 * callers fall back to prefix matching for those.
 */
function sanitizeProjectPath(dir) {
  const sanitized = String(dir)
    .normalize('NFC')
    .replace(/[^a-zA-Z0-9]/g, '-')
  return sanitized
}

function projectsRoot(configHome) {
  return path.join(configHome, 'projects')
}

/** Candidate project directories for a cwd (exact, or prefix for long paths). */
function findProjectDirs(configHome, cwd) {
  const root = projectsRoot(configHome)
  const canonical = canonicalizePath(cwd)
  const sanitized = sanitizeProjectPath(canonical)
  const exact = path.join(root, sanitized)

  try {
    if (fs.statSync(exact).isDirectory()) return [exact]
  } catch {
    // Fall through to the long-path prefix scan.
  }

  if (sanitized.length <= MAX_SANITIZED_LENGTH) return []

  const prefix = sanitized.slice(0, MAX_SANITIZED_LENGTH) + '-'
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(entry => path.join(root, entry.name))
  } catch {
    return []
  }
}

function listProjectFiles(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const files = []
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const sessionId = name.slice(0, -'.jsonl'.length)
    if (!isUuid(sessionId)) continue
    const filePath = path.join(dir, name)
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile() || stat.size === 0) continue
      files.push({ sessionId, filePath, lastModified: stat.mtimeMs })
    } catch {
      // Ignore sessions that vanished between readdir and stat.
    }
  }
  return files
}

function readEdges(filePath, size) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const headLength = Math.min(size, MAX_HEAD_BYTES)
    const head = Buffer.alloc(headLength)
    fs.readSync(fd, head, 0, headLength, 0)

    let tail = ''
    if (size > MAX_HEAD_BYTES) {
      const tailLength = Math.min(size, MAX_TAIL_BYTES)
      const tailBuffer = Buffer.alloc(tailLength)
      fs.readSync(fd, tailBuffer, 0, tailLength, size - tailLength)
      tail = tailBuffer.toString('utf8')
    }

    return { head: head.toString('utf8'), tail }
  } finally {
    fs.closeSync(fd)
  }
}

function parseLines(text, { skipFirst = false } = {}) {
  const entries = []
  const lines = text.split(/\r?\n/)
  for (let i = skipFirst ? 1 : 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object') entries.push(parsed)
    } catch {
      // Partial/truncated line at a read boundary.
    }
  }
  return entries
}

const ALLOWED_IMAGE_MEDIA_TYPE = /^image\/(?:png|jpeg|gif|webp)$/
const BASE64_DATA = /^[A-Za-z0-9+/=]+$/

/**
 * Extract base64 image blocks from a recorded user message so replayed
 * sessions can still show (and resend) pasted screenshots. Only the media
 * types accepted by the composer are kept, and the payload must look like
 * base64 — the webview renders it into a data: URL.
 */
function imagesFromContent(content) {
  if (!Array.isArray(content)) return []
  const images = []
  for (const block of content) {
    if (!block || block.type !== 'image') continue
    const source = block.source
    if (!source || source.type !== 'base64') continue
    if (typeof source.data !== 'string' || !BASE64_DATA.test(source.data)) continue
    if (typeof source.media_type !== 'string') continue
    if (!ALLOWED_IMAGE_MEDIA_TYPE.test(source.media_type)) continue
    images.push({
      mediaType: source.media_type,
      data: source.data,
      name: 'pasted-image',
    })
  }
  return images
}

function textFromContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') {
      continue
    }
    const text = block.text.trim()
    if (!text || text.startsWith('<system-reminder>')) continue
    parts.push(text)
  }
  return parts.join('\n\n')
}

function firstUserPrompt(entries) {
  for (const entry of entries) {
    if (entry.isSidechain || entry.type !== 'user') continue
    const text = textFromContent(
      entry.message && entry.message.content,
    )
    if (text) return text
  }
  return ''
}

function lastStringField(entries, fields) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (!entry || entry.isSidechain) continue
    for (const field of fields) {
      if (typeof entry[field] === 'string' && entry[field].trim()) {
        return entry[field].trim()
      }
    }
  }
  return ''
}

function cwdFromEntries(entries) {
  for (const entry of entries) {
    if (typeof entry.cwd === 'string' && entry.cwd) return entry.cwd
  }
  return undefined
}

/**
 * Read metadata for one session file without loading the whole transcript.
 * @returns {null | {sessionId, filePath, summary, firstPrompt, cwd, lastModified, size}}
 */
function readSessionInfo(filePath, knownSessionId) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size === 0) return null

  const sessionId =
    knownSessionId || path.basename(filePath, '.jsonl')
  if (!isUuid(sessionId)) return null

  let headEntries
  let tailEntries
  try {
    const { head, tail } = readEdges(filePath, stat.size)
    headEntries = parseLines(head)
    tailEntries = tail ? parseLines(tail, { skipFirst: true }) : []
  } catch {
    return null
  }

  const first = headEntries[0]
  if (first && first.isSidechain === true) return null

  const firstPrompt = firstUserPrompt(headEntries)
  const customTitle =
    lastStringField(tailEntries, ['customTitle', 'aiTitle']) ||
    lastStringField(headEntries, ['customTitle', 'aiTitle'])
  const summary =
    customTitle ||
    lastStringField(tailEntries, ['lastPrompt', 'summary']) ||
    lastStringField(headEntries, ['lastPrompt', 'summary']) ||
    firstPrompt ||
    `(session ${sessionId.slice(0, 8)})`

  return {
    sessionId,
    filePath,
    summary,
    firstPrompt,
    cwd: cwdFromEntries(headEntries) || cwdFromEntries(tailEntries),
    lastModified: stat.mtimeMs,
    size: stat.size,
  }
}

function allProjectDirs(configHome) {
  try {
    return fs
      .readdirSync(projectsRoot(configHome), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(projectsRoot(configHome), entry.name))
  } catch {
    return []
  }
}

function collectCandidates(configHome, cwd, { scanAll = false } = {}) {
  let dirs = findProjectDirs(configHome, cwd)
  if (dirs.length === 0 && scanAll) dirs = allProjectDirs(configHome)

  const files = []
  for (const dir of dirs) files.push(...listProjectFiles(dir))
  return files
}

/**
 * List saved sessions for a working directory, newest first.
 *
 * @param {string} configHome Directory holding `projects/` (usually ~/.fool).
 * @param {string} cwd Working directory the CLI ran in.
 * @param {{limit?: number, scanAll?: boolean}} [options]
 * @returns {Array<{sessionId, filePath, summary, firstPrompt, cwd, lastModified, size}>}
 */
function listSessions(configHome, cwd, options = {}) {
  const limit = Number.isFinite(options.limit)
    ? Math.max(1, options.limit)
    : DEFAULT_LIST_LIMIT
  const canonicalCwd = cwd ? canonicalizePath(cwd) : undefined
  const candidates = collectCandidates(configHome, cwd, {
    scanAll: options.scanAll !== false,
  })
  candidates.sort((a, b) => b.lastModified - a.lastModified)

  const sessions = []
  for (const candidate of candidates) {
    const info = readSessionInfo(candidate.filePath, candidate.sessionId)
    if (!info) continue
    // The scan-all fallback may surface other projects; keep only this cwd.
    if (
      canonicalCwd &&
      info.cwd &&
      canonicalizePath(info.cwd) !== canonicalCwd
    ) {
      continue
    }
    sessions.push({
      ...info,
      lastModified: candidate.lastModified,
    })
    if (sessions.length >= limit) break
  }
  return sessions
}

/** Locate a session by UUID or by a `.jsonl` path. */
function findSession(configHome, cwd, identifier) {
  const value = typeof identifier === 'string' ? identifier.trim() : ''
  if (!value) return null

  if (value.toLowerCase().endsWith('.jsonl')) {
    return readSessionInfo(value)
  }

  if (!isUuid(value)) return null

  const matches = candidate =>
    candidate.sessionId.toLowerCase() === value.toLowerCase()
  let candidate = collectCandidates(configHome, cwd).find(matches)
  if (!candidate) {
    candidate = allProjectDirs(configHome)
      .flatMap(listProjectFiles)
      .find(matches)
  }
  return candidate
    ? readSessionInfo(candidate.filePath, candidate.sessionId)
    : null
}

/**
 * Delete a saved session: its JSONL transcript and the per-session file
 * history snapshots. Refuses identifiers outside the project's session dir.
 *
 * @param {string} configHome Directory holding `projects/` (usually ~/.fool).
 * @param {string} cwd Working directory the CLI ran in.
 * @param {string} identifier Session UUID (or a `.jsonl` path inside it).
 * @returns {{ok: boolean, removed?: string[], error?: string}}
 */
function deleteSession(configHome, cwd, identifier) {
  const info = findSession(configHome, cwd, identifier)
  if (!info || !isUuid(info.sessionId)) {
    return { ok: false, error: 'Session not found.' }
  }

  const projects = projectsRoot(configHome)
  const relative = path.relative(projects, info.filePath)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return {
      ok: false,
      error: 'Refusing to delete a file outside the sessions directory.',
    }
  }

  const removed = []
  try {
    fs.rmSync(info.filePath, { force: true })
    removed.push(info.filePath)
  } catch (error) {
    return {
      ok: false,
      error: `Could not delete transcript: ${error.message}`,
      removed,
    }
  }

  const historyDir = path.join(configHome, 'file-history', info.sessionId)
  try {
    if (fs.existsSync(historyDir)) {
      fs.rmSync(historyDir, { recursive: true, force: true })
      removed.push(historyDir)
    }
  } catch (error) {
    return {
      ok: false,
      error: `Could not delete file history: ${error.message}`,
      removed,
    }
  }

  return { ok: true, removed }
}

function readTranscript(filePath) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return []
  }
  if (!stat.isFile() || stat.size === 0) return []

  if (stat.size <= MAX_TRANSCRIPT_BYTES) {
    return parseLines(fs.readFileSync(filePath, 'utf8'))
  }

  // Very large transcripts: replay only the tail so the UI stays responsive.
  const fd = fs.openSync(filePath, 'r')
  try {
    const length = MAX_TRANSCRIPT_BYTES
    const buffer = Buffer.alloc(length)
    fs.readSync(fd, buffer, 0, length, stat.size - length)
    return parseLines(buffer.toString('utf8'), { skipFirst: true })
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Convert a saved transcript into the webview's replay protocol.
 *
 * User text becomes `userMessage` items; assistant messages and tool results
 * are forwarded as `event` items, matching what the extension posts live.
 *
 * @param {string} filePath Session JSONL path.
 * @param {{limit?: number}} [options]
 * @returns {Array<object>}
 */
function loadTranscriptItems(filePath, options = {}) {
  const limit = Number.isFinite(options.limit)
    ? Math.max(1, options.limit)
    : DEFAULT_ITEM_LIMIT
  const items = []

  for (const entry of readTranscript(filePath)) {
    if (!entry || entry.isSidechain === true) continue
    if (entry.type === 'user') {
      const content = entry.message && entry.message.content
      const text = textFromContent(content)
      const images = imagesFromContent(content)
      if (text || images.length > 0) {
        items.push({
          type: 'userMessage',
          text,
          ...(images.length > 0 && { images }),
        })
      }
      if (
        Array.isArray(content) &&
        content.some(block => block && block.type === 'tool_result')
      ) {
        items.push({ type: 'event', event: entry })
      }
    } else if (entry.type === 'assistant') {
      items.push({ type: 'event', event: entry })
    }
  }

  return items.length > limit ? items.slice(-limit) : items
}

module.exports = {
  MAX_SANITIZED_LENGTH,
  isUuid,
  canonicalizePath,
  sanitizeProjectPath,
  findProjectDirs,
  listSessions,
  findSession,
  deleteSession,
  readSessionInfo,
  loadTranscriptItems,
}
