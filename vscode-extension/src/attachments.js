'use strict'

/**
 * Attachment helpers for the chat composer.
 *
 * Images are read into base64 blocks and sent as `image` content blocks.
 * Everything else is sent as an `@path` mention so the CLI's own @file
 * expansion reads it (text files, PDFs, directories, ...). No dependency on
 * `vscode`, so it can be tested headlessly.
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { mentionForFile } = require('./composerReference')

const MAX_FILES = 10
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

const IMAGE_MEDIA_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
])

function mediaTypeForPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase()
  return IMAGE_MEDIA_TYPES.get(ext) || ''
}

function normalizeFiles(files) {
  if (!Array.isArray(files)) return []
  const out = []
  const seen = new Set()
  for (const file of files) {
    if (out.length >= MAX_FILES) break
    if (!file || typeof file !== 'object') continue
    const filePath = typeof file.path === 'string' ? file.path.trim() : ''
    if (!filePath) continue
    let key = filePath
    try {
      key = path.resolve(filePath)
    } catch {
      // Keep the raw path as the key.
    }
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      path: filePath,
      name:
        typeof file.name === 'string' && file.name
          ? file.name
          : path.basename(filePath),
    })
  }
  return out
}

/** Compose `@file` mentions for the CLI, relative to `cwd` when possible. */
function buildFileMentions(files, cwd) {
  const list = normalizeFiles(files)
  if (list.length === 0) return ''
  return list
    .map(file => mentionForFile(file.path, cwd))
    .filter(Boolean)
    .join('')
    .trim()
}

/**
 * Turn picked absolute file or folder paths into webview attachment items.
 * Images are read into base64; other files (and folders, which the CLI expands
 * to a directory listing) only carry their path. Oversized/broken images are
 * skipped with a warning so one bad file does not drop the whole pick.
 */
async function collectPickedAttachments(filePaths, options = {}) {
  const stat = options.stat || fs.promises.stat
  const readFile = options.readFile || fs.promises.readFile
  const maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES
  const items = []
  const warnings = []
  const seen = new Set()
  for (const raw of Array.isArray(filePaths) ? filePaths : []) {
    const filePath = typeof raw === 'string' ? raw : raw && raw.fsPath
    if (!filePath) continue
    let key = filePath
    try {
      key = path.resolve(filePath)
    } catch {
      // Keep the raw path as the key.
    }
    if (seen.has(key)) continue
    seen.add(key)
    const name = path.basename(filePath)
    let stats
    try {
      stats = await stat(filePath)
    } catch {
      warnings.push(`无法读取 ${name}。`)
      continue
    }
    if (!stats) continue
    if (stats.isDirectory()) {
      items.push({ kind: 'file', path: filePath, name })
      continue
    }
    if (!stats.isFile()) continue
    const mediaType = mediaTypeForPath(filePath)
    if (!mediaType) {
      items.push({ kind: 'file', path: filePath, name })
      continue
    }
    if (stats.size > maxImageBytes) {
      warnings.push(`图片 ${name} 超过 5 MB，已忽略。`)
      continue
    }
    let buffer
    try {
      buffer = await readFile(filePath)
    } catch {
      warnings.push(`读取图片 ${name} 失败。`)
      continue
    }
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
    if (bytes.length > maxImageBytes) {
      warnings.push(`图片 ${name} 超过 5 MB，已忽略。`)
      continue
    }
    items.push({
      kind: 'image',
      mediaType,
      data: bytes.toString('base64'),
      name,
    })
  }
  return { items, warnings }
}

/** Split a standard text/uri-list payload into individual entries. */
function parseUriList(text) {
  const out = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const value = line.trim()
    if (value && !value.startsWith('#')) out.push(value)
  }
  return out
}

/** Turn file: URIs / bare absolute paths into local filesystem paths. */
function resolveUriTargets(uris) {
  const out = []
  for (const raw of Array.isArray(uris) ? uris : []) {
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value) continue
    if (/^file:/i.test(value)) {
      try {
        const url = new URL(value)
        let pathname = decodeURIComponent(url.pathname)
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(pathname)) {
          pathname = pathname.slice(1)
        }
        if (url.hostname) pathname = `//${url.hostname}${pathname}`
        if (pathname) out.push(pathname)
      } catch {
        // Ignore malformed file URIs.
      }
    } else if (/^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(value)) {
      out.push(value)
    }
  }
  return out
}

function safeFileName(name) {
  const base = String(name || '')
    .split(/[\\/]/)
    .pop()
  const cleaned = base
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'attachment'
  return cleaned
}

/**
 * Persist files dropped from outside VS Code (where the webview only gets
 * File contents, not a filesystem path) so the CLI can @mention them like any
 * other attachment. Returns the written paths; callers clean nothing up
 * because a sent message can be reloaded and resent later in the session.
 */
function writeDroppedUploads(files, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES
  const warnings = []
  const paths = []
  let dir = options.dir || ''
  if (dir) fs.mkdirSync(dir, { recursive: true })
  const usedNames = new Set()
  const list = Array.isArray(files) ? files : []
  for (const file of list) {
    if (!file || typeof file !== 'object') continue
    const name = safeFileName(file.name)
    if (typeof file.data !== 'string') {
      warnings.push(`无法读取拖入的文件 ${name}。`)
      continue
    }
    if (file.data && !/^[A-Za-z0-9+/=\r\n]+$/.test(file.data)) {
      warnings.push(`无法读取拖入的文件 ${name}。`)
      continue
    }
    const bytes = file.data ? Buffer.from(file.data, 'base64') : Buffer.alloc(0)
    if (bytes.length > maxBytes) {
      warnings.push(`文件 ${name} 超过 5 MB，已忽略。`)
      continue
    }
    if (!dir) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-drop-'))
    }
    let targetName = name
    let suffix = 1
    while (usedNames.has(targetName)) {
      const ext = path.extname(name)
      const stem = ext ? name.slice(0, -ext.length) : name
      targetName = `${stem}-${suffix}${ext}`
      suffix += 1
    }
    usedNames.add(targetName)
    const target = path.join(dir, targetName)
    fs.writeFileSync(target, bytes)
    paths.push(target)
  }
  return { dir, paths, warnings }
}

module.exports = {
  MAX_FILES,
  MAX_IMAGE_BYTES,
  mediaTypeForPath,
  normalizeFiles,
  buildFileMentions,
  collectPickedAttachments,
  writeDroppedUploads,
  parseUriList,
  resolveUriTargets,
}
