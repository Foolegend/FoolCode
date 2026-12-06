'use strict'

/**
 * Restores individual files to their pre-edit state using the CLI's file
 * checkpoint backups.
 *
 * With `FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1`, the CLI writes
 * `file-history-snapshot` entries into the session transcript. The first
 * snapshot that mentions a file holds the content from before its first edit
 * in the session (`backupFileName: null` means the file did not exist yet).
 * Backup contents live in `<configHome>/file-history/<session-id>/`.
 *
 * No dependency on `vscode`, so this can be tested headlessly.
 */

const fs = require('node:fs')
const path = require('node:path')

const CHUNK_BYTES = 1024 * 1024

function normalizePath(filePath, cwd) {
  const absolute = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(cwd || process.cwd(), filePath)
  return path.resolve(absolute).normalize('NFC')
}

function samePath(a, b) {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b
}

/**
 * Map absolute file paths to the first backup recorded for them.
 * Scans the transcript in chunks so large sessions do not need to fit in
 * memory all at once.
 * @returns {Map<string, {backupFileName: string|null, trackedPath: string}>}
 */
function readFirstBackups(transcriptPath, cwd) {
  const first = new Map()

  function consumeLine(rawLine) {
    const line = rawLine.trim()
    if (!line) return
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      return
    }
    if (!entry || entry.type !== 'file-history-snapshot') return

    const backups = entry.snapshot && entry.snapshot.trackedFileBackups
    if (!backups || typeof backups !== 'object' || Array.isArray(backups)) {
      return
    }
    for (const [trackedPath, backup] of Object.entries(backups)) {
      const absolute = normalizePath(trackedPath, cwd)
      if (first.has(absolute)) continue
      first.set(absolute, {
        backupFileName:
          backup && typeof backup.backupFileName === 'string'
            ? backup.backupFileName
            : null,
        trackedPath,
      })
    }
  }

  let fd
  try {
    fd = fs.openSync(transcriptPath, 'r')
  } catch {
    return first
  }

  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size === 0) return first

    const chunk = Buffer.alloc(CHUNK_BYTES)
    let pending = ''
    let position = 0
    while (position < stat.size) {
      const bytes = fs.readSync(
        fd,
        chunk,
        0,
        Math.min(chunk.length, stat.size - position),
        position,
      )
      if (bytes <= 0) break
      position += bytes
      pending += chunk.toString('utf8', 0, bytes)

      let newline = pending.indexOf('\n')
      while (newline >= 0) {
        consumeLine(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        newline = pending.indexOf('\n')
      }
    }
    if (pending) consumeLine(pending)
  } finally {
    fs.closeSync(fd)
  }

  return first
}

function findBackup(backups, filePath, cwd) {
  const absolute = normalizePath(filePath, cwd)
  for (const [absolutePath, backup] of backups) {
    if (samePath(absolutePath, absolute)) return backup
  }
  return undefined
}

/** Restore using an already-resolved first backup entry. */
function restoreFromMatch(options) {
  const { configHome, transcriptPath, cwd, filePath, match } = options || {}
  if (!configHome || !transcriptPath || !filePath || !match) {
    return { ok: false, reason: 'invalid-arguments' }
  }
  const absolute = normalizePath(filePath, cwd)
  const sessionId = path.basename(transcriptPath, '.jsonl')
  if (!match.backupFileName) {
    // The file did not exist before the session: rejecting deletes it.
    try {
      fs.rmSync(absolute, { force: true })
      return { ok: true, deleted: true }
    } catch (error) {
      return { ok: false, reason: 'delete-failed', error: error.message }
    }
  }

  const backupPath = path.join(
    configHome,
    'file-history',
    sessionId,
    match.backupFileName,
  )
  try {
    const content = fs.readFileSync(backupPath)
    let mode
    try {
      mode = fs.statSync(absolute).mode
    } catch {
      // New file: no mode to preserve.
    }
    fs.mkdirSync(path.dirname(absolute), { recursive: true })
    fs.writeFileSync(absolute, content)
    if (mode !== undefined) fs.chmodSync(absolute, mode & 0o777)
    return { ok: true, deleted: false }
  } catch (error) {
    return { ok: false, reason: 'restore-failed', error: error.message }
  }
}

/**
 * Read the first-backup content for a file without writing anything.
 * @returns {{found: boolean, existed?: boolean, content?: string, reason?: string, error?: string}}
 */
function readBackupContent(options) {
  const { configHome, transcriptPath, cwd, filePath } = options || {}
  if (!configHome || !transcriptPath || !filePath) {
    return { found: false, reason: 'invalid-arguments' }
  }
  const match = findBackup(readFirstBackups(transcriptPath, cwd), filePath, cwd)
  if (!match) return { found: false, reason: 'no-snapshot' }
  if (!match.backupFileName) {
    return { found: true, existed: false, content: '' }
  }
  const backupPath = path.join(
    configHome,
    'file-history',
    path.basename(transcriptPath, '.jsonl'),
    match.backupFileName,
  )
  try {
    return {
      found: true,
      existed: true,
      content: fs.readFileSync(backupPath, 'utf8'),
    }
  } catch (error) {
    return { found: false, reason: 'restore-failed', error: error.message }
  }
}

/**
 * Restore one file to the state before its first edit in the session.
 *
 * @param {{configHome: string, transcriptPath: string, cwd: string, filePath: string}} options
 * @returns {{ok: boolean, deleted?: boolean, reason?: string, error?: string}}
 */
function restoreFile(options) {
  const { configHome, transcriptPath, cwd, filePath } = options || {}
  if (!configHome || !transcriptPath || !filePath) {
    return { ok: false, reason: 'invalid-arguments' }
  }
  const match = findBackup(readFirstBackups(transcriptPath, cwd), filePath, cwd)
  if (!match) return { ok: false, reason: 'no-snapshot' }
  return restoreFromMatch({ ...options, match })
}

/**
 * Restore several files while reading the transcript only once (plus retries
 * for snapshots that have not been flushed yet).
 *
 * @returns {Promise<Array<{filePath: string, result: object}>>}
 */
async function restoreFiles(options) {
  const { configHome, transcriptPath, cwd, filePaths } = options || {}
  const unique = [
    ...new Set(
      (Array.isArray(filePaths) ? filePaths : []).filter(
        item => typeof item === 'string' && item,
      ),
    ),
  ]
  if (!configHome || !transcriptPath) {
    return unique.map(filePath => ({
      filePath,
      result: { ok: false, reason: 'invalid-arguments' },
    }))
  }

  const results = []
  let backups = readFirstBackups(transcriptPath, cwd)
  for (const filePath of unique) {
    let match = findBackup(backups, filePath, cwd)
    for (let attempt = 0; !match && attempt < 3; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 150))
      backups = readFirstBackups(transcriptPath, cwd)
      match = findBackup(backups, filePath, cwd)
    }
    results.push({
      filePath,
      result: match
        ? restoreFromMatch({
            configHome,
            transcriptPath,
            cwd,
            filePath,
            match,
          })
        : { ok: false, reason: 'no-snapshot' },
    })
  }
  return results
}

module.exports = {
  normalizePath,
  readFirstBackups,
  readBackupContent,
  restoreFile,
  restoreFiles,
}
