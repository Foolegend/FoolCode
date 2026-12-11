'use strict'

/**
 * Headless tests for recovering deleted files from git history.
 *
 * Run from the repository root:
 *   node vscode-extension/test/gitRestore.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const {
  readGitBlob,
  readGitLastTrackedContent,
  restoreFileFromGit,
} = require('../src/gitRestore')

// Invalid UTF-8 on purpose: decoding these bytes as text would corrupt them.
const BINARY = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80, 0x0a])

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function git(args, cwd, env) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: env || process.env,
  })
}

/** A throwaway git repository holding the given files. */
function initRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-git-'))
  git(['init', '-q'], dir)
  git(['config', 'user.email', 'test@example.com'], dir)
  git(['config', 'user.name', 'Test'], dir)
  git(['config', 'core.autocrlf', 'false'], dir)
  writeFiles(dir, files)
  git(['add', '-A'], dir)
  git(['commit', '-q', '-m', 'init'], dir)
  return dir
}

function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

test('readGitBlob returns undefined outside a git repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-norepo-'))
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'hello\n')
  // Keep git from walking up into a repository above the temp directory.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dir }
  assert.strictEqual(readGitBlob(file, 'HEAD'), undefined)
  assert.strictEqual(readGitLastTrackedContent(file), undefined)
  cleanup(dir)
})

test('readGitBlob returns the HEAD bytes of a tracked file', () => {
  const dir = initRepo({ 'a.txt': 'hello\n' })
  const file = path.join(dir, 'a.txt')
  assert.deepStrictEqual(readGitBlob(file, 'HEAD'), Buffer.from('hello\n'))
  assert.deepStrictEqual(
    readGitLastTrackedContent(file),
    Buffer.from('hello\n'),
  )
  cleanup(dir)
})

test('binary content is read as raw bytes', () => {
  const dir = initRepo({ 'font.ttf': BINARY })
  const file = path.join(dir, 'font.ttf')
  assert.deepStrictEqual(readGitBlob(file, 'HEAD'), BINARY)
  assert.deepStrictEqual(readGitLastTrackedContent(file), BINARY)
  cleanup(dir)
})

test('a file deleted by a commit is still recoverable', () => {
  const dir = initRepo({ 'font.ttf': BINARY, 'keep.txt': 'keep\n' })
  const file = path.join(dir, 'font.ttf')
  git(['rm', '-q', 'font.ttf'], dir)
  git(['commit', '-q', '-m', 'remove font'], dir)

  // HEAD no longer has the path, but git still knows its last content.
  assert.strictEqual(readGitBlob(file, 'HEAD'), null)
  assert.deepStrictEqual(readGitLastTrackedContent(file), BINARY)
  cleanup(dir)
})

test('the last tracked version wins over an older one', () => {
  const dir = initRepo({ 'a.txt': 'first\n' })
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'second\n')
  git(['add', '-A'], dir)
  git(['commit', '-q', '-m', 'update'], dir)
  git(['rm', '-q', 'a.txt'], dir)
  git(['commit', '-q', '-m', 'remove'], dir)

  assert.deepStrictEqual(
    readGitLastTrackedContent(file),
    Buffer.from('second\n'),
  )
  cleanup(dir)
})

test('a name holding glob characters is matched literally', () => {
  const dir = initRepo({ 'weird[1].ttf': BINARY })
  const file = path.join(dir, 'weird[1].ttf')
  git(['rm', '-q', 'weird[1].ttf'], dir)
  git(['commit', '-q', '-m', 'remove'], dir)

  assert.deepStrictEqual(readGitLastTrackedContent(file), BINARY)
  cleanup(dir)
})

test('a file git never tracked cannot be restored', () => {
  const dir = initRepo({ 'a.txt': 'hello\n' })
  const file = path.join(dir, 'never-tracked.txt')
  fs.writeFileSync(file, 'scratch\n')
  fs.rmSync(file)

  assert.strictEqual(readGitLastTrackedContent(file), null)
  assert.deepStrictEqual(restoreFileFromGit(file), {
    ok: false,
    reason: 'not-in-git',
  })
  cleanup(dir)
})

test('restoreFileFromGit writes the file back byte-for-byte', () => {
  const dir = initRepo({ 'font.ttf': BINARY, 'nested/a.txt': 'nested\n' })
  const font = path.join(dir, 'font.ttf')
  const nested = path.join(dir, 'nested/a.txt')
  git(['rm', '-q', '-r', '.'], dir)
  git(['commit', '-q', '-m', 'remove everything'], dir)

  assert.deepStrictEqual(restoreFileFromGit(font), { ok: true })
  assert.deepStrictEqual(fs.readFileSync(font), BINARY)

  assert.deepStrictEqual(restoreFileFromGit(nested), { ok: true })
  assert.strictEqual(fs.readFileSync(nested, 'utf8'), 'nested\n')
  cleanup(dir)
})

;(async () => {
  try {
    for (const { name, fn } of tests) {
      await fn()
      console.log(`ok - ${name}`)
    }
    console.log(`\nALL ${tests.length} TESTS PASSED`)
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
})()
