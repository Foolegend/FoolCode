'use strict'

/**
 * FoolCode phone client.
 *
 * Speaks the same stream-json dialect the CLI does, but through the bridge's
 * WebSocket. Outbound messages are the compact ones the bridge understands
 * ({type:'user'} / {type:'permission'} / {type:'interrupt'} ...); inbound
 * messages are the CLI's own SDK messages, rendered as they arrive.
 */

const state = {
  token: '',
  ws: null,
  reconnectDelay: 500,
  connecting: false,
  streaming: null,
  toolCards: new Map(),
  permission: null,
  model: '—',
  sessionId: '',
  cwd: '',
  permissionMode: 'default',
  nearBottom: true,
  busy: false,
}

const dom = {
  gate: document.getElementById('gate'),
  gateForm: document.getElementById('gate-form'),
  gateToken: document.getElementById('gate-token'),
  gateError: document.getElementById('gate-error'),
  dot: document.getElementById('dot'),
  modelChip: document.getElementById('model-chip'),
  stopBtn: document.getElementById('stop-btn'),
  menuBtn: document.getElementById('menu-btn'),
  menu: document.getElementById('menu'),
  menuMode: document.getElementById('menu-mode'),
  menuClear: document.getElementById('menu-clear'),
  menuDisconnect: document.getElementById('menu-disconnect'),
  menuInfo: document.getElementById('menu-info'),
  messages: document.getElementById('messages'),
  welcome: document.getElementById('welcome'),
  composer: document.getElementById('composer'),
  input: document.getElementById('input'),
  send: document.getElementById('send'),
  sheet: document.getElementById('permission-sheet'),
  permTool: document.getElementById('permission-tool'),
  permTitle: document.getElementById('permission-title'),
  permBody: document.getElementById('permission-body'),
  permAllow: document.getElementById('perm-allow'),
  permAlways: document.getElementById('perm-always'),
  permDeny: document.getElementById('perm-deny'),
}

// ---------------------------------------------------------------- markdown

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]
  })
}

function inlineMarkdown(text) {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
}

function renderMarkdown(source) {
  const codeBlocks = []
  let text = String(source == null ? '' : source).replace(/\r\n/g, '\n')
  text = text.replace(/```([^\n`]*)\n([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    const index = codeBlocks.length
    codeBlocks.push({ lang: String(lang || '').trim(), code })
    return `\u0000BLOCK${index}\u0000`
  })

  const lines = escapeHtml(text).split('\n')
  const out = []
  let paragraph = []
  let listType = null

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    out.push(`<p>${inlineMarkdown(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`)
    paragraph = []
  }
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }

  for (const line of lines) {
    const blockMatch = line.match(/^\u0000BLOCK(\d+)\u0000$/)
    if (blockMatch) {
      flushParagraph()
      closeList()
      const block = codeBlocks[Number(blockMatch[1])]
      out.push(
        `<pre class="code"><code>${escapeHtml(block.code)}</code></pre>`,
      )
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      closeList()
      continue
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/)
    if (heading) {
      flushParagraph()
      closeList()
      const level = heading[1].length
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`)
      continue
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/)
    if (bullet) {
      flushParagraph()
      if (listType !== 'ul') {
        closeList()
        out.push('<ul>')
        listType = 'ul'
      }
      out.push(`<li>${inlineMarkdown(bullet[1])}</li>`)
      continue
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/)
    if (numbered) {
      flushParagraph()
      if (listType !== 'ol') {
        closeList()
        out.push('<ol>')
        listType = 'ol'
      }
      out.push(`<li>${inlineMarkdown(numbered[1])}</li>`)
      continue
    }
    const quote = line.match(/^&gt;\s?(.*)$/)
    if (quote) {
      flushParagraph()
      closeList()
      out.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`)
      continue
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushParagraph()
      closeList()
      out.push('<hr>')
      continue
    }
    paragraph.push(line)
  }
  flushParagraph()
  closeList()
  return out.join('\n')
}

// ---------------------------------------------------------------- DOM helpers

function scrollToBottom(force) {
  if (!force && !state.nearBottom) return
  dom.messages.scrollTop = dom.messages.scrollHeight
}

function isNearBottom() {
  const el = dom.messages
  return el.scrollHeight - el.scrollTop - el.clientHeight < 120
}

function hideWelcome() {
  if (dom.welcome && dom.welcome.parentNode) dom.welcome.remove()
}

function addUserBubble(text) {
  hideWelcome()
  const el = document.createElement('div')
  el.className = 'msg msg-user'
  el.textContent = text
  dom.messages.appendChild(el)
  scrollToBottom(true)
}

