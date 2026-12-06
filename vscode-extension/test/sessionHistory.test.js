'use strict'

/**
 * Headless tests for CLI session discovery and transcript replay.
 *
 * Run from the repository root:
 *   node vscode-extension/test/sessionHistory.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  findSession,
  findProjectDirs,
  listSessions,
  deleteSession,
  loadTranscriptItems,
  sanitizeProjectPath,
} = require('../src/sessionHistory')

const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'
const SESSION_C = '33333333-3333-4333-8333-333333333333'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-session-'))
}

function writeSession(configHome, cwd, sessionId, entries, mtimeMs) {
  const projectDir = path.join(configHome, 'projects', sanitizeProjectPath(cwd))
  fs.mkdirSync(projectDir, { recursive: true })
  const filePath = path.join(projectDir, `${sessionId}.jsonl`)
  fs.writeFileSync(
    filePath,
    entries.map(entry => JSON.stringify(entry)).join('\n') + '\n',
  )
  if (Number.isFinite(mtimeMs)) {
    fs.utimesSync(filePath, mtimeMs / 1000, mtimeMs / 1000)
  }
  return filePath
}

function userEntry(cwd, sessionId, text) {
  return {
    type: 'user',
    isSidechain: false,
    cwd,
    sessionId,
    message: { role: 'user', content: [{ type: 'text', text }] },
  }
}

function assistantEntry(sessionId, text) {
  return {
    type: 'assistant',
    isSidechain: false,
    sessionId,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }
}

function toolResultEntry(cwd, sessionId, toolUseId) {
  return {
    type: 'user',
    isSidechain: false,
    cwd,
    sessionId,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: 'ok',
        },
      ],
    },
  }
}

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('sanitizeProjectPath mirrors the CLI encoding', () => {
  assert.strictEqual(
    sanitizeProjectPath('/home/me/project one'),
    '-home-me-project-one',
  )
  assert.strictEqual(
    sanitizeProjectPath('C:\\Users\\me\\project'),
    'C--Users-me-project',
  )
})

test('listSessions returns recent sessions for the cwd, newest first', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work', 'app')
  writeSession(
    home,
    cwd,
    SESSION_A,
    [
      { type: 'queue-operation', operation: 'enqueue' },
      userEntry(cwd, SESSION_A, 'first question'),
      assistantEntry(SESSION_A, 'first answer'),
      { type: 'last-prompt', lastPrompt: 'first question' },
    ],
    1_000,
  )
  writeSession(
    home,
    cwd,
    SESSION_B,
    [
      userEntry(cwd, SESSION_B, 'second question'),
      assistantEntry(SESSION_B, 'second answer'),
      { type: 'last-prompt', lastPrompt: 'second question' },
    ],
    2_000,
  )

  const sessions = listSessions(home, cwd)
  assert.strictEqual(sessions.length, 2)
  assert.strictEqual(sessions[0].sessionId, SESSION_B)
  assert.strictEqual(sessions[0].summary, 'second question')
  assert.strictEqual(sessions[0].cwd, cwd)
  assert.strictEqual(sessions[1].sessionId, SESSION_A)

  const limited = listSessions(home, cwd, { limit: 1 })
  assert.strictEqual(limited.length, 1)
  assert.strictEqual(limited[0].sessionId, SESSION_B)

  fs.rmSync(home, { recursive: true, force: true })
})

test('listSessions prefers a custom title over the first prompt', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  writeSession(home, cwd, SESSION_A, [
    userEntry(cwd, SESSION_A, 'original prompt'),
    { type: 'summary', summary: 'ai generated title' },
    { type: 'custom-title', customTitle: 'release notes' },
    { type: 'tag', tag: 'release' },
    assistantEntry(SESSION_A, 'answer'),
  ])

  const [session] = listSessions(home, cwd)
  assert.strictEqual(session.summary, 'release notes')
  fs.rmSync(home, { recursive: true, force: true })
})

test('listSessions ignores non-UUID, empty, and sidechain files', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  const projectDir = path.join(home, 'projects', sanitizeProjectPath(cwd))
  fs.mkdirSync(projectDir, { recursive: true })
  fs.writeFileSync(path.join(projectDir, 'not-a-session.jsonl'), '{}\n')
  fs.writeFileSync(path.join(projectDir, `${SESSION_C}.jsonl`), '')
  fs.writeFileSync(
    path.join(projectDir, `${SESSION_A}.jsonl`),
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      message: { role: 'assistant', content: [] },
    }) + '\n',
  )

  assert.deepStrictEqual(listSessions(home, cwd), [])
  fs.rmSync(home, { recursive: true, force: true })
})

test('listSessions falls back to scanning all projects for a matching cwd', () => {
  const home = tempDir()
  const cwd = path.join(home, 'workspace')
  const otherDir = path.join(home, 'projects', '-some-other-project')
  fs.mkdirSync(otherDir, { recursive: true })
  const filePath = path.join(otherDir, `${SESSION_A}.jsonl`)
  fs.writeFileSync(
    filePath,
    [userEntry(cwd, SESSION_A, 'cross-directory prompt'), assistantEntry(SESSION_A, 'ok')]
      .map(entry => JSON.stringify(entry))
      .join('\n') + '\n',
  )

  const [session] = listSessions(home, cwd)
  assert.strictEqual(session.sessionId, SESSION_A)
  fs.rmSync(home, { recursive: true, force: true })
})

test('findSession resolves a UUID and a .jsonl path', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  const filePath = writeSession(home, cwd, SESSION_A, [
    userEntry(cwd, SESSION_A, 'hello'),
  ])

  assert.strictEqual(findSession(home, cwd, SESSION_A).filePath, filePath)
  assert.strictEqual(findSession(home, cwd, filePath).sessionId, SESSION_A)
  assert.strictEqual(findSession(home, cwd, SESSION_B), null)
  assert.strictEqual(findSession(home, cwd, 'not-a-uuid'), null)

  fs.rmSync(home, { recursive: true, force: true })
})

test('findProjectDirs matches long paths by prefix', () => {
  const home = tempDir()
  const cwd = path.join(home, 'x'.repeat(260))
  const prefix = sanitizeProjectPath(cwd).slice(0, 200)
  const projectDir = path.join(home, 'projects', `${prefix}-deadbeef`)
  fs.mkdirSync(projectDir, { recursive: true })

  assert.deepStrictEqual(findProjectDirs(home, cwd), [projectDir])
  fs.rmSync(home, { recursive: true, force: true })
})

test('deleteSession removes the transcript and file history', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  const filePath = writeSession(home, cwd, SESSION_A, [
    userEntry(cwd, SESSION_A, 'delete me'),
  ])
  const historyDir = path.join(home, 'file-history', SESSION_A)
  fs.mkdirSync(historyDir, { recursive: true })
  fs.writeFileSync(path.join(historyDir, 'snapshot'), 'x')

  const result = deleteSession(home, cwd, SESSION_A)
  assert.strictEqual(result.ok, true)
  assert.ok(!fs.existsSync(filePath), 'transcript should be gone')
  assert.ok(!fs.existsSync(historyDir), 'file history should be gone')
  assert.strictEqual(listSessions(home, cwd).length, 0)

  const missing = deleteSession(home, cwd, SESSION_A)
  assert.strictEqual(missing.ok, false)
  assert.ok(missing.error)

  const invalid = deleteSession(home, cwd, '../../escape')
  assert.strictEqual(invalid.ok, false)

  fs.rmSync(home, { recursive: true, force: true })
})

test('loadTranscriptItems converts a transcript to webview replay items', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  const sessionId = SESSION_A
  const filePath = writeSession(home, cwd, sessionId, [
    { type: 'queue-operation', operation: 'dequeue' },
    userEntry(cwd, sessionId, 'do the thing'),
    assistantEntry(sessionId, 'here is the plan'),
    toolResultEntry(cwd, sessionId, 'tool-1'),
    {
      type: 'assistant',
      isSidechain: true,
      message: { role: 'assistant', content: [{ type: 'text', text: 'subagent' }] },
    },
    {
      type: 'user',
      isSidechain: false,
      cwd,
      sessionId,
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>internal</system-reminder>' }],
      },
    },
  ])

  const items = loadTranscriptItems(filePath)
  assert.deepStrictEqual(
    items.map(item => item.type),
    ['userMessage', 'event', 'event'],
  )
  assert.strictEqual(items[0].text, 'do the thing')
  assert.strictEqual(items[1].event.type, 'assistant')
  assert.strictEqual(items[2].event.type, 'user')
  assert.deepStrictEqual(
    items[2].event.message.content.map(block => block.type),
    ['tool_result'],
  )

  const limited = loadTranscriptItems(filePath, { limit: 1 })
  assert.strictEqual(limited.length, 1)
  assert.strictEqual(limited[0].type, 'event')

  fs.rmSync(home, { recursive: true, force: true })
})

test('loadTranscriptItems restores user images from a transcript', () => {
  const home = tempDir()
  const cwd = path.join(home, 'work')
  const sessionId = SESSION_A
  const filePath = writeSession(home, cwd, sessionId, [
    {
      type: 'user',
      isSidechain: false,
      cwd,
      sessionId,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '看看这个截图' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'iVBORw0KGgoAAAANSUhEUg==',
            },
          },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/svg+xml',
              data: 'PHN2Zz48L3N2Zz4=',
            },
          },
        ],
      },
    },
  ])

  const items = loadTranscriptItems(filePath)
  assert.strictEqual(items.length, 1)
  assert.deepStrictEqual(items[0], {
    type: 'userMessage',
    text: '看看这个截图',
    images: [
      {
        mediaType: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUg==',
        name: 'pasted-image',
      },
    ],
  })

  fs.rmSync(home, { recursive: true, force: true })
})

test('loadTranscriptItems returns [] for missing files', () => {
  assert.deepStrictEqual(
    loadTranscriptItems(path.join(tempDir(), 'missing.jsonl')),
    [],
  )
})

try {
  for (const { name, fn } of tests) {
    fn()
    console.log(`ok - ${name}`)
  }
  console.log(`\nALL ${tests.length} TESTS PASSED`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
