#!/usr/bin/env node
'use strict'

/**
 * Runs the extension integration tests with their mock servers.
 *
 * Each suite starts the mock (unless one is already listening on the port),
 * runs the CLI-backed tests against it, and stops the mock afterwards.
 *
 * The tests launch the CLI bundle at vscode-extension/bundled/foolcode.js;
 * build it first with `bun run --cwd vscode-extension bundle`.
 *
 * Run with `node vscode-extension/scripts/run-integration-tests.js` or
 * `bun run --cwd vscode-extension test:integration`.
 */

const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const treeKill = require('tree-kill')

const extensionDir = path.resolve(__dirname, '..')
const testDir = path.join(extensionDir, 'test')
const bundlePath = path.join(extensionDir, 'bundled', 'foolcode.js')
const TEST_TIMEOUT_MS = 180_000

/**
 * Resolve the bun executable. Node's spawn cannot run a Windows `.cmd` shim,
 * so npm-installed bun is launched through a shell (same rule as
 * phone-bridge/cli-session.ts).
 */
function resolveBun() {
  if (process.env.FOOLCODE_BUN) return process.env.FOOLCODE_BUN
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun'
  const candidates = [
    process.env.BUN_INSTALL && path.join(process.env.BUN_INSTALL, 'bin', exe),
    path.join(os.homedir(), '.bun', 'bin', exe),
    process.platform === 'win32' && process.env.APPDATA
      ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', 'bun.exe')
      : null,
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  const extensions =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : ['']
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of extensions) {
      const candidate = path.join(dir, 'bun' + ext.toLowerCase())
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return process.platform === 'win32' ? 'bun.cmd' : 'bun'
}

function bunCommand(args) {
  const resolved = resolveBun()
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(resolved)) {
    return { file: resolved, args, useShell: false }
  }
  const quote = value =>
    /[\s"&|<>^]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
  return {
    file: [resolved, ...args].map(quote).join(' '),
    args: [],
    useShell: true,
  }
}

const SUITES = [
  {
    mock: 'mock-write.ts',
    port: 8788,
    tests: ['session.test.js', 'bundle.test.js', 'ideCli.test.js'],
  },
  {
    mock: 'mock-image.ts',
    port: 8790,
    tests: ['imageInput.test.js'],
  },
]

function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function waitForPort(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portOpen(port)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for 127.0.0.1:${port}`)
}

function stopMock(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) return resolve()
    treeKill(child.pid, 'SIGTERM', () => resolve())
  })
}

async function runSuite(suite) {
  const mockPath = path.join(testDir, suite.mock)
  let mock = null
  let ours = false

  if (await portOpen(suite.port)) {
    console.log(`\nUsing the mock already listening on :${suite.port}`)
  } else {
    console.log(`\nStarting ${suite.mock} on :${suite.port}`)
    const launch = bunCommand(['run', mockPath])
    mock = spawn(launch.file, launch.args, {
      cwd: path.resolve(extensionDir, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      shell: launch.useShell,
    })
    ours = true
    mock.stderr.on('data', chunk => process.stderr.write(chunk))
    await waitForPort(suite.port)
  }

  let failed = 0
  try {
    for (const file of suite.tests) {
      console.log(`\n=== ${file}`)
      const result = spawnSync(process.execPath, [path.join(testDir, file)], {
        stdio: 'inherit',
        timeout: TEST_TIMEOUT_MS,
      })
      if (result.status !== 0) failed++
    }
  } finally {
    if (ours) await stopMock(mock)
  }
  return failed
}

async function main() {
  if (!fs.existsSync(bundlePath)) {
    console.error(
      `Missing CLI bundle: ${bundlePath}\n` +
        'Build it first: bun run --cwd vscode-extension bundle',
    )
    process.exit(1)
  }

  let failed = 0
  let total = 0
  for (const suite of SUITES) {
    total += suite.tests.length
    failed += await runSuite(suite)
  }

  console.log(`\n${total - failed}/${total} integration test files passed.`)
  if (failed > 0) process.exit(1)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