function addNote(text, className) {
  hideWelcome()
  const el = document.createElement('div')
  el.className = className || 'msg msg-note'
  el.textContent = text
  dom.messages.appendChild(el)
  scrollToBottom(true)
  return el
}

function addError(text) {
  return addNote(text, 'msg msg-error')
}

function createAssistantBubble() {
  hideWelcome()
  const bubble = document.createElement('div')
  bubble.className = 'msg msg-assistant'
  const blocks = document.createElement('div')
  bubble.appendChild(blocks)
  dom.messages.appendChild(bubble)
  scrollToBottom()
  return { root: bubble, blocks }
}

function summarizeToolInput(input) {
  if (!input || typeof input !== 'object') return ''
  if (typeof input.command === 'string') return input.command
  if (typeof input.file_path === 'string') return input.file_path
  if (typeof input.pattern === 'string') return input.pattern
  if (typeof input.description === 'string') return input.description
  return ''
}

function createToolCard(id, name, input) {
  hideWelcome()
  const root = document.createElement('div')
  root.className = 'tool'

  const head = document.createElement('div')
  head.className = 'tool-head'
  const nameEl = document.createElement('span')
  nameEl.className = 'tool-name'
  nameEl.textContent = name
  const status = document.createElement('span')
  status.className = 'tool-status running'
  status.textContent = '运行中'
  head.appendChild(nameEl)
  head.appendChild(status)

  const summary = document.createElement('div')
  summary.className = 'tool-summary'
  const summaryText = summarizeToolInput(input)
  if (summaryText) summary.textContent = summaryText

  const body = document.createElement('div')
  body.className = 'tool-body'
  body.hidden = true
  const pre = document.createElement('pre')
  pre.textContent = JSON.stringify(input, null, 2)
  body.appendChild(pre)

  head.addEventListener('click', () => {
    body.hidden = !body.hidden
  })

  root.appendChild(head)
  if (summaryText) root.appendChild(summary)
  root.appendChild(body)
  dom.messages.appendChild(root)

  const card = { root, status, pre }
  if (id) state.toolCards.set(id, card)
  scrollToBottom()
  return card
}

function setToolResult(id, text, isError) {
  const card = state.toolCards.get(id)
  if (!card) return
  card.status.className = `tool-status ${isError ? 'error' : 'done'}`
  card.status.textContent = isError ? '失败' : '完成'
  card.pre.textContent = String(text || '(无输出)').slice(0, 4000)
  card.root.querySelector('.tool-body').hidden = false
}

function contentToText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(block => {
      if (!block) return ''
      if (block.type === 'text') return block.text || ''
      if (typeof block.content === 'string') return block.content
      if (Array.isArray(block.content)) return contentToText(block.content)
      return ''
    })
    .join('\n')
}

// ---------------------------------------------------------------- rendering

function renderAssistantContent(blocksEl, content) {
  const blocks = Array.isArray(content) ? content : []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') {
      if (!block.text) continue
      const el = document.createElement('div')
      el.className = 'md'
      el.innerHTML = renderMarkdown(block.text)
      blocksEl.appendChild(el)
    } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      const details = document.createElement('details')
      details.className = 'thinking'
      const summary = document.createElement('summary')
      summary.textContent =
        block.type === 'redacted_thinking' ? '思考（已隐藏）' : '思考过程'
      details.appendChild(summary)
      if (block.thinking) {
        const el = document.createElement('div')
        el.className = 'md'
        el.innerHTML = renderMarkdown(block.thinking)
        details.appendChild(el)
      }
      blocksEl.appendChild(details)
    } else if (block.type === 'tool_use') {
      createToolCard(block.id, block.name, block.input)
    }
  }
}

function handleStreamEvent(ev) {
  const event = ev.event
  if (!event || typeof event !== 'object') return

  if (event.type === 'message_start') {
    state.streaming = createAssistantBubble()
    state.streaming.index = new Map()
    return
  }
  const stream = state.streaming
  if (!stream) return

  if (event.type === 'content_block_start') {
    const block = event.content_block || {}
    if (block.type === 'text') {
      const el = document.createElement('div')
      el.className = 'md'
      el.innerHTML = renderMarkdown(block.text || '')
      stream.blocks.appendChild(el)
      stream.index.set(event.index, { kind: 'text', el, text: block.text || '' })
    }
    return
  }

  const entry = stream.index.get(event.index)
  if (!entry) return
  if (event.type === 'content_block_delta') {
    const delta = event.delta || {}
    if (delta.type === 'text_delta' && entry.kind === 'text') {
      entry.text += delta.text || ''
      entry.el.innerHTML = renderMarkdown(entry.text)
      scrollToBottom()
    }
  }
}

