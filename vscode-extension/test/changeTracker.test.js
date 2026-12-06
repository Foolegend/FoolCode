'use strict'

/**
 * Headless tests for the changed-files tracker.
 *
 * Run from the repository root:
 *   node vscode-extension/test/changeTracker.test.js
 */

const assert = require('node:assert')

const {
  countLines,
  trackToolUse,
  trackAssistantMessage,
  trackPendingToolUses,
  commitToolResults,
  trackTranscriptItems,
  summarizeChanges,
} = require('../src/changeTracker')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('countLines handles empty and multi-line strings', () => {
  assert.strictEqual(countLines(''), 0)
  assert.strictEqual(countLines('one'), 1)
  assert.strictEqual(countLines('one\ntwo'), 2)
  assert.strictEqual(countLines('one\n'), 2)
  assert.strictEqual(countLines(undefined), 0)
})

test('Edit accumulates inserted and removed lines per file', () => {
  const changes = new Map()
  trackToolUse(changes, 'Edit', {
    file_path: '/repo/a.js',
    old_string: 'old',
    new_string: 'new\nlines',
  })
  trackToolUse(changes, 'Edit', {
    file_path: '/repo/a.js',
    old_string: 'x\ny',
    new_string: 'z',
  })

  assert.deepStrictEqual(summarizeChanges(changes), [
    { path: '/repo/a.js', added: 3, removed: 3, edits: 2 },
  ])
})

test('MultiEdit sums every edit in the call', () => {
  const changes = new Map()
  trackToolUse(changes, 'MultiEdit', {
    file_path: '/repo/b.js',
    edits: [
      { old_string: 'a', new_string: 'b\nc' },
      { old_string: 'd\ne', new_string: 'f' },
    ],
  })

  assert.deepStrictEqual(summarizeChanges(changes), [
    { path: '/repo/b.js', added: 3, removed: 3, edits: 1 },
  ])
})

test('Write and NotebookEdit count content as additions', () => {
  const changes = new Map()
  trackToolUse(changes, 'Write', {
    file_path: '/repo/new.js',
    content: 'a\nb\nc',
  })
  trackToolUse(changes, 'NotebookEdit', {
    notebook_path: '/repo/n.ipynb',
    new_source: 'x\ny',
  })

  assert.deepStrictEqual(summarizeChanges(changes), [
    { path: '/repo/new.js', added: 3, removed: 0, edits: 1 },
    { path: '/repo/n.ipynb', added: 2, removed: 0, edits: 1 },
  ])
})

test('unknown tools and missing paths are ignored', () => {
  const changes = new Map()
  trackToolUse(changes, 'Read', { file_path: '/repo/a.js' })
  trackToolUse(changes, 'Edit', { old_string: 'a', new_string: 'b' })
  trackToolUse(changes, 'Edit', null)

  assert.deepStrictEqual(summarizeChanges(changes), [])
})

const editMessage = {
  type: 'assistant',
  message: {
    content: [
      { type: 'text', text: 'editing' },
      {
        type: 'tool_use',
        id: 't1',
        name: 'Edit',
        input: {
          file_path: '/repo/c.js',
          old_string: 'a',
          new_string: 'b',
        },
      },
    ],
  },
}

const resultMessage = isError => ({
  type: 'user',
  message: {
    content: [{ type: 'tool_result', tool_use_id: 't1', is_error: isError }],
  },
})

test('assistant messages can feed the tracker directly', () => {
  const changes = new Map()
  trackAssistantMessage(changes, editMessage)
  assert.deepStrictEqual(summarizeChanges(changes), [
    { path: '/repo/c.js', added: 1, removed: 1, edits: 1 },
  ])
})

test('pending edits are counted only after a successful tool result', () => {
  const pending = new Map()
  const changes = new Map()

  trackPendingToolUses(pending, editMessage)
  assert.strictEqual(pending.size, 1)
  assert.deepStrictEqual(summarizeChanges(changes), [])

  commitToolResults(changes, pending, resultMessage(true))
  assert.strictEqual(pending.size, 0)
  assert.deepStrictEqual(summarizeChanges(changes), [])

  trackPendingToolUses(pending, editMessage)
  commitToolResults(changes, pending, resultMessage(false))
  assert.deepStrictEqual(summarizeChanges(changes), [
    { path: '/repo/c.js', added: 1, removed: 1, edits: 1 },
  ])
})

test('replayed transcripts count edits that have successful results', () => {
  const replayed = trackTranscriptItems([
    { type: 'event', event: editMessage },
    { type: 'event', event: resultMessage(false) },
    { type: 'userMessage', text: 'hi' },
  ])
  assert.deepStrictEqual(summarizeChanges(replayed), [
    { path: '/repo/c.js', added: 1, removed: 1, edits: 1 },
  ])

  const denied = trackTranscriptItems([
    { type: 'event', event: editMessage },
    { type: 'event', event: resultMessage(true) },
  ])
  assert.deepStrictEqual(summarizeChanges(denied), [])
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
