'use strict'

/**
 * Headless tests for permission responses, including AskUserQuestion answers.
 *
 * Run from the repository root:
 *   node vscode-extension/test/permissionResponse.test.js
 */

const assert = require('node:assert')

const { FoolCodeSession } = require('../src/foolcodeSession')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function makeSession(input) {
  const session = new FoolCodeSession({})
  let captured
  session.write = message => {
    captured = message
    return true
  }
  session.pendingPermissions.set('req-1', {
    tool_use_id: 'tool-1',
    input,
    permission_suggestions: [],
  })
  return { session, captured: () => captured }
}

test('allow merges collected answers into the tool input', () => {
  const input = {
    questions: [
      {
        question: 'Which approach?',
        header: 'Approach',
        options: [{ label: 'A', description: 'first' }],
        multiSelect: false,
      },
    ],
  }
  const { session, captured } = makeSession(input)

  assert.strictEqual(
    session.respondPermission('req-1', 'allow', undefined, {
      'Which approach?': 'A',
    }),
    true,
  )

  const response = captured().response.response
  assert.strictEqual(captured().type, 'control_response')
  assert.strictEqual(captured().response.request_id, 'req-1')
  assert.strictEqual(response.behavior, 'allow')
  assert.strictEqual(response.toolUseID, 'tool-1')
  assert.deepStrictEqual(response.updatedInput, {
    ...input,
    answers: { 'Which approach?': 'A' },
  })
})

test('allow without answers leaves the input untouched', () => {
  const input = { command: 'git status' }
  const { session, captured } = makeSession(input)

  session.respondPermission('req-1', 'allow')

  const response = captured().response.response
  assert.strictEqual(response.behavior, 'allow')
  assert.strictEqual(response.updatedInput, input)
})

test('deny ignores answers and returns a rejection', () => {
  const input = { questions: [] }
  const { session, captured } = makeSession(input)

  session.respondPermission('req-1', 'deny', 'not now', {
    'Which approach?': 'A',
  })

  const response = captured().response.response
  assert.strictEqual(response.behavior, 'deny')
  assert.strictEqual(response.message, 'not now')
  assert.strictEqual(response.updatedInput, undefined)
})

test('unknown request ids are ignored', () => {
  const { session } = makeSession({ questions: [] })
  assert.strictEqual(session.respondPermission('missing', 'allow'), false)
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