function handleAssistant(ev) {
  const stream = state.streaming
  state.streaming = null
  let bubble
  if (stream) {
    bubble = stream
    bubble.blocks.innerHTML = ''
  } else {
    bubble = createAssistantBubble()
  }
  const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : []
  renderAssistantContent(bubble.blocks, content)
  if (ev.error) {
    const errorEl = document.createElement('div')
    errorEl.className = 'msg msg-error'
    errorEl.textContent = `助手错误：${ev.error}`
    bubble.blocks.appendChild(errorEl)
  }
  scrollToBottom()
}

function handleUserEvent(ev) {
  const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : []
  for (const block of content) {
    if (!block || block.type !== 'tool_result') continue
    setToolResult(block.tool_use_id, contentToText(block.content), Boolean(block.is_error))
  }
  scrollToBottom()
}

function handleResult(ev) {
  state.busy = false
  updateStopButton()
  if (ev.subtype === 'success') {
    const parts = ['完成']
    if (Number.isFinite(ev.num_turns)) parts.push(`${ev.num_turns} 轮`)
    if (Number.isFinite(ev.duration_ms)) parts.push(`${(ev.duration_ms / 1000).toFixed(1)}s`)
    if (Number.isFinite(ev.total_cost_usd)) parts.push(`$${ev.total_cost_usd.toFixed(4)}`)
    addNote(parts.join(' · '))
  } else if (ev.subtype === 'error_during_execution') {
    addNote('已中断')
  } else {
    const message =
      ev.result ||
      (Array.isArray(ev.errors) && ev.errors.length ? ev.errors.join('\n') : `回合以 ${ev.subtype} 结束`)
    addError(message)
  }
  for (const card of state.toolCards.values()) {
    if (card.status.classList.contains('running')) {
      card.status.className = 'tool-status done'
      card.status.textContent = '完成'
    }
  }
  scrollToBottom(true)
}

function handleEvent(ev) {
  if (!ev || typeof ev !== 'object') return
  switch (ev.type) {
    case 'assistant':
      handleAssistant(ev)
      break
    case 'stream_event':
      handleStreamEvent(ev)
      break
    case 'user':
      handleUserEvent(ev)
      break
    case 'result':
      handleResult(ev)
      break
    case 'system':
      if (ev.subtype === 'init') {
        state.model = ev.model || state.model
        state.sessionId = ev.session_id || ''
        state.cwd = ev.cwd || ''
        state.permissionMode = ev.permissionMode || state.permissionMode
        dom.modelChip.textContent = state.model
        updateMenu()
      } else if (ev.subtype === 'compact_boundary') {
        addNote('上下文已压缩')
      }
      break
    case 'control_request':
      if (ev.request && ev.request.subtype === 'can_use_tool') {
        showPermission(ev.request_id, ev.request)
      }
      break
    case 'control_cancel_request':
      closePermission()
      break
    case 'rate_limit_event':
      if (ev.rate_limit_info && ev.rate_limit_info.status !== 'allowed') {
        addNote(`限流：${ev.rate_limit_info.status}`)
      }
      break
    case 'bridge:ready':
      state.cwd = ev.cwd || state.cwd
      updateMenu()
      break
    case 'bridge:initialized':
      if (ev.model) {
        state.model = ev.model
        dom.modelChip.textContent = ev.model
      }
      updateMenu()
      break
    case 'bridge:stderr':
      console.warn('[cli]', ev.text)
      break
    case 'bridge:exit':
      addNote(`CLI 已退出（code=${ev.code}）`)
      break
    case 'bridge:error':
      addError(ev.message || '桥接启动失败')
      break
    default:
      break
  }
}

// ---------------------------------------------------------------- permissions

function showPermission(requestId, request) {
  state.permission = requestId
  dom.permTool.textContent = request.tool_name || '工具'
  dom.permTitle.textContent =
    request.display_name || request.title || request.description || '需要授权'
  dom.permBody.textContent = JSON.stringify(request.input || {}, null, 2)
  dom.sheet.hidden = false
}

function closePermission() {
  state.permission = null
  dom.sheet.hidden = true
}

function answerPermission(decision) {
  const requestId = state.permission
  if (!requestId) return
  send({ type: 'permission', request_id: requestId, decision })
  closePermission()
}

// ---------------------------------------------------------------- transport

function setStatus(kind) {
  dom.dot.dataset.state = kind
}

function send(payload) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false
  state.ws.send(JSON.stringify(payload))
  return true
}

function updateStopButton() {
  dom.stopBtn.disabled = !state.busy
}

