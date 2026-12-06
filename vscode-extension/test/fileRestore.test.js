'use strict'

/**
 * Headless tests for restoring files from CLI file-history checkpoints.
 *
 * Run from the repository root:
 *   node vscode-extension/test/fileRestore.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  normalizePath,
  readFirstBackups,
  readBackupContent,
  restoreFile,
  restoreFiles,
} = require('../src/fileRestore')

const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-restore-'))
}

function snapshotEntry(backups) {
  return {
    type: 'file-history-snapshot',
    messageId: 'message-1',
    snapshot: { trackedFileBackups: backups },
  }
}

function writeTranscript(configHome, entries) {
  const transcriptPath = path.join(configHome, `${SESSION}.jsonl`)
  fs.writeFileSync(
    transcriptPath,
    entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
  )
  return transcriptPath
}

function writeBackup(configHome, name, content) {
  const dir = path.join(configHome, 'file-history', SESSION)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), content)
}

test('normalizePath resolves relative paths against the cwd', () => {
  assert.strictEqual(
    normalizePath('src/app.js', '/repo'),
    path.resolve('/repo/src/app.js'),
  )
  assert.strictEqual(
    normalizePath('/other/app.js', '/repo'),
    path.resolve('/other/app.js'),
  )
})

test('readFirstBackups keeps the earliest backup per file', () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const transcript = writeTranscript(home, [
    snapshotEntry({ 'src/a.js': { backupFileName: 'a@v1', version: 1 } }),
    snapshotEntry({
      'src/a.js': { backupFileName: 'a@v2', version: 2 },
      'src/b.js': { backupFileName: 'b@v1', version: 1 },
    }),
  ])

  const backups = readFirstBackups(transcript, cwd)
  assert.strictEqual(
    backups.get(path.join(cwd, 'src/a.js')).backupFileName,
    'a@v1',
  )
  assert.strictEqual(
    backups.get(path.join(cwd, 'src/b.js')).backupFileName,
    'b@v1',
  )
  fs.rmSync(home, { recursive: true, force: true })
})

test('readBackupContent returns the pre-edit content without writing', () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const filePath = path.join(cwd, 'a.js')
  writeBackup(home, 'a@v1', 'original\n')
  const transcript = writeTranscript(home, [
    snapshotEntry({ 'a.js': { backupFileName: 'a@v1', version: 1 } }),
  ])

  assert.deepStrictEqual(
    readBackupContent({
      configHome: home,
      transcriptPath: transcript,
      cwd,
      filePath,
    }),
    { found: true, existed: true, content: 'original\n' },
  )

  const created = writeTranscript(home, [
    snapshotEntry({ 'new.js': { backupFileName: null, version: 1 } }),
  ])
  assert.deepStrictEqual(
    readBackupContent({
      configHome: home,
      transcriptPath: created,
      cwd,
      filePath: path.join(cwd, 'new.js'),
    }),
    { found: true, existed: false, content: '' },
  )
  fs.rmSync(home, { recursive: true, force: true })
})

test('restoreFile restores the pre-edit content', () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const filePath = path.join(cwd, 'src/a.js')
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, 'edited content\n')

  writeBackup(home, 'a@v1', 'original content\n')
  const transcript = writeTranscript(home, [
    snapshotEntry({ 'src/a.js': { backupFileName: 'a@v1', version: 1 } }),
  ])

  const result = restoreFile({
    configHome: home,
    transcriptPath: transcript,
    cwd,
    filePath,
  })

  assert.deepStrictEqual(result, { ok: true, deleted: false })
  assert.strictEqual(fs.readFileSync(filePath, 'utf8'), 'original content\n')
  fs.rmSync(home, { recursive: true, force: true })
})

test('restoreFile deletes files that did not exist before the session', () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const filePath = path.join(cwd, 'new.txt')
  fs.mkdirSync(cwd, { recursive: true })
  fs.writeFileSync(filePath, 'created by agent\n')

  const transcript = writeTranscript(home, [
    snapshotEntry({ 'new.txt': { backupFileName: null, version: 1 } }),
  ])

  const result = restoreFile({
    configHome: home,
    transcriptPath: transcript,
    cwd,
    filePath,
  })

  assert.deepStrictEqual(result, { ok: true, deleted: true })
  assert.strictEqual(fs.existsSync(filePath), false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('restoreFile reports missing snapshots and backups', () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const filePath = path.join(cwd, 'a.js')

  let transcript = writeTranscript(home, [])
  assert.deepStrictEqual(
    restoreFile({
      configHome: home,
      transcriptPath: transcript,
      cwd,
      filePath,
    }),
    { ok: false, reason: 'no-snapshot' },
  )

  transcript = writeTranscript(home, [
    snapshotEntry({ 'a.js': { backupFileName: 'missing@v1', version: 1 } }),
  ])
  const result = restoreFile({
    configHome: home,
    transcriptPath: transcript,
    cwd,
    filePath,
  })
  assert.strictEqual(result.ok, false)
  assert.strictEqual(result.reason, 'restore-failed')

  fs.rmSync(home, { recursive: true, force: true })
})

test('restoreFiles restores several files in one pass', async () => {
  const home = tempDir()
  const cwd = path.join(home, 'repo')
  const edited = path.join(cwd, 'edited.js')
  const created = path.join(cwd, 'created.txt')
  fs.mkdirSync(cwd, { recursive: true })
  fs.writeFileSync(edited, 'after\n')
  fs.writeFileSync(created, 'after\n')

  writeBackup(home, 'edited@v1', 'before\n')
  const transcript = writeTranscript(home, [
    snapshotEntry({
      'edited.js': { backupFileName: 'edited@v1', version: 1 },
      'created.txt': { backupFileName: null, version: 1 },
    }),
  ])

  const results = await restoreFiles({
    configHome: home,
    transcriptPath: transcript,
    cwd,
    filePaths: [edited, created, path.join(cwd, 'missing.js')],
  })

  assert.deepStrictEqual(
    results.map(item => [item.filePath, item.result.ok, item.result.reason]),
    [
      [edited, true, undefined],
      [created, true, undefined],
      [path.join(cwd, 'missing.js'), false, 'no-snapshot'],
    ],
  )
  assert.strictEqual(fs.readFileSync(edited, 'utf8'), 'before\n')
  assert.strictEqual(fs.existsSync(created), false)
  fs.rmSync(home, { recursive: true, force: true })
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
