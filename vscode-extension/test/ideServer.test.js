'use strict'

/** Headless protocol test for the SSE MCP server (no VS Code required). */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { IdeServer } = require('../src/ideServer')

const configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-ide-'))

const fakeHost = {
  async getDiagnostics() {
    return [
      {
        type: 'text',
        text: JSON.stringify([
          {
            uri: 'file:///workspace/app.ts',
            diagnostics: [
              {
                message: 'Type error',
                severity: 'Error',
                source: 'ts',
                code: 'TS2322',
                range: {
                  start: { line: 2, character: 4 },
                  end: { line: 2, character: 9 },
                },
              },
            ],
          },
        ]),
      },
    ]
  },
  async openFile(args) {
    return [{ type: 'text', text: `opened ${args.filePath}` }]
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
    throw new Error('executeCode is not supported')
  },
}

function eventReader(reader) {
  const decoder = new TextDecoder()
  let buffer = ''
  const queue = []
  const waiters = []

  function push(event) {
    if (waiters.length) waiters.shift()(event)
    else queue.push(event)
  }

  ;(async () => {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        push(null)
        return
      }
      buffer += decoder.decode(value, { stream: true })
      let index
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        let event = 'message'
        const data = []
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).trim())
          else if (line.startsWith(':')) {
            // comment / keep-alive
          }
        }
        if (data.length > 0) push({ event, data: data.join('\n') })
      }
    }
  })()

  return () => {
    if (queue.length) return Promise.resolve(queue.shift())
    return new Promise(resolve => waiters.push(resolve))
  }
}

async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.strictEqual(response.status, 202, 'POST should be accepted')
}

async function nextJsonRpc(nextEvent, id) {
  while (true) {
    const event = await nextEvent()
    if (!event) throw new Error('SSE stream closed')
    if (event.event !== 'message') continue
    const message = JSON.parse(event.data)
    if (message.id === id) return message
  }
}

async function main() {
  const server = new IdeServer({
    host: fakeHost,
    workspaceFolders: [path.resolve(__dirname, '..', '..')],
    pid: process.pid,
    configHome,
  })
  await server.start()

  const lockfile = path.join(configHome, 'ide', `${server.port}.lock`)
  const lock = JSON.parse(fs.readFileSync(lockfile, 'utf8'))
  assert.strictEqual(lock.transport, 'sse')
  assert.ok(lock.workspaceFolders.length >= 1)
  console.log('[test] lockfile ok:', server.port)

  const response = await fetch(server.url)
  assert.strictEqual(response.status, 200)
  const nextEvent = eventReader(response.body.getReader())

  const endpointEvent = await nextEvent()
  assert.strictEqual(endpointEvent.event, 'endpoint')
  assert.ok(endpointEvent.data.startsWith('/message?sessionId='))
  const endpoint = new URL(endpointEvent.data, server.url)
  console.log('[test] endpoint:', endpoint.pathname)

  await post(endpoint, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    },
  })
  const init = await nextJsonRpc(nextEvent, 1)
  assert.strictEqual(init.result.serverInfo.name, 'FoolCode VSCode MCP')
  console.log('[test] initialize ok:', init.result.protocolVersion)

  await post(endpoint, { jsonrpc: '2.0', method: 'notifications/initialized' })
  await post(endpoint, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  })
  const list = await nextJsonRpc(nextEvent, 2)
  const names = list.result.tools.map(tool => tool.name)
  for (const expected of [
    'openDiff',
    'getDiagnostics',
    'openFile',
    'close_tab',
    'closeAllDiffTabs',
    'executeCode',
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`)
  }
  console.log('[test] tools/list ok:', names.join(', '))

  await post(endpoint, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'getDiagnostics', arguments: {} },
  })
  const call = await nextJsonRpc(nextEvent, 3)
  const diagnosticPayload = JSON.parse(call.result.content[0].text)
  assert.strictEqual(diagnosticPayload[0].diagnostics[0].severity, 'Error')
  assert.strictEqual(diagnosticPayload[0].uri, 'file:///workspace/app.ts')
  console.log('[test] getDiagnostics ok')

  await post(endpoint, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'executeCode', arguments: { code: '1+1' } },
  })
  const failure = await nextJsonRpc(nextEvent, 4)
  assert.ok(failure.error, 'executeCode should surface an error')
  console.log('[test] executeCode error surfaced')

  server.notifySelection({
    selection: { start: { line: 0, character: 0 }, end: { line: 2, character: 4 } },
    text: 'const x = 1',
    filePath: '/workspace/app.ts',
  })
  let selection
  while (!selection) {
    const event = await nextEvent()
    if (!event) throw new Error('stream closed before selection notification')
    if (event.event !== 'message') continue
    const message = JSON.parse(event.data)
    if (message.method === 'selection_changed') selection = message
  }
  assert.strictEqual(selection.params.text, 'const x = 1')
  console.log('[test] selection_changed notification ok')

  await server.stop()
  assert.ok(!fs.existsSync(lockfile), 'lockfile should be removed on stop')
  fs.rmSync(configHome, { recursive: true, force: true })
  console.log('ALL IDE SERVER ASSERTIONS PASSED')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
