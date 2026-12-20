'use strict'

/**
 * Headless tests for recognizing model configuration errors from API/CLI
 * messages.
 *
 * Run from the repository root:
 *   node vscode-extension/test/modelErrors.test.js
 */

const assert = require('node:assert')

const {
  collectCliErrorText,
  classifyModelError,
  buildModelErrorGuidance,
} = require('../src/modelErrors')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('classifies authentication failures', () => {
  for (const text of [
    'Invalid API key · Fix external API key',
    'Failed to authenticate. API Error: 401 {"type":"authentication_error","message":"invalid x-api-key"}',
    'OAuth token revoked · Please run /login',
    'authentication_failed',
  ]) {
    const problem = classifyModelError(text)
    assert.ok(problem, `expected auth classification for: ${text}`)
    assert.strictEqual(problem.kind, 'auth')
  }
})

test('classifies model availability errors', () => {
  for (const text of [
    'The model MiniMax-M9 is not available on your deployment.',
    "There's an issue with the selected model (claude-x). It may not exist",
    'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model not found"}}',
  ]) {
    const problem = classifyModelError(text)
    assert.ok(problem, `expected model classification for: ${text}`)
    assert.strictEqual(problem.kind, 'model')
  }
})

test('classifies endpoint/network errors', () => {
  for (const text of [
    'API Error: Connection error: fetch failed',
    'Error: connect ECONNREFUSED 127.0.0.1:8788',
    'getaddrinfo ENOTFOUND api.example.test',
  ]) {
    const problem = classifyModelError(text)
    assert.ok(problem, `expected endpoint classification for: ${text}`)
    assert.strictEqual(problem.kind, 'endpoint')
  }
})

test('ignores unrelated errors', () => {
  assert.strictEqual(classifyModelError('Tool execution failed: ENOENT'), null)
  assert.strictEqual(classifyModelError(''), null)
})

test('collects error text from CLI assistant and result messages', () => {
  const assistant = {
    type: 'assistant',
    message: {
      isApiErrorMessage: true,
      error: 'authentication_failed',
      errorDetails: '401 unauthorized',
      content: [{ type: 'text', text: 'Invalid API key' }],
    },
  }
  const text = collectCliErrorText(assistant)
  assert.match(text, /authentication_failed/)
  assert.match(text, /401 unauthorized/)
  assert.match(text, /Invalid API key/)

  const result = {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: ['API Error: 404 model not found'],
  }
  assert.match(collectCliErrorText(result), /model not found/)

  // Shape emitted by queryHelpers for stream-json: error is top-level, the
  // error text lives in message.content.
  const sdkAssistant = {
    type: 'assistant',
    error: 'invalid_request',
    message: {
      content: [
        {
          type: 'text',
          text: "There's an issue with the selected model (claude-x). It may not exist",
        },
      ],
    },
  }
  const sdkText = collectCliErrorText(sdkAssistant)
  assert.match(sdkText, /selected model/)
  assert.strictEqual(classifyModelError(sdkText).kind, 'model')
})

test('guidance points at the right settings fields', () => {
  const auth = buildModelErrorGuidance(
    { kind: 'auth' },
    { settingsPath: '/tmp/settings.json', providerLabel: 'DeepSeek' },
  )
  assert.match(auth.message, /鉴权失败/)
  assert.match(auth.detail, /\/tmp\/settings\.json/)
  assert.match(auth.detail, /DeepSeek/)
  assert.match(auth.detail, /authToken/)
  assert.match(auth.detail, /apiKey/)

  const model = buildModelErrorGuidance(
    { kind: 'model' },
    { settingsPath: '/tmp/settings.json' },
  )
  assert.match(model.message, /模型不可用/)
  assert.match(model.detail, /defaultModel|models/)

  const endpoint = buildModelErrorGuidance(
    { kind: 'endpoint' },
    { settingsPath: '/tmp/settings.json' },
  )
  assert.match(endpoint.message, /baseUrl/)
  assert.match(endpoint.detail, /baseUrl/)
})

for (const { name, fn } of tests) {
  fn()
  console.log(`ok - ${name}`)
}
console.log(`\nALL ${tests.length} TESTS PASSED`)
