'use strict'

/**
 * Serialization for the changed-files review state, persisted per session so
 * accepting a file survives resuming that session (or restarting VS Code).
 *
 * The in-memory state lives in `acceptedHunks` (per-hunk signatures) and
 * `acceptedBaselines` (a file's content at the moment it was accepted). The
 * baseline content is what the diff is measured against, so it has to be kept;
 * it is capped to avoid stuffing very large files into workspace storage. When
 * the content is not stored, a hash is: on restore the current file is read and
 * used as the baseline only if it still matches.
 *
 * No dependency on `vscode`, so it can be tested headlessly.
 */

const crypto = require('node:crypto')

const VERSION = 1
const MAX_STORED_CONTENT = 512 * 1024

function contentHash(content) {
  return crypto
    .createHash('sha256')
    .update(String(content), 'utf8')
    .digest('hex')
}

/**
 * @param {Set<string>} acceptedHunks `<absolute path>:<signature>` entries.
 * @param {Map<string, string>} acceptedBaselines baseline key -> content.
 * @param {Set<string>} acceptedDeletions baseline keys whose deletion was accepted.
 */
function serializeReviewState(
  acceptedHunks,
  acceptedBaselines,
  acceptedDeletions,
) {
  const acceptedFiles = []
  for (const [key, content] of acceptedBaselines || []) {
    if (typeof content !== 'string') continue
    const entry = { path: key, hash: contentHash(content) }
    if (content.length <= MAX_STORED_CONTENT) entry.content = content
    acceptedFiles.push(entry)
  }
  return {
    version: VERSION,
    acceptedHunks: [...(acceptedHunks || [])],
    acceptedFiles,
    acceptedDeletions: [...(acceptedDeletions || [])],
  }
}

/**
 * Rebuild the review state from persisted data.
 *
 * @param {unknown} stored
 * @param {(filePath: string) => string} readFile Reads a baseline key.
 * @returns {{acceptedHunks: Set<string>, acceptedBaselines: Map<string, string>, acceptedDeletions: Set<string>}}
 */
function restoreReviewState(stored, readFile) {
  const acceptedHunks = new Set()
  const acceptedBaselines = new Map()
  const acceptedDeletions = new Set()
  if (!stored || stored.version !== VERSION) {
    return { acceptedHunks, acceptedBaselines, acceptedDeletions }
  }

  for (const entry of Array.isArray(stored.acceptedHunks) ? stored.acceptedHunks : []) {
    if (typeof entry === 'string' && entry) acceptedHunks.add(entry)
  }

  for (const file of Array.isArray(stored.acceptedFiles) ? stored.acceptedFiles : []) {
    if (!file || typeof file.path !== 'string' || typeof file.hash !== 'string') {
      continue
    }
    if (typeof file.content === 'string') {
      // Never trust stored content blindly — a stale or tampered entry must
      // not silently become the diff baseline.
      if (contentHash(file.content) === file.hash) {
        acceptedBaselines.set(file.path, file.content)
      }
      continue
    }
    let content
    try {
      content = readFile(file.path)
    } catch {
      continue
    }
    if (typeof content === 'string' && contentHash(content) === file.hash) {
      acceptedBaselines.set(file.path, content)
    }
  }

  for (const key of Array.isArray(stored.acceptedDeletions)
    ? stored.acceptedDeletions
    : []) {
    if (typeof key === 'string' && key) acceptedDeletions.add(key)
  }

  return { acceptedHunks, acceptedBaselines, acceptedDeletions }
}

module.exports = {
  serializeReviewState,
  restoreReviewState,
}
