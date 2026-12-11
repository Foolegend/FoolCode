'use strict'

/**
 * Recover file content from git history.
 *
 * The session's own file-history checkpoints come first; git is the fallback
 * for files the session removed through a shell command (`rm`, `git rm`),
 * which never produce a checkpoint.
 *
 * Blobs are read as raw bytes and never decoded as text, so binary files
 * (fonts, images, archives) survive a restore byte-for-byte.
 */

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const MAX_BUFFER = 64 * 1024 * 1024

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: null,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: MAX_BUFFER,
  })
}

/** Root of the repository holding filePath, or undefined outside a repo. */
function repoRoot(filePath) {
  // The file's own directory may be gone (a deleted tree), so start from the
  // nearest directory that still exists.
  let dir = path.dirname(filePath)
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  try {
    return git(['rev-parse', '--show-toplevel'], dir)
      .toString('utf8')
      .trim()
  } catch {
    return undefined
  }
}

/**
 * Repository-relative path of filePath, or undefined when it lives outside
 * the repository that owns it.
 */
function repoRelative(root, filePath) {
  const relative = path.relative(root, filePath)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return undefined
  }
  return relative.split(path.sep).join('/')
}

/** Raw bytes of a repository-relative path at a revision, or null. */
function readBlobAt(root, gitPath, revision) {
  try {
    return git(['cat-file', 'blob', `${revision}:${gitPath}`], root)
  } catch {
    return null
  }
}

/**
 * Raw bytes of filePath at a revision.
 *
 * @returns {Buffer|undefined|null} undefined outside a git repo, null when
 * the path does not exist at that revision, the blob otherwise.
 */
function readGitBlob(filePath, revision = 'HEAD') {
  const root = repoRoot(filePath)
  if (!root) return undefined
  const gitPath = repoRelative(root, filePath)
  if (!gitPath) return undefined
  return readBlobAt(root, gitPath, revision)
}

/**
 * The last content git tracked for filePath.
 *
 * HEAD first. When the path is gone from HEAD (deleted by a commit), fall
 * back to the newest commit that still had it, so a deletion that was
 * already committed can still be undone.
 *
 * @returns {Buffer|undefined|null} undefined outside a git repo, null when
 * git never tracked the path, the bytes otherwise.
 */
function readGitLastTrackedContent(filePath) {
  const root = repoRoot(filePath)
  if (!root) return undefined
  const gitPath = repoRelative(root, filePath)
  if (!gitPath) return undefined

  const head = readBlobAt(root, gitPath, 'HEAD')
  if (head) return head

  // The path is not in HEAD: find the newest commit that added or modified
  // it. Its tree still holds the last tracked version. The pathspec is
  // literal so that names holding glob characters match themselves.
  let commit
  try {
    commit = git(
      [
        'log',
        '--diff-filter=AM',
        '-1',
        '--format=%H',
        '--',
        `:(literal)${gitPath}`,
      ],
      root,
    )
      .toString('utf8')
      .trim()
  } catch {
    return null
  }
  if (!commit) return null
  return readBlobAt(root, gitPath, commit)
}

/**
 * Write the last tracked content of filePath back to disk.
 *
 * @returns {{ok: boolean, reason?: string, error?: string}}
 */
function restoreFileFromGit(filePath) {
  let content
  try {
    content = readGitLastTrackedContent(filePath)
  } catch (error) {
    return { ok: false, reason: 'git-failed', error: error.message }
  }
  if (content === undefined) return { ok: false, reason: 'not-a-repo' }
  if (content === null) return { ok: false, reason: 'not-in-git' }
  if (content.length === 0) return { ok: false, reason: 'empty' }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content)
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: 'restore-failed', error: error.message }
  }
}

module.exports = {
  repoRoot,
  readGitBlob,
  readGitLastTrackedContent,
  restoreFileFromGit,
}
