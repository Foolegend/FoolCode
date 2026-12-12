'use strict'

/**
 * Working-tree changes reported by git, as a fallback for the changed-files
 * review list.
 *
 * The review list is normally built from the model's Edit/Write tool calls
 * (see changeTracker.js). A file can change without one of those: the model
 * may patch it from Bash (`sed`, `python`, shell redirects) or the user may
 * edit it directly. Git still sees those files, so VS Code's Source Control
 * view lists them while the review list does not. This module parses
 * `git status --porcelain=v1 -z` so the caller can fill that gap.
 *
 * No dependency on `vscode`, so this can be tested headlessly.
 */

/**
 * Parse `git status --porcelain=v1 -z` output.
 *
 * Records are `XY <path>` separated by NUL. Rename/copy records (`R`/`C` in
 * the index column) put the destination path first and the original path in
 * the next field.
 *
 * @param {string} output NUL-separated porcelain v1 records.
 * @returns {Array<{path: string, untracked: boolean, deleted: boolean, renamedFrom?: string}>}
 *   Repository-relative paths in git's slash form.
 */
function parsePorcelainZ(output) {
  const entries = []
  const fields = String(output || '').split('\0')
  for (let index = 0; index < fields.length; index += 1) {
    const record = fields[index]
    // `XY <path>` is the shortest useful record.
    if (!record || record.length < 4) continue
    const x = record[0]
    const y = record[1]
    // `!` is ignored (only shown with --ignored); `#` is a branch header.
    if (x === '!' || x === '#') continue
    const filePath = record.slice(3)
    if (!filePath) continue

    if (x === 'R' || x === 'C') {
      const renamedFrom = fields[index + 1] || ''
      index += 1
      entries.push({
        path: filePath,
        untracked: false,
        deleted: y === 'D',
        ...(renamedFrom ? { renamedFrom } : {}),
      })
      continue
    }

    if (x === '?' && y === '?') {
      // With --untracked-files=normal a whole untracked directory is reported
      // as `dir/`; only individual files are useful here.
      if (filePath.endsWith('/')) continue
      entries.push({ path: filePath, untracked: true, deleted: false })
      continue
    }

    // ` D` deleted in the working tree; `D ` deleted in the index.
    entries.push({
      path: filePath,
      untracked: false,
      deleted: y === 'D' || (x === 'D' && y === ' '),
    })
  }
  return entries
}

/**
 * Parse `git diff --numstat -z --no-renames` output into line counts.
 *
 * Counts come from git rather than the review diff: the line differ falls back
 * to one whole-file hunk above a size limit, which turns a small edit in a
 * large file into a misleading "+3000 -2900". Git already has the right
 * numbers for a HEAD-based review.
 *
 * @param {string} output NUL-separated `added\tremoved\tpath` records.
 * @returns {Map<string, {added: number, removed: number}>}
 */
function parseNumstatZ(output) {
  const stats = new Map()
  for (const record of String(output || '').split('\0')) {
    if (!record) continue
    const first = record.indexOf('\t')
    if (first < 0) continue
    const second = record.indexOf('\t', first + 1)
    if (second < 0) continue
    const filePath = record.slice(second + 1)
    if (!filePath) continue
    // Binary files report `-` for both counts.
    const added = Number(record.slice(0, first))
    const removed = Number(record.slice(first + 1, second))
    stats.set(filePath, {
      added: Number.isFinite(added) ? added : 0,
      removed: Number.isFinite(removed) ? removed : 0,
    })
  }
  return stats
}

module.exports = {
  parsePorcelainZ,
  parseNumstatZ,
}
