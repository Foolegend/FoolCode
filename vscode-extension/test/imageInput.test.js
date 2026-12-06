'use strict'

/**
 * Verifies that an image content block survives the CLI's stream-json input
 * path and reaches the model API.
 *
 * Prerequisite: `bun run vscode-extension/test/mock-image.ts` on :8790.
 * Run: node vscode-extension/test/imageInput.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { FoolCodeSession } = require('../src/foolcodeSession')

// 1x1 transparent PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=='

const envFile = path.join(os.tmpdir(), `foolcode-image-${process.pid}.env`)
fs.writeFileSync(
  envFile,
  [
    'FOOL_CODE_PROVIDER_MANAGED_BY_HOST=1',
    'FOOL_ANTHROPIC_BASE_URL=http://127.0.0.1:8790',
    'FOOL_ANTHROPIC_AUTH_TOKEN=test-token',
    'FOOL_ANTHROPIC_API_KEY=test-key',
    'FOOL_ANTHROPIC_MODEL=claude-mock',
  ].join('\n') + '\n',
)

const session = new FoolCodeSession({
  bundlePath: path.resolve(__dirname, '..', 'bundled', 'foolcode.js'),
  cwd: path.resolve(__dirname, '..', '..'),
  bunPath: 'bun',
  permissionMode: 'default',
  envFile,
  extraArgs: ['--strict-mcp-config'],
})

let finished = false
function finish(code, error) {
  if (finished) return
  finished = true
  session.close().then(() => {
    fs.rmSync(envFile, { force: true })
    if (error) {
      console.error(error)
      process.exit(code)
    }
    console.log('ALL IMAGE ASSERTIONS PASSED')
    process.exit(code)
  })
}

session.on('stderr', text => {
  if (text.trim()) process.stderr.write(text)
})
session.on('error', error => finish(1, error))
session.on('exit', ({ code }) => {
  if (!finished) finish(1, `exited early (${code})`)
})
session.on('message', message => {
  if (message.type !== 'result') return
  try {
    assert.strictEqual(message.subtype, 'success')
    assert.match(
      String(message.result || ''),
      /saw-image/,
      'the model request should contain an image block',
    )
  } catch (error) {
    finish(1, error)
    return
  }
  finish(0)
})
session.on('started', () => {
  session.sendUserMessage([
    { type: 'text', text: 'describe this image' },
    {
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: PNG_BASE64,
      },
    },
  ])
})
session.start()

setTimeout(() => finish(2, 'timed out waiting for an image turn'), 60000)
