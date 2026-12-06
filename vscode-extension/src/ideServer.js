'use strict'

/**
 * Minimal MCP server for VS Code, spoken over SSE.
 *
 * FoolCode's IDE client connects to an SSE endpoint discovered from
 * `~/.fool/ide/<port>.lock`, or is pointed here directly via `--mcp-config`
 * (`{"mcpServers":{"ide":{"type":"sse","url":"http://127.0.0.1:<port>/sse"}}}`).
 *
 * The transport is intentionally dependency-free:
 *   GET  /sse                     -> text/event-stream, starts with `endpoint`
 *   POST /message?sessionId=...   -> JSON-RPC message from the client
 *
 * All VS Code access is delegated to `options.host`, so this module can be
 * tested headlessly with a fake host.
 */

const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')

const PROTOCOL_VERSION = '2024-11-05'
const SERVER_INFO = { name: 'FoolCode VSCode MCP', version: '0.1.0' }

const TOOLS = [
  {
    name: 'openDiff',
    description: 'Open a diff for the file in the VS Code editor',
    inputSchema: {
      type: 'object',
      properties: {
        old_file_path: { type: 'string', description: 'Path to the original file' },
        new_file_path: { type: 'string', description: 'Path to the modified file' },
        new_file_contents: { type: 'string', description: 'Proposed file contents' },
        tab_name: { type: 'string', description: 'Diff editor tab title' },
      },
    },
  },
  {
    name: 'getDiagnostics',
    description: 'Get language diagnostics from VS Code',
    inputSchema: {
      type: 'object',
      properties: {
        uri: {
          type: 'string',
          description: 'Optional file URI to limit diagnostics to',
        },
      },
    },
  },
  {
    name: 'openFile',
    description: 'Open a file in the VS Code editor',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or workspace-relative path' },
        preview: { type: 'boolean', description: 'Open in preview mode' },
        startText: { type: 'string', description: 'Text to select from' },
        endText: { type: 'string', description: 'Text to select to' },
        selectToEndOfLine: { type: 'boolean' },
        makeFrontmost: { type: 'boolean' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'close_tab',
    description: 'Close an editor tab by title or file name',
    inputSchema: {
      type: 'object',
      properties: { tab_name: { type: 'string' } },
      required: ['tab_name'],
    },
  },
  {
    name: 'closeAllDiffTabs',
    description: 'Close all FoolCode diff tabs',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'executeCode',
    description:
      'Execute code in a Jupyter kernel. Not supported by this extension.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        filePath: { type: 'string' },
      },
    },
  },
]

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

class IdeServer {
  constructor(options) {
    this.host = options.host
    this.workspaceFolders = options.workspaceFolders || []
    this.ideName = options.ideName || 'Visual Studio Code'
    this.pid = options.pid || process.pid
    this.runningInWindows =
      options.runningInWindows !== undefined
        ? options.runningInWindows
        : process.platform === 'win32'
    this.configHome = options.configHome
    this.server = null
    this.port = null
    this.lockfile = null
    this.sessions = new Map()
    this.stopped = false
  }

  get url() {
    return `http://127.0.0.1:${this.port}/sse`
  }

  get mcpConfig() {
    return { mcpServers: { ide: { type: 'sse', url: this.url } } }
  }

  async start() {
    if (this.server || this.stopped) return this
    const server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch(error => {
        try {
          res.writeHead(500, { 'Content-Type': 'text/plain' })
          res.end(String(error && error.message ? error.message : error))
        } catch {
          // response already started
        }
      })
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    this.server = server
    this.port = server.address().port
    if (this.stopped) {
      await new Promise(resolve => server.close(() => resolve()))
      this.server = null
      return this
    }
    await this.writeLockfile()
    return this
  }

