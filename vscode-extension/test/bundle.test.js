'use strict'

/**
 * Verifies the self-contained CLI shipped in the VSIX.
 *
 * Runs from an empty temp directory (no checkout, no node_modules) and
 * exercises streaming, a permission prompt, a real Write tool call, and a
 * second turn against the mock server on :8788.
 *
 *   bun run vscode-extension/test/mock-write.ts &
 *   node vscode-extension/test/bundle.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { FoolCodeSession } = require('../src/foolcodeSession')

const bundlePath = path.resolve(__dirname, '..', 'bundled', 'foolcode.js')
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-bundle-work-'))
const envFile = path.join(os.tmpdir(), `foolcode-bundle-${process.pid}.env`)
const writtenFile = path.join(workDir, 'mock-permission-write.txt')

fs.writeFileSync(
  envFile,
  [
    'FOOL_CODE_PROVIDER_MANAGED_BY_HOST=1',
    'FOOL_ANTHROPIC_BASE_URL=http://127.0.0.1:8788',
    'FOOL_ANTHROPIC_AUTH_TOKEN=test-token',
    'FOOL_ANTHROPIC_API_KEY=test-key',
    'FOOL_ANTHROPIC_MODEL=claude-mock',
  ].join('\n') + '\n',
)

assert.ok(fs.existsSync(bundlePath), `missing bundle: ${bundlePath}`)

const session = new FoolCodeSession({
  bundlePath,
  cwd: workDir,
  bunPath: 'bun',
  permissionMode: 'default',
  envFile,
  extraArgs: ['--strict-mcp-config'],
})

let permissionRequests = 0
let sawWrite = false
let sawResult = false
let lastText = ''
let results = 0
let finished = false

function finish(code, error) {
  if (finished) return
  finished = true
  session.close().then(() => {
    fs.rmSync(envFile, { force: true })
    fs.rmSync(workDir, { recursive: true, force: true })
    if (error) {
      console.error(error)
      process.exit(code)
    }
    console.log('ALL BUNDLE ASSERTIONS PASSED')
    process.exit(code)
  })
}

session.on('stderr', () => {})
session.on('error', error => finish(1, error))

session.on('permissionRequest', ({ requestId, request }) => {
  permissionRequests += 1
  console.log('[test] permission:', request.tool_name)
  session.respondPermission(requestId, 'allow')
})

session.on('message', message => {
  if (message.type === 'assistant') {
    for (const block of message.message?.content || []) {
      if (block.type === 'tool_use' && block.name === 'Write') sawWrite = true
      if (block.type === 'text' && block.text) lastText = block.text
    }
  }
  if (message.type === 'result') {
    results += 1
    sawResult = true
    if (results === 1) {
      try {
        assert.ok(permissionRequests >= 1, 'expected a permission request')
        assert.ok(sawWrite, 'expected a Write tool call')
        assert.ok(
          fs.existsSync(writtenFile),
          `expected the bundled CLI to write ${writtenFile}`,
        )
        assert.ok(/pong-after-write/.test(lastText), 'expected tool result in reply')
      } catch (error) {
        finish(1, error)
        return
      }
      session.sendUserText('hello again')
    } else if (results === 2) {
      try {
        assert.ok(/pong/.test(lastText), 'expected a second turn reply')
      } catch (error) {
        finish(1, error)
        return
      }
      finish(0)
    }
  }
})

session.on('exit', ({ code }) => {
  if (!finished && results < 2) finish(1, `exited early (${code})`)
})
session.on('started', () => {
  console.log('[test] bundled CLI started from', workDir)
  session.sendUserText('WRITECALL')
})
session.start()

setTimeout(() => {
  finish(2, `timed out (sawResult=${sawResult})`)
}, 120000)
