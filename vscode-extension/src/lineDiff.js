'use strict'

/**
 * Small line-based diff used to offer per-hunk Accept/Reject actions in the
 * editor. No external dependency, no `vscode` import, so it can be tested
 * headlessly.
 */

const crypto = require('node:crypto')

// Above this many DP cells (~4M) fall back to one whole-file hunk instead of
// allocating a huge table.
const MAX_DIFF_CELLS = 4_000_000

function splitLines(text) {
  if (typeof text !== 'string' || text === '') return []
  return text.split(/\r?\n/)
}

/**
 * Compute contiguous changed regions between two texts.
 * Line indexes are 0-based; ranges are half-open.
 *
 * @param {string} beforeText
 * @param {string} afterText
 * @returns {Array<{oldStart:number, oldLines:number, newStart:number, newLines:number}>}
 */
function computeHunks(beforeText, afterText) {
  if (beforeText === afterText) return []

  const before = splitLines(beforeText)
  const after = splitLines(afterText)
  const n = before.length
  const m = after.length

  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) {
    return [
      {
        oldStart: 0,
        oldLines: n,
        newStart: 0,
        newLines: m,
      },
    ]
  }

  const width = m + 1
  const dp = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        before[i] === after[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
    }
  }

  const hunks = []
  let hunk = null
  let i = 0
  let j = 0

  function closeHunk() {
    if (hunk) {
      hunks.push(hunk)
      hunk = null
    }
  }

  function openHunk() {
    if (!hunk) {
      hunk = { oldStart: i, oldLines: 0, newStart: j, newLines: 0 }
    }
  }

  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      closeHunk()
      i += 1
      j += 1
      continue
    }
    openHunk()
    const down = i < n ? dp[(i + 1) * width + j] : -1
    const right = j < m ? dp[i * width + j + 1] : -1
    if (i < n && (j >= m || down >= right)) {
      // Removed line from the before text.
      hunk.oldLines += 1
      i += 1
    } else {
      // Added line in the after text.
      hunk.newLines += 1
      j += 1
    }
  }
  closeHunk()

  return hunks
}

/** Stable identity for a hunk, independent of its position in the file. */
function hunkSignature(hunk, beforeLines, afterLines) {
  const oldText = beforeLines
    .slice(hunk.oldStart, hunk.oldStart + hunk.oldLines)
    .join('\n')
  const newText = afterLines
    .slice(hunk.newStart, hunk.newStart + hunk.newLines)
    .join('\n')
  return crypto
    .createHash('sha1')
    .update(oldText)
    .update('\u0000')
    .update(newText)
    .digest('hex')
}

/**
 * Apply accepted hunks to the "before" side of a diff.
 *
 * A per-hunk Accept must hide only that hunk, not the whole file, so the
 * baseline is rebuilt hunk by hunk: each accepted hunk's old range is replaced
 * with its new range. Changes are applied bottom-up so earlier indexes stay
 * valid. Signatures are position-independent, so the remaining hunks keep the
 * identity the editor already knows.
 *
 * @param {string[]} beforeLines
 * @param {string[]} afterLines
 * @param {Array<{oldStart:number, oldLines:number, newStart:number, newLines:number}>} hunks
 * @param {Set<string>} acceptedSignatures
 * @returns {string[]} the adjusted before lines
 */
function applyAcceptedHunksToLines(
  beforeLines,
  afterLines,
  hunks,
  acceptedSignatures,
) {
  if (!acceptedSignatures || acceptedSignatures.size === 0) {
    return beforeLines.slice()
  }

  const accepted = []
  for (const hunk of hunks) {
    const signature = hunkSignature(hunk, beforeLines, afterLines)
    if (acceptedSignatures.has(signature)) accepted.push(hunk)
  }
  if (accepted.length === 0) return beforeLines.slice()

  accepted.sort((a, b) => b.oldStart - a.oldStart)
  const lines = beforeLines.slice()
  for (const hunk of accepted) {
    const replacement = afterLines.slice(
      hunk.newStart,
      hunk.newStart + hunk.newLines,
    )
    lines.splice(hunk.oldStart, hunk.oldLines, ...replacement)
  }
  return lines
}

/**
 * Revert one hunk: keep everything in afterLines, but replace the hunk's new
 * range with the corresponding old range.
 */
function revertHunk(afterLines, beforeLines, hunk) {
  const lines = afterLines.slice()
  const replacement = beforeLines.slice(
    hunk.oldStart,
    hunk.oldStart + hunk.oldLines,
  )
  lines.splice(hunk.newStart, hunk.newLines, ...replacement)
  return lines
}

module.exports = {
  splitLines,
  computeHunks,
  hunkSignature,
  applyAcceptedHunksToLines,
  revertHunk,
}