function connect() {
  if (!state.token) {
    showGate()
    return
  }
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
    return
  }
  setStatus('connecting')
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(`${protocol}://${location.host}/ws?token=${encodeURIComponent(state.token)}`)
  state.ws = ws

  ws.addEventListener('open', () => {
    state.reconnectDelay = 500
    setStatus('open')
    hideGate()
  })

  ws.addEventListener('message', event => {
    let payload
    try {
      payload = JSON.parse(event.data)
    } catch {
      return
    }
    if (payload.type === 'control_request' && payload.request) {
      if (payload.request.subtype === 'can_use_tool') {
        showPermission(payload.request_id, payload.request)
      }
      return
    }
    if (payload.type === 'control_response' && payload.response) {
      if (payload.response.subtype === 'success' && payload.response.response) {
        const applied = payload.response.response.applied
        if (applied && applied.mode) {
          state.permissionMode = applied.mode
          updateMenu()
        }
      }
      return
    }
    handleEvent(payload)
  })

  ws.addEventListener('close', () => {
    state.ws = null
    setStatus('closed')
    state.busy = false
    updateStopButton()
    if (!state.token) return
    setTimeout(connect, state.reconnectDelay)
    state.reconnectDelay = Math.min(state.reconnectDelay * 2, 15000)
  })

  ws.addEventListener('error', () => {
    setStatus('closed')
  })
}

// ---------------------------------------------------------------- gate

function showGate(message) {
  dom.gate.hidden = false
  dom.gateError.hidden = !message
  dom.gateError.textContent = message || ''
}

function hideGate() {
  dom.gate.hidden = true
}

// ---------------------------------------------------------------- menu

const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions']

function updateMenu() {
  dom.menuMode.textContent = `权限模式：${state.permissionMode}`
  dom.menuInfo.textContent = [
    state.cwd ? `目录 ${state.cwd}` : '',
    state.sessionId ? `会话 ${state.sessionId}` : '',
    state.model ? `模型 ${state.model}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// ---------------------------------------------------------------- wiring

dom.composer.addEventListener('submit', event => {
  event.preventDefault()
  const text = dom.input.value.trim()
  if (!text) return
  if (!send({ type: 'user', text })) {
    addError('尚未连接到电脑上的 FoolCode')
    return
  }
  addUserBubble(text)
  dom.input.value = ''
  dom.input.style.height = 'auto'
  state.busy = true
  updateStopButton()
  scrollToBottom(true)
})

dom.input.addEventListener('input', () => {
  dom.input.style.height = 'auto'
  dom.input.style.height = `${Math.min(dom.input.scrollHeight, 140)}px`
  dom.send.disabled = !dom.input.value.trim()
})

dom.input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    dom.composer.requestSubmit()
  }
})

dom.stopBtn.addEventListener('click', () => {
  send({ type: 'interrupt' })
})

dom.menuBtn.addEventListener('click', () => {
  dom.menu.hidden = !dom.menu.hidden
  updateMenu()
})

dom.menuMode.addEventListener('click', () => {
  const index = MODES.indexOf(state.permissionMode)
  const next = MODES[(index + 1) % MODES.length]
  send({ type: 'set_permission_mode', mode: next })
  state.permissionMode = next
  updateMenu()
})

dom.menuClear.addEventListener('click', () => {
  dom.messages.innerHTML = ''
  state.toolCards.clear()
  dom.menu.hidden = true
})

dom.menuDisconnect.addEventListener('click', () => {
  if (state.ws) state.ws.close()
  state.token = ''
  localStorage.removeItem('foolcode-token')
  dom.menu.hidden = true
  showGate()
})

dom.permAllow.addEventListener('click', () => answerPermission('allow'))
dom.permAlways.addEventListener('click', () => answerPermission('always'))
dom.permDeny.addEventListener('click', () => answerPermission('deny'))

dom.gateForm.addEventListener('submit', event => {
  event.preventDefault()
  const value = dom.gateToken.value.trim()
  if (!value) return
  state.token = value
  localStorage.setItem('foolcode-token', value)
  dom.gateError.hidden = true
  connect()
})

dom.messages.addEventListener('scroll', () => {
  state.nearBottom = isNearBottom()
})

// ---------------------------------------------------------------- bootstrap

const urlToken = new URLSearchParams(location.search).get('token')
if (urlToken) {
  state.token = urlToken
  localStorage.setItem('foolcode-token', urlToken)
  history.replaceState(null, '', location.pathname)
} else {
  state.token = localStorage.getItem('foolcode-token') || ''
}

updateMenu()
updateStopButton()

if (state.token) {
  connect()
} else {
  showGate()
}
