'use strict'

/**
 * Baseline bookkeeping for the changed-files review.
 *
 * A file's diff is measured against the content it was accepted at, or - while
 * it is still pending - against the session's first checkpoint, which is the
 * content the agent actually changed. When neither is known the caller falls
 * back to git HEAD.
 *
 * No dependency on `vscode`, so this can be tested headlessly.
 */

function samePath(a, b) {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b
}

/**
 * Key a file's accepted content is stored under. Windows paths are compared
 * case-insensitively everywhere else too, so the key is folded there.
 */
function baselineKey(absolute) {
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/**
 * The content a file's review diff is measured against.
 *
 * `existed` is false when the file was not there at the baseline, so reverting
 * to the baseline should delete it instead of restoring it.
 *
 * @param {{accepted?: string, snapshot?: {found: boolean, existed?: boolean, content?: string}}} sources
 * @returns {{existed: boolean, content: string}|undefined}
 */
function resolveBaseline(sources) {
  const { accepted, snapshot } = sources || {}
  if (accepted !== undefined) return { existed: true, content: accepted }
  if (snapshot && snapshot.found) {
    return {
      existed: snapshot.existed !== false,
      content: snapshot.content || '',
    }
  }
  return undefined
}

/**
 * Read a baseline source, which may be a plain string or a function that
 * returns the file's current baseline.
 *
 * An empty string is a real baseline - a file that was empty - and must not
 * be confused with "no baseline at all", which is undefined and means the
 * caller has to fall back to git HEAD.
 *
 * @param {string|(() => string|undefined)} source
 * @returns {{hasBaseline: boolean, content: string|undefined}}
 */
function resolveBaselineSource(source) {
  const value = typeof source === 'function' ? source() : source
  return {
    hasBaseline: typeof value === 'string',
    content: typeof value === 'string' ? value : undefined,
  }
}

/**
 * Registry of live diff baselines.
 *
 * Each entry maps a virtual document - the left side of a diff editor - to the
 * file it describes and a function returning that file's current baseline.
 * VS Code re-reads the document when the entry is refreshed, so the diff
 * follows the baseline instead of showing the snapshot it was opened with.
 */
class BaselineSources {
  constructor() {
    this.sources = new Map()
  }

  set(key, source) {
    this.sources.set(key, source)
  }

  get(key) {
    return this.sources.get(key)
  }

  delete(key) {
    return this.sources.delete(key)
  }

  /** Every source describing `absolute`, matched case-insensitively on Windows. */
  forFile(absolute) {
    return [...this.sources.values()].filter(source =>
      samePath(source.filePath, absolute),
    )
  }

  clear() {
    this.sources.clear()
  }
}

/**
 * Drop the per-hunk acceptances recorded for one file.
 *
 * Keys are `<absolute path>:<hunk signature>`. The signature is a hex digest
 * and holds no colon, so the last colon separates the two.
 */
function clearAcceptedHunksFor(acceptedHunks, absolute) {
  for (const accepted of [...acceptedHunks]) {
    const separator = accepted.lastIndexOf(':')
    if (separator < 0) continue
    if (samePath(accepted.slice(0, separator), absolute)) {
      acceptedHunks.delete(accepted)
    }
  }
}

/** The hunk signatures accepted for one file. */
function acceptedSignaturesFor(acceptedHunks, absolute) {
  const signatures = new Set()
  for (const accepted of acceptedHunks || []) {
    const separator = accepted.lastIndexOf(':')
    if (separator < 0) continue
    if (!samePath(accepted.slice(0, separator), absolute)) continue
    signatures.add(accepted.slice(separator + 1))
  }
  return signatures
}

module.exports = {
  samePath,
  baselineKey,
  resolveBaseline,
  resolveBaselineSource,
  BaselineSources,
  clearAcceptedHunksFor,
  acceptedSignaturesFor,
}
