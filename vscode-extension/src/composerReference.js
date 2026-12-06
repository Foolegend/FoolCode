'use strict'

/**
 * Build `@file` / `@file#Lx-y` references for the webview composer.
 *
 * The CLI expands these mentions into file attachments (and line ranges) when
 * the next prompt is processed, so the context menu only has to insert the
 * reference text into the input box. Relative paths are used when the file is
 * inside the session cwd; otherwise the absolute path is kept.
 *
 * No dependency on `vscode`, so it can be tested headlessly.
 */

const path = require('node:path')

function toPosix(value) {
  return value.split(path.sep).join('/')
}

function mentionPath(absolute, cwd) {
  if (!cwd) return toPosix(absolute)
  const relative = path.relative(cwd, absolute)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return toPosix(absolute)
  }
  return toPosix(relative)
}

function wrap(target, quoted) {
  return `@${quoted ? `"${target}"` : target} `
}

/** `@relative/file.ts ` for the composer. */
function mentionForFile(absolute, cwd) {
  if (typeof absolute !== 'string' || !absolute) return ''
  const target = mentionPath(absolute, cwd)
  return wrap(target, /[\s"]/.test(target))
}

/**
 * `@relative/file.ts#L3-5 ` (1-based, inclusive). A single line becomes
 * `#L3`, which the CLI resolves to just that line.
 */
function mentionForSelection(absolute, cwd, startLine, endLine) {
  if (typeof absolute !== 'string' || !absolute) return ''
  const start = Math.max(1, Math.trunc(startLine) || 1)
  const end = Math.max(start, Math.trunc(endLine) || start)
  const target = mentionPath(absolute, cwd)
  const range = end > start ? `#L${start}-${end}` : `#L${start}`
  return wrap(`${target}${range}`, /[\s"]/.test(target))
}

module.exports = {
  mentionForFile,
  mentionForSelection,
}