  async stop() {
    this.stopped = true
    for (const res of this.sessions.values()) {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
    this.sessions.clear()
    if (this.lockfile) {
      try {
        fs.rmSync(this.lockfile, { force: true })
      } catch {
        // ignore
      }
      this.lockfile = null
    }
    if (this.server) {
      await new Promise(resolve => this.server.close(() => resolve()))
      this.server = null
    }
  }

  async writeLockfile() {
    if (!this.configHome || this.stopped) return
    const dir = path.join(this.configHome, 'ide')
    await fs.promises.mkdir(dir, { recursive: true })
    this.lockfile = path.join(dir, `${this.port}.lock`)
    const payload = {
      pid: this.pid,
      workspaceFolders: this.workspaceFolders,
      ideName: this.ideName,
      transport: 'sse',
      runningInWindows: this.runningInWindows,
    }
    await fs.promises.writeFile(this.lockfile, JSON.stringify(payload), 'utf8')
  }

  async handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')

    if (req.method === 'OPTIONS') {
      res.writeHead(204, this.corsHeaders())
      res.end()
      return
    }

    if (req.method === 'GET' && url.pathname === '/sse') {
      const sessionId = randomUUID()
      res.writeHead(200, {
        ...this.corsHeaders(),
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      })
      res.write(`event: endpoint\ndata: /message?sessionId=${sessionId}\n\n`)
      this.sessions.set(sessionId, res)
      const keepAlive = setInterval(() => {
        try {
          res.write(': keep-alive\n\n')
        } catch {
          // ignore
        }
      }, 25000)
      req.on('close', () => {
        clearInterval(keepAlive)
        this.sessions.delete(sessionId)
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/message') {
      const sessionId = url.searchParams.get('sessionId')
      const session = sessionId ? this.sessions.get(sessionId) : undefined
      if (!sessionId || !session) {
        res.writeHead(404, this.corsHeaders())
        res.end('unknown session')
        return
      }
      const body = await readBody(req, 10 * 1024 * 1024)
      res.writeHead(202, { ...this.corsHeaders(), 'Content-Type': 'text/plain' })
      res.end('Accepted')
      let message
      try {
        message = JSON.parse(body)
      } catch {
        return
      }
      for (const item of Array.isArray(message) ? message : [message]) {
        await this.handleClientMessage(sessionId, item)
      }
      return
    }

    res.writeHead(404, this.corsHeaders())
    res.end('not found')
  }

  corsHeaders() {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    }
  }

  send(sessionId, message) {
    const res = this.sessions.get(sessionId)
    if (!res || res.writableEnded) return
    try {
      res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`)
    } catch {
      // ignore
    }
  }

  broadcast(method, params) {
    for (const sessionId of this.sessions.keys()) {
      this.send(sessionId, { jsonrpc: '2.0', method, params })
    }
  }

  notifySelection(data) {
    this.broadcast('selection_changed', data)
  }

  async handleClientMessage(sessionId, message) {
    if (!message || typeof message !== 'object') return
    const isNotification = message.id === undefined || message.id === null

    try {
      const result = await this.dispatch(message)
      if (!isNotification) {
        this.send(sessionId, {
          jsonrpc: '2.0',
          id: message.id,
          result: result === undefined ? {} : result,
        })
      }
    } catch (error) {
      if (!isNotification) {
        this.send(sessionId, {
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32603,
            message: error && error.message ? error.message : String(error),
          },
        })
      }
    }
  }

  async dispatch(message) {
    const method = message.method
    const params = message.params || {}
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        }
      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'notifications/roots/list_changed':
        return undefined
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: TOOLS }
      case 'tools/call': {
        const name = params.name
        const args = params.arguments || {}
        const content = await this.callTool(name, args)
        return { content }
      }
      case 'resources/list':
        return { resources: [] }
      case 'resources/templates/list':
        return { resourceTemplates: [] }
      case 'prompts/list':
        return { prompts: [] }
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), {
          code: -32601,
        })
    }
  }

  async callTool(name, args) {
    const host = this.host
    let result
    switch (name) {
      case 'getDiagnostics':
        result = await host.getDiagnostics(args)
        break
      case 'openFile':
        result = await host.openFile(args)
        break
      case 'openDiff':
        result = await host.openDiff(args)
        break
      case 'close_tab':
        result = await host.closeTab(args)
        break
      case 'closeAllDiffTabs':
        result = await host.closeAllDiffTabs(args)
        break
      case 'executeCode':
        result = await host.executeCode(args)
        break
      default:
        throw new Error(`Unknown tool: ${name}`)
    }
    if (Array.isArray(result)) return result
    if (typeof result === 'string') return [{ type: 'text', text: result }]
    return [{ type: 'text', text: JSON.stringify(result ?? null) }]
  }
}

module.exports = { IdeServer, TOOLS, PROTOCOL_VERSION }
