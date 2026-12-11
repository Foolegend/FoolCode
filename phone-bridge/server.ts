/**
 * FoolCode phone bridge.
 *
 * Serves a small mobile web app and bridges it to a FoolCode CLI session
 * running on this machine. The phone talks WebSocket; the bridge talks the
 * CLI's stream-json SDK protocol over stdio, exactly like the VS Code
 * extension does.
 *
 *   bun run phone-bridge/server.ts
 *
 * The bridge binds to 127.0.0.1 by default. Reach it from a phone over a
 * tunnel (Tailscale, cloudflared, SSH) — see phone-bridge/README.md.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CliSession, type PermissionDecision } from './cli-session.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..')
const PUBLIC_DIR = path.join(HERE, 'public')

function env(name: string, fallback = ''): string {
  const value = process.env[name]
  return value === undefined ? value : value
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase())
}

// ---------------------------------------------------------------- config

const host = process.env.FOOL_PHONE_HOST || '127.0.0.1'
const port = Number(process.env.FOOL_PHONE_PORT || 8787)
const cwd = process.env.FOOL_PHONE_CWD || REPO_ROOT
const bunPath = process.env.FOOL_PHONE_BUN || 'bun'
const permissionMode = process.env.FOOL_PHONE_PERMISSION_MODE || 'default'
const model = process.env.FOOL_PHONE_MODEL || ''
const resume = process.env.FOOL_PHONE_RESUME || ''
const pushUrl = process.env.FOOL_PHONE_PUSH_URL || ''
const envFile =
  process.env.FOOL_PHONE_ENV_FILE ||
  (fs.existsSync(path.join(cwd, '.env'))
    ? path.join(cwd, '.env')
    : path.join(os.homedir(), '.fool', '.env'))
const maxClients = Number(process.env.FOOL_PHONE_MAX_CLIENTS || 3)
const bundlePath =
  process.env.FOOL_PHONE_CLI ||
  path.join(REPO_ROOT, 'vscode-extension', 'bundled', 'foolcode.js')
const sourceEntry =
  process.env.FOOL_PHONE_SOURCE_ENTRY ||
  path.join(REPO_ROOT, 'src', 'entrypoints', 'cli.tsx')
const preloadPath =
  process.env.FOOL_PHONE_PRELOAD || path.join(REPO_ROOT, 'compat', 'preload.ts')

const tokenFile = path.join(os.homedir(), '.fool', 'phone-token')

function loadOrCreateToken(): { token: string; generated: boolean } {
  const fromEnv = process.env.FOOL_PHONE_TOKEN
  if (fromEnv && fromEnv.trim()) return { token: fromEnv.trim(), generated: false }

  try {
    const existing = fs.readFileSync(tokenFile, 'utf8').trim()
    if (existing) return { token: existing, generated: false }
  } catch {
    // fall through and create one
  }

  const token = randomBytes(24).toString('base64url')
  try {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true })
    fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 })
  } catch {
    // A read-only home directory is fine — the token is printed below.
  }
  return { token, generated: true }
}

const { token, generated } = loadOrCreateToken()

function tokenMatches(candidate: string | null | undefined): boolean {
  if (!candidate) return false
  const a = createHash('sha256').update(candidate).digest()
  const b = createHash('sha256').update(token).digest()
  return timingSafeEqual(a, b)
}

// ---------------------------------------------------------------- push

async function push(title: string, body: string): Promise<void> {
  if (!pushUrl) return
  try {
    const headers: Record<string, string> = { 'content-type': 'text/plain' }
    let payload = `${title}\n${body}`
    if (!/ntfy\.sh/i.test(pushUrl)) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify({ title, body })
    }
    await fetch(pushUrl, { method: 'POST', headers, body: payload })
  } catch (error) {
    console.error('[push] failed:', (error as Error).message)
  }
}

// ---------------------------------------------------------------- static

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}

function serveStatic(pathname: string): Response | null {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const target = path.resolve(PUBLIC_DIR, relative)
  // Never serve anything outside public/.
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    return null
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null
  const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream'
  const headers = new Headers(SECURITY_HEADERS)
  headers.set('content-type', type)
  headers.set(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'",
  )
  headers.set('cache-control', 'no-store')
  return new Response(Bun.file(target), { headers })
}

// ---------------------------------------------------------------- server

type ClientData = { id: string; session: CliSession | null }

const clients = new Set<ClientData>()
const sockets = new Map<string, any>()

// Keep idle phones connected: Bun caps idleTimeout at 255s, so ping the
// sockets instead of letting them fall out of the connection pool.
setInterval(() => {
  for (const [id, socket] of sockets) {
    try {
      socket.ping()
    } catch {
      // ignore
    }
  }
}, 30000).unref?.()

const server = Bun.serve<ClientData>({
  hostname: host,
  port,
  // Bun's default 10s idle timeout would drop a phone that just sits on the
  // chat screen. 255s is the maximum Bun accepts; the client reconnects and
  // the keepalive ping below keeps the socket warm in the meantime.
  idleTimeout: 255,

  fetch(request, srv) {
    const url = new URL(request.url)

    if (url.pathname === '/ws') {
      const header = request.headers.get('authorization') || ''
      const bearer = header.toLowerCase().startsWith('bearer ')
        ? header.slice(7).trim()
        : ''
      const candidate = url.searchParams.get('token') || bearer
      if (!tokenMatches(candidate)) {
        return new Response('Unauthorized', { status: 401 })
      }
      if (clients.size >= maxClients) {
        return new Response('Too many clients', { status: 503 })
      }
      const id = randomBytes(8).toString('hex')
      if (srv.upgrade(request, { data: { id, session: null } })) return
      return new Response('Upgrade failed', { status: 500 })
    }

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        clients: clients.size,
        cwd,
        bundle: fs.existsSync(bundlePath) ? bundlePath : null,
        source: fs.existsSync(sourceEntry) ? sourceEntry : null,
      })
    }

    const file = serveStatic(url.pathname)
    if (file) return file
    return new Response('Not found', { status: 404 })
  },

  websocket: {
    open(ws) {
      const data = ws.data
      clients.add(data)
      sockets.set(data.id, ws)
      console.log(`[client ${data.id}] connected (${clients.size} active)`)

      const session = new CliSession({
        cwd,
        bundlePath,
        sourceEntry,
        preloadPath,
        bunPath,
        permissionMode,
        model: model || undefined,
        resume: resume || undefined,
        envFile: fs.existsSync(envFile) ? envFile : undefined,
      })
      data.session = session
      let initializeRequestId: string | null = null

      session.on('message', (message: any) => {
        ws.send(JSON.stringify(message))
        if (message?.type === 'control_response' && message.response) {
          // The CLI answers our initialize request once it is up; use it as
          // the "session is live" signal (the CLI stays silent until the
          // first user turn otherwise).
          if (message.response.request_id === initializeRequestId) {
            const payload = message.response.response || {}
            ws.send(
              JSON.stringify({
                type: 'bridge:initialized',
                model: payload.model || null,
                commands: (payload.commands || []).map((c: any) => c.name),
                agents: (payload.agents || []).map((a: any) => a.name || a.type),
              }),
            )
          }
        }
        if (message?.type === 'result') {
          const summary =
            message.subtype === 'success'
              ? `Done · ${message.num_turns ?? '?'} turns · $${Number(message.total_cost_usd || 0).toFixed(4)}`
              : `Turn failed: ${message.subtype}`
          void push('FoolCode', summary)
        }
      })
      session.on('stderr', (text: string) => {
        ws.send(JSON.stringify({ type: 'bridge:stderr', text }))
      })
      session.on('exit', (info: any) => {
        ws.send(
          JSON.stringify({
            type: 'bridge:exit',
            code: info.code,
            signal: info.signal,
          }),
        )
      })

      try {
        session.start()
        ws.send(JSON.stringify({ type: 'bridge:ready', cwd }))
        // Same handshake the VS Code extension uses to learn the CLI is up
        // and to fetch its slash commands.
        initializeRequestId = randomBytes(8).toString('hex')
        session.write({
          type: 'control_request',
          request_id: initializeRequestId,
          request: { subtype: 'initialize' },
        })
      } catch (error) {
        ws.send(
          JSON.stringify({
            type: 'bridge:error',
            message: (error as Error).message,
          }),
        )
      }
    },

    message(ws, raw) {
      const session = ws.data.session
      let payload: any
      try {
        payload = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
      } catch {
        return
      }
      if (!session) return

      switch (payload?.type) {
        case 'user': {
          const text = String(payload.text ?? '')
          if (text.trim()) session.sendUserText(text)
          break
        }
        case 'permission': {
          const decision = payload.decision as PermissionDecision
          const requestId = String(payload.request_id ?? '')
          if (!requestId) break
          session.respondPermission(
            requestId,
            decision === 'always' ? 'always' : decision === 'allow' ? 'allow' : 'deny',
            payload.message ? String(payload.message) : undefined,
          )
          break
        }
        case 'interrupt':
          session.interrupt()
          break
        case 'set_permission_mode':
          session.setPermissionMode(String(payload.mode ?? 'default'))
          break
        case 'set_model':
          session.setModel(String(payload.model ?? ''))
          break
        case 'raw':
          // Escape hatch: forward an arbitrary SDK message to the CLI.
          if (payload.message && typeof payload.message === 'object') {
            session.write(payload.message)
          }
          break
        default:
          break
      }
    },

    close(ws) {
      const data = ws.data
      clients.delete(data)
      sockets.delete(data.id)
      console.log(`[client ${data.id}] disconnected (${clients.size} active)`)
      const session = data.session
      if (session) void session.close()
    },
  },
})

console.log('')
console.log('  FoolCode phone bridge')
console.log('  ─────────────────────')
console.log(`  listening   http://${host}:${server.port}`)
console.log(`  token       ${generated ? 'generated' : 'from config'} → ${tokenFile}`)
console.log(`  cwd         ${cwd}`)
console.log(
  `  cli         ${
    fs.existsSync(bundlePath) ? bundlePath : `${sourceEntry} (source mode)`
  }`,
)
if (pushUrl) console.log(`  push        ${pushUrl}`)
console.log('')
console.log(`  phone URL   http://<这台电脑的地址>:${server.port}/?token=${token}`)
console.log('')
