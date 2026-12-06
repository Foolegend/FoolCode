'use strict'

/**
 * Integration test: the real FoolCode CLI connects to the extension's SSE MCP
 * server via --mcp-config.
 *
 * Prerequisite: `bun run vscode-extension/test/mock-write.ts` on :8788.
 * Run: node vscode-extension/test/ideCli.test.js
 *
 * The session runs the CLI bundled inside the extension; rebuild it first
 * (bun run vscode-extension/scripts/build-bundle.sh) after changing the CLI.
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { IdeServer } = require('../src/ideServer')
const { FoolCodeSession } = require('../src/foolcodeSession')

const repoPath = path.resolve(__dirname, '..', '..')
const envFile = path.join(os.tmpdir(), `foolcode-ide-cli-${process.pid}.env`)
const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-ide-cli-'))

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

const host = {
  async getDiagnostics() {
    return [
      {
        type: 'text',
        text: JSON.stringify([
          {
            uri: 'file:///workspace/app.ts',
            diagnostics: [
              {
                message: 'demo',
                severity: 'Warning',
                range: {
                  start: { line: 0, character: 0 },
                  end: { line: 0, character: 1 },
                },
              },
            ],
          },
        ]),
      },
    ]
  },
  async openFile() {
    return [{ type: 'text', text: 'opened' }]
  },
  async openDiff() {
    return [{ type: 'text', text: 'TAB_CLOSED' }]
  },
  async closeTab() {
    return [{ type: 'text', text: 'TAB_CLOSED' }]
  },
  async closeAllDiffTabs() {
    return [{ type: 'text', text: 'TABS_CLOSED' }]
  },
  async executeCode() {
    throw new Error('unsupported')
  },
}

async function main() {
  const ideServer = new IdeServer({
    host,
    workspaceFolders: [repoPath],
    pid: process.pid,
    configHome,
  })
  await ideServer.start()
  console.log('[test] ide server:', ideServer.url)

  const session = new FoolCodeSession({
    bundlePath: path.resolve(__dirname, '..', 'bundled', 'foolcode.js'),
    cwd: repoPath,
    bunPath: 'bun',
    permissionMode: 'default',
    envFile,
    extraArgs: ['--strict-mcp-config'],
    mcpConfig: JSON.stringify(ideServer.mcpConfig),
  })

  let mcpConfigured = false
  let mcpConnected = false
  let sseSessions = 0
  let finished = false

  const finish = async (code, error) => {
    if (finished) return
    finished = true
    await session.close().catch(() => {})
    await ideServer.stop().catch(() => {})
    fs.rmSync(envFile, { force: true })
    fs.rmSync(configHome, { recursive: true, force: true })
    if (error) {
      console.error(error)
      process.exit(code)
    }
    console.log('ALL IDE CLI ASSERTIONS PASSED')
    process.exit(code)
  }

  session.on('stderr', () => {})
  session.on('error', error => finish(1, error))
  session.on('message', message => {
    if (message.type === 'system' && message.subtype === 'init') {
      const servers = Array.isArray(message.mcp_servers)
        ? message.mcp_servers
        : []
      console.log('[test] mcp_servers:', JSON.stringify(servers))
      const ide = servers.find(server => server.name === 'ide')
      if (ide) {
        mcpConfigured = true
        if (/connected/i.test(ide.status)) mcpConnected = true
      }
    }
    if (message.type === 'result') {
      setTimeout(() => {
        const liveSessions = ideServer.sessions.size
        if (!mcpConfigured) {
          finish(1, 'CLI did not report the ide MCP server at all')
          return
        }
        if (!mcpConnected && liveSessions < 1) {
          finish(1, 'extension SSE server saw no client connection')
          return
        }
        console.log(
          '[test] ide connected (reported=' + mcpConnected + ', sessions=' + liveSessions + ')',
        )
        finish(0)
      }, 500)
    }
  })
  session.on('started', () => session.sendUserText('hello'))
  session.on('exit', ({ code }) => {
    if (!finished) finish(1, `session exited early (${code})`)
  })

  session.start()

  setTimeout(
    () => finish(2, 'timed out waiting for the CLI to use the MCP server'),
    90000,
  )
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
