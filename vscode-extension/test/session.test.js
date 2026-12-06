'use strict'

/**
 * Headless end-to-end test for the extension's CLI bridge.
 *
 * Prerequisites: vscode-extension/test/mock-write.ts is listening on 127.0.0.1:8788.
 * Run from the repository root:
 *   bun run vscode-extension/test/mock-write.ts &
 *   node vscode-extension/test/session.test.js
 *
 * The session runs the CLI bundled inside the extension; rebuild it first
 * (bun run vscode-extension/scripts/build-bundle.sh) after changing the CLI.
 *
 * Verifies: stream-json turn, can_use_tool round trip, Bash tool result, and
 * a second turn on the same long-lived process.
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { FoolCodeSession } = require('../src/foolcodeSession')

const repoPath = path.resolve(__dirname, '..', '..')
const bundlePath = path.resolve(__dirname, '..', 'bundled', 'foolcode.js')
const envFile = path.join(os.tmpdir(), `foolcode-vscode-test-${process.pid}.env`)

fs.writeFileSync(
  envFile,
  [
    'FOOL_CODE_PROVIDER_MANAGED_BY_HOST=1',
    'FOOL_ANTHROPIC_BASE_URL=http://127.0.0.1:8788',
    'FOOL_ANTHROPIC_AUTH_TOKEN=test-token',
    'FOOL_ANTHROPIC_API_KEY=test-key',
    'FOOL_ANTHROPIC_MODEL=claude-mock',
    'FOOL_ANTHROPIC_DEFAULT_SONNET_MODEL=claude-mock',
    'FOOL_ANTHROPIC_DEFAULT_OPUS_MODEL=claude-mock',
    'FOOL_ANTHROPIC_DEFAULT_HAIKU_MODEL=claude-mock',
  ].join('\n') + '\n',
)

const seen = []
let permissionRequests = 0
let sawToolUse = false
let sawToolResult = false
let toolName = ''
let lastAssistantText = ''
let results = 0
let finished = false

const session = new FoolCodeSession({
  bundlePath,
  cwd: repoPath,
  bunPath: 'bun',
  permissionMode: 'default',
  envFile,
  extraArgs: ['--strict-mcp-config'],
})

function finish(code, error) {
  if (finished) return
  finished = true
  session.close().then(() => {
    fs.rmSync(envFile, { force: true })
    if (error) {
      console.error(error)
      process.exit(code)
    }
    console.log('ALL ASSERTIONS PASSED')
    process.exit(code)
  })
}

session.on('stderr', text => {
  process.stderr.write(text)
})

session.on('permissionRequest', ({ requestId, request }) => {
  permissionRequests += 1
  console.log(
    '[test] permission request:',
    request.tool_name,
    JSON.stringify(request.input),
  )
  session.respondPermission(requestId, 'allow')
})

session.on('message', message => {
  const kind = message.type + (message.subtype ? `/${message.subtype}` : '')
  seen.push(kind)

  if (message.type === 'assistant') {
    for (const block of message.message?.content || []) {
      if (block.type === 'tool_use') {
        sawToolUse = true
        toolName = block.name
        console.log('[test] tool_use:', block.name, JSON.stringify(block.input))
      }
      if (block.type === 'text' && block.text) {
        lastAssistantText = block.text
      }
    }
  }

  if (message.type === 'user') {
    for (const block of message.message?.content || []) {
      if (block.type === 'tool_result') {
        sawToolResult = true
        console.log(
          '[test] tool_result:',
          JSON.stringify(block.content).slice(0, 140),
          'is_error=',
          Boolean(block.is_error),
        )
      }
    }
  }

  if (message.type === 'result') {
    results += 1
    console.log('[test] result:', message.subtype, '->', message.result)
    if (results === 1) {
      try {
        assert.ok(permissionRequests >= 1, 'expected a can_use_tool request')
        assert.ok(sawToolUse, 'expected a tool_use block')
        assert.strictEqual(toolName, 'Write', 'expected a Write tool call')
        assert.ok(sawToolResult, 'expected a tool_result block')
        assert.ok(
          /pong-after-write/.test(lastAssistantText),
          'expected the model to see the tool result',
        )
        assert.ok(
          fs.existsSync(path.join(repoPath, 'mock-permission-write.txt')),
          'expected the approved Write tool to create the file',
        )
        fs.rmSync(path.join(repoPath, 'mock-permission-write.txt'), {
          force: true,
        })
      } catch (error) {
        finish(1, error)
        return
      }
      session.sendUserText('hello again')
    } else if (results === 2) {
      try {
        assert.ok(/pong/.test(lastAssistantText), 'expected a second turn reply')
        assert.ok(
          seen.includes('system/init'),
          'expected an init message',
        )
      } catch (error) {
        finish(1, error)
        return
      }
      finish(0)
    }
  }
})

session.on('error', error => {
  finish(1, `session error: ${error && error.stack ? error.stack : error}`)
})

session.on('exit', ({ code, signal }) => {
  if (!finished && results < 2) {
    finish(1, `session exited early (code=${code}, signal=${signal})`)
  }
})

session.on('started', () => {
  console.log('[test] CLI started')
  session.sendUserText('WRITECALL')
})

session.start()

setTimeout(() => {
  finish(2, `timed out; recent events: ${seen.slice(-15).join(', ')}`)
}, 120000)
