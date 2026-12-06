'use strict'

/**
 * Headless test for the CLI control requests the extension sends.
 *
 * Run from the repository root:
 *   node vscode-extension/test/controlRequests.test.js
 *
 * The session is not started: `write` is stubbed so the payloads can be
 * inspected without a CLI process.
 */

const assert = require('node:assert')

const { FoolCodeSession } = require('../src/foolcodeSession')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function stubbedSession() {
  const session = new FoolCodeSession({ bundlePath: 'unused', cwd: '.' })
  const sent = []
  session.write = message => {
    sent.push(message)
    return true
  }
  return { session, sent }
}

test('setModel sends a set_model control request', () => {
  const { session, sent } = stubbedSession()
  const ok = session.setModel('deepseek-v4-pro')
  assert.strictEqual(ok, true)
  assert.strictEqual(sent.length, 1)

  const message = sent[0]
  assert.strictEqual(message.type, 'control_request')
  assert.strictEqual(message.request.subtype, 'set_model')
  assert.strictEqual(message.request.model, 'deepseek-v4-pro')
  assert.ok(message.request_id)
})

test('setModel ignores an empty model', () => {
  const { session, sent } = stubbedSession()
  assert.strictEqual(session.setModel('   '), false)
  assert.strictEqual(sent.length, 0)
})

test('a successful response emits modelChanged', () => {
  const { session, sent } = stubbedSession()
  const seen = []
  session.on('modelChanged', payload => seen.push(payload))
  session.on('modelError', payload => seen.push(payload))

  session.setModel('deepseek-v4-pro')
  const requestId = sent[0].request_id
  session.onMessage({
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, response: {} },
  })

  assert.deepStrictEqual(seen, [{ model: 'deepseek-v4-pro' }])
})

test('a failed response emits modelError', () => {
  const { session, sent } = stubbedSession()
  const seen = []
  session.on('modelChanged', payload => seen.push(payload))
  session.on('modelError', payload => seen.push(payload))

  session.setModel('nope')
  const requestId = sent[0].request_id
  session.onMessage({
    type: 'control_response',
    response: { subtype: 'error', request_id: requestId, error: 'bad model' },
  })

  assert.deepStrictEqual(seen, [{ model: 'nope', error: 'bad model' }])
})

test('setPermissionMode still sends its own control request', () => {
  const { session, sent } = stubbedSession()
  const seen = []
  session.on('permissionModeChanged', payload => seen.push(payload))

  session.setPermissionMode('plan')
  assert.strictEqual(sent[0].request.subtype, 'set_permission_mode')
  assert.strictEqual(sent[0].request.mode, 'plan')

  session.onMessage({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: sent[0].request_id,
      response: {},
    },
  })
  assert.deepStrictEqual(seen, [{ mode: 'plan' }])
})

try {
  for (const { name, fn } of tests) {
    fn()
    console.log(`ok - ${name}`)
  }
  console.log(`\nALL ${tests.length} TESTS PASSED`)
} catch (error) {
  console.error(error)
  process.exit(1)
}
