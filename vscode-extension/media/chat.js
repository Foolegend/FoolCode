/* FoolCode chat webview. Vanilla JS, no external dependencies. */
;(function () {
  'use strict'

  const vscode = acquireVsCodeApi()

  const MAX_IMAGES = 5
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024
  const MAX_FILES = 10
  const MAX_DROP_FILE_BYTES = 5 * 1024 * 1024
  const IMAGE_MEDIA_TYPES = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
  }
  const CUSTOM_MODEL = '__custom__'
  const ALLOWED_IMAGE_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
  ])

  const dom = {
    header: document.getElementById('header'),
    messages: document.getElementById('messages'),
    welcome: document.getElementById('welcome'),
    permissions: document.getElementById('permissions'),
    input: document.getElementById('input'),
    send: document.getElementById('send'),
    attach: document.getElementById('attach'),
    slashMenu: document.getElementById('slash-menu'),
    changes: document.getElementById('changes'),
    changesToggle: document.getElementById('changes-toggle'),
    changesCaret: document.getElementById('changes-caret'),
    changesSummary: document.getElementById('changes-summary'),
    changesList: document.getElementById('changes-list'),
    changesAcceptAll: document.getElementById('changes-accept-all'),
    changesRejectAll: document.getElementById('changes-reject-all'),
    queue: document.getElementById('queue'),
    attachments: document.getElementById('attachments'),
    composer: document.getElementById('composer'),
    dropOverlay: document.getElementById('drop-overlay'),
    hint: document.getElementById('composer-hint'),
    statusDot: document.getElementById('status-dot'),
    statusText: document.getElementById('status-text'),
    modelSelect: document.getElementById('model-select'),
    sessionBadge: document.getElementById('session-badge'),
    cwdBadge: document.getElementById('cwd-badge'),
    permissionMode: document.getElementById('permission-mode'),
    openTab: document.getElementById('open-tab'),
    newSession: document.getElementById('new-session'),
    history: document.getElementById('history'),
    deleteSession: document.getElementById('delete-session'),
    banner: document.getElementById('banner'),
    bannerText: document.getElementById('banner-text'),
    bannerSettings: document.getElementById('banner-settings'),
    bannerGuide: document.getElementById('banner-guide'),
  }

  const state = {
    config: {},
    info: {},
    models: { groups: [], active: { providerId: '', modelId: '' }, current: '' },
    status: 'idle',
    heartbeatSummary: '',
    stream: null,
    toolCards: new Map(),
    permissions: new Map(),
    nearBottom: true,
    messageCount: 0,
    stopping: false,
    voice: 'idle',
    voiceDetail: '',
    lastStats: '',
    changesOpen: true,
    images: [],
    files: [],
    queue: [],
    controlCommands: [],
    initCommands: [],
    skillNames: new Set(),
    slashItems: [],
    loadingCommands: false,
    slash: {
      open: false,
      items: [],
      active: 0,
      start: 0,
      end: 0,
      query: '',
      loading: false,
    },
  }

  // ---------------------------------------------------------------- utilities

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function escapeAttr(value) {
    return escapeHtml(value)
  }

  function post(message) {
    vscode.postMessage(message)
  }

  function truncate(text, max) {
    const value = String(text == null ? '' : text)
    if (value.length <= max) return value
    return value.slice(0, max) + `\n… (${value.length - max} more characters)`
  }

  function contentToText(content) {
    if (content == null) return ''
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .map(part => {
          if (part == null) return ''
          if (typeof part === 'string') return part
          if (part.type === 'text') return part.text || ''
          if (part.type === 'image') return '[image]'
          return JSON.stringify(part, null, 2)
        })
        .join('\n')
    }
    if (typeof content === 'object') {
      if (typeof content.text === 'string') return content.text
      return JSON.stringify(content, null, 2)
    }
    return String(content)
  }

  // ----------------------------------------------------------- markdown render

  // Parse a markdown link target that points at a local file. Supports
  // relative/absolute paths, file:// URIs and #L12 / :12 line suffixes.
  function parseFileLink(raw) {
    let value = String(raw || '').trim()
    if (!value || value.startsWith('#')) return null
    if (/^(?:javascript|vbscript|data):/i.test(value)) return null

    let line
    const hashMatch = value.match(/#(?:L)?(\d+)(?:-L?\d+)?$/)
    if (hashMatch) {
      line = Number(hashMatch[1])
      value = value.slice(0, hashMatch.index)
    }

    if (/^file:/i.test(value)) {
      try {
        const url = new URL(value)
        value = decodeURIComponent(url.pathname)
        if (url.hostname && url.hostname !== 'localhost') {
          value = `//${url.hostname}${value}`
        }
        if (/^\/[A-Za-z]:[\\/]/.test(value)) value = value.slice(1)
      } catch {
        value = value.replace(/^file:\/\//i, '')
      }
    } else if (
      /^[a-z][a-z0-9+.-]*:/i.test(value) &&
      !/^[A-Za-z]:[\\/]/.test(value)
    ) {
      // Other schemes (http, https, mailto, command, ...) are not files.
      return null
    } else {
      try {
        value = decodeURIComponent(value)
      } catch {
        // keep the raw value
      }
    }

    if (line == null) {
      const colonMatch = value.match(/^(.*?):(\d+)$/)
      if (colonMatch && !/^[A-Za-z]:[\\/]?$/.test(colonMatch[1])) {
        value = colonMatch[1]
        line = Number(colonMatch[2])
      }
    }

    value = value.trim()
    if (!value) return null
    return { path: value, line }
  }

  function inlineMarkdown(text) {
    return text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        '<a href="#" data-href="$2">$1</a>',
      )
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  }

  function renderCodeBlock(block) {
    const lang = block.lang ? ` class="language-${escapeAttr(block.lang)}"` : ''
    return `<pre class="code"><code${lang}>${escapeHtml(block.code)}</code></pre>`
  }

  function sanitizeRenderedHtml(html) {
    const template = document.createElement('template')
    template.innerHTML = html
    const blocked = new Set([
      'SCRIPT',
      'IFRAME',
      'OBJECT',
      'EMBED',
      'STYLE',
      'LINK',
      'META',
      'BASE',
      'FORM',
      'TEXTAREA',
      'SELECT',
      'BUTTON',
    ])
    for (const element of Array.from(template.content.querySelectorAll('*'))) {
      if (element.tagName === 'INPUT') {
        const type = (element.getAttribute('type') || '').toLowerCase()
        if (type === 'checkbox') {
          element.setAttribute('disabled', '')
          continue
        }
        element.remove()
        continue
      }
      if (blocked.has(element.tagName)) {
        element.remove()
        continue
      }
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase()
        if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
          element.removeAttribute(attribute.name)
          continue
        }
        if (name === 'href' || name === 'src' || name === 'xlink:href') {
          const value = attribute.value.trim()
          if (/^(javascript|vbscript):/i.test(value)) {
            element.removeAttribute(attribute.name)
          } else if (
            name !== 'src' &&
            /^data:/i.test(value)
          ) {
            element.removeAttribute(attribute.name)
          } else if (
            name === 'src' &&
            /^data:/i.test(value) &&
            !/^data:image\//i.test(value)
          ) {
            element.removeAttribute(attribute.name)
          }
        }
      }
    }
    return template.innerHTML
  }

  // ------------------------------------------------------- math (KaTeX)

  let mathQueue = []
  let mathSeq = 0

  // Math is emitted as a placeholder during parsing, then expanded after the
  // HTML is sanitized. This keeps KaTeX's inline styles (the sanitizer strips
  // them) while still treating user-authored markup as untrusted.
  function registerMathExtensions() {
    if (
      !window.marked ||
      typeof window.marked.use !== 'function' ||
      typeof window.marked.parse !== 'function'
    ) {
      return
    }
    window.marked.use({
      extensions: [
        {
          name: 'mathBlock',
          level: 'block',
          start(src) {
            return src.indexOf('$$')
          },
          tokenizer(src) {
            const match = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src)
            if (!match) return
            const index = mathSeq++
            mathQueue[index] = { tex: match[1].trim(), display: true }
            return { type: 'mathBlock', raw: match[0], mathIndex: index }
          },
          renderer(token) {
            return `<div data-fool-math="${token.mathIndex}"></div>`
          },
        },
        {
          name: 'mathInline',
          level: 'inline',
          start(src) {
            const dollars = src.indexOf('$')
            const escaped = src.indexOf('\\(')
            if (dollars < 0) return escaped
            if (escaped < 0) return dollars
            return Math.min(dollars, escaped)
          },
          tokenizer(src) {
            let match = /^\\\(([\s\S]+?)\\\)/.exec(src)
            let display = false
            if (!match) {
              // Mid-line $$...$$ (block tokens only match at line starts).
              const block = /^\$\$([\s\S]+?)\$\$/.exec(src)
              if (block) {
                match = block
                display = true
              }
            }
            if (!match) {
              match = /^\$(?!\s)((?:\\.|[^$\\])+?)(?<!\s)\$(?!\d)/.exec(src)
            }
            if (!match) return
            const index = mathSeq++
            mathQueue[index] = { tex: match[1].trim(), display }
            return { type: 'mathInline', raw: match[0], mathIndex: index }
          },
          renderer(token) {
            return `<span data-fool-math="${token.mathIndex}"></span>`
          },
        },
      ],
    })
  }

  registerMathExtensions()

  function expandMath(html) {
    if (typeof html !== 'string' || html.indexOf('data-fool-math=') < 0) {
      return html
    }
    return html.replace(
      /<(span|div) data-fool-math="(\d+)"><\/\1>/g,
      (_, _tag, index) => {
        const item = mathQueue[Number(index)]
        if (!item) return ''
        const raw = `<code>${escapeHtml(item.tex)}</code>`
        if (!window.katex || typeof window.katex.renderToString !== 'function') {
          return raw
        }
        try {
          return window.katex.renderToString(item.tex, {
            displayMode: item.display,
            throwOnError: false,
            output: 'htmlAndMathml',
          })
        } catch {
          return raw
        }
      },
    )
  }

  function renderMarkdown(source) {
    const text = String(source == null ? '' : source)
    if (window.marked && typeof window.marked.parse === 'function') {
      try {
        mathQueue = []
        mathSeq = 0
        const html = sanitizeRenderedHtml(
          window.marked.parse(text, { gfm: true, breaks: true }),
        )
        return expandMath(html)
      } catch {
        // Fall back to the small renderer below.
      }
    }
    return renderMarkdownFallback(text)
  }

  function renderMarkdownFallback(source) {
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
      out.push(
        `<p>${inlineMarkdown(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`,
      )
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
        out.push(renderCodeBlock(codeBlocks[Number(blockMatch[1])]))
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

  // ------------------------------------------------------------- DOM helpers

  function isNearBottom() {
    const el = dom.messages
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120
  }

  function scrollToBottom(force) {
    if (!force && !state.nearBottom) return
    dom.messages.scrollTop = dom.messages.scrollHeight
  }

  function hideWelcome() {
    if (dom.welcome && dom.welcome.parentNode) {
      dom.welcome.remove()
    }
  }

  function appendMessage(role, className) {
    hideWelcome()
    const wrap = document.createElement('div')
    wrap.className = `msg ${className || role}`
    const roleEl = document.createElement('div')
    roleEl.className = 'msg-role'
    roleEl.textContent = role === 'user' ? 'You' : role === 'system' ? 'System' : 'FoolCode'
    const bubble = document.createElement('div')
    bubble.className = 'bubble'
    const blocks = document.createElement('div')
    blocks.className = 'blocks'
    bubble.appendChild(blocks)
    wrap.appendChild(roleEl)
    wrap.appendChild(bubble)
    dom.messages.appendChild(wrap)
    state.messageCount += 1
    scrollToBottom()
    return { wrap, bubble, blocks }
  }

  function normalizeImages(images) {
    const list = Array.isArray(images) ? images : []
    const out = []
    for (const image of list) {
      if (!image || typeof image.data !== 'string' || !image.data) continue
      out.push({
        mediaType: image.mediaType || image.media_type || 'image/png',
        data: image.data,
        name: image.name || 'pasted-image',
      })
    }
    return out
  }

  function normalizeFiles(files) {
    const list = Array.isArray(files) ? files : []
    const out = []
    const seen = new Set()
    for (const file of list) {
      if (out.length >= MAX_FILES) break
      if (!file || typeof file !== 'object') continue
      const filePath = typeof file.path === 'string' ? file.path.trim() : ''
      if (!filePath || seen.has(filePath)) continue
      seen.add(filePath)
      out.push({
        path: filePath,
        name:
          typeof file.name === 'string' && file.name
            ? file.name
            : filePath.split(/[\\/]/).pop() || filePath,
      })
    }
    return out
  }

  function fileBadge(name) {
    const value = String(name || '')
    const dot = value.lastIndexOf('.')
    if (dot <= 0 || dot === value.length - 1) return 'FILE'
    return value.slice(dot + 1).slice(0, 4).toUpperCase()
  }

  function addUserMessage(text, images, files) {
    const message = appendMessage('user')
    const list = normalizeImages(images)
    const fileList = normalizeFiles(files)
    if (list.length > 0) {
      const wrap = document.createElement('div')
      wrap.className = 'user-images'
      for (const image of list) {
        const element = document.createElement('img')
        element.className = 'user-image'
        element.alt = image.name || 'Pasted image'
        element.title = '点击查看大图'
        element.src = `data:${image.mediaType};base64,${image.data}`
        element.addEventListener('click', event => {
          event.stopPropagation()
          openImagePreview(element.src, element.alt)
        })
        wrap.appendChild(element)
      }
      message.blocks.appendChild(wrap)
    }
    if (fileList.length > 0) {
      const wrap = document.createElement('div')
      wrap.className = 'user-files'
      for (const file of fileList) {
        const chip = document.createElement('span')
        chip.className = 'user-file'
        chip.title = file.path
        const badge = document.createElement('span')
        badge.className = 'user-file-badge'
        badge.textContent = fileBadge(file.name)
        const name = document.createElement('span')
        name.className = 'user-file-name'
        name.textContent = file.name
        chip.appendChild(badge)
        chip.appendChild(name)
        wrap.appendChild(chip)
      }
      message.blocks.appendChild(wrap)
    }
    if (text) {
      const pre = document.createElement('div')
      pre.className = 'user-text'
      pre.textContent = text
      message.blocks.appendChild(pre)
    }
    if (text || list.length > 0 || fileList.length > 0) {
      // Clicking a sent message loads it back into the composer so the user
      // can review, edit, and send it again.
      message.bubble.classList.add('user-restorable')
      message.bubble.title = '点击载入这条消息，可编辑后重新发送'
      message.bubble.addEventListener('click', event => {
        if (event.target.closest && event.target.closest('img, a, button')) {
          return
        }
        const selection = window.getSelection ? window.getSelection() : null
        if (selection && selection.toString()) return
        restoreUserMessage(text || '', list, fileList)
      })
      const resend = document.createElement('button')
      resend.className = 'msg-resend'
      resend.type = 'button'
      resend.textContent = '↩'
      resend.title = '载入到输入框，编辑后重新发送'
      resend.addEventListener('click', event => {
        event.stopPropagation()
        restoreUserMessage(text || '', list, fileList)
      })
      message.bubble.appendChild(resend)
    }
    scrollToBottom(true)
  }

  function restoreUserMessage(text, images, files) {
    const restored = normalizeImages(images)
    const restoredFiles = normalizeFiles(files)
    const draft = dom.input.value
    const hasDraft =
      draft.trim().length > 0 || state.images.length > 0 || state.files.length > 0
    if (hasDraft) {
      if (text) dom.input.value = `${draft.replace(/\s*$/, '')}\n\n${text}`
    } else {
      dom.input.value = text || ''
    }
    const seen = new Set(state.images.map(image => image.data))
    for (const image of restored) {
      if (seen.has(image.data)) continue
      seen.add(image.data)
      state.images.push(image)
    }
    const seenPaths = new Set(state.files.map(file => file.path))
    for (const file of restoredFiles) {
      if (state.files.length >= MAX_FILES) break
      if (seenPaths.has(file.path)) continue
      seenPaths.add(file.path)
      state.files.push(file)
    }
    renderAttachments()
    autoResize()
    updateSendState()
    dom.input.focus()
    const end = dom.input.value.length
    if (dom.input.setSelectionRange) dom.input.setSelectionRange(end, end)
    dom.hint.textContent = '已载入之前发送的内容，编辑后按 Enter 重新发送'
  }

  /** Insert a file/selection reference from the editor or explorer menu. */
  function appendComposerText(text) {
    const value = typeof text === 'string' ? text : ''
    if (!value.trim()) return
    const current = dom.input.value
    dom.input.value = current.trim()
      ? `${current.replace(/\s*$/, '')}\n\n${value}`
      : value
    closeSlashMenu()
    autoResize()
    updateSendState()
    dom.input.focus()
    const end = dom.input.value.length
    if (dom.input.setSelectionRange) dom.input.setSelectionRange(end, end)
    dom.input.scrollTop = dom.input.scrollHeight
    dom.hint.textContent = '已添加到输入框'
  }

  let pendingVoiceStop = false

  function setVoiceState(next, detail) {
    const value =
      next === 'starting' ||
      next === 'recording' ||
      next === 'transcribing' ||
      next === 'loading'
        ? next
        : 'idle'
    state.voice = value
    state.voiceDetail = typeof detail === 'string' ? detail : ''
    dom.input.classList.toggle('voice-recording', value === 'recording')
    dom.input.classList.toggle('voice-starting', value === 'starting')
    if (value === 'recording' && pendingVoiceStop) {
      // The press was released before recording finished starting.
      pendingVoiceStop = false
      post({ type: 'voiceStop' })
    }
    if (value !== 'starting' && value !== 'recording') {
      pendingVoiceStop = false
    }
    updateComposerHint()
  }

  /** Insert recognized speech at the current caret position. */
  function insertVoiceText(text) {
    const value = typeof text === 'string' ? text : ''
    if (!value) return
    const current = dom.input.value
    const start =
      dom.input.selectionStart == null ? current.length : dom.input.selectionStart
    const end =
      dom.input.selectionEnd == null ? start : dom.input.selectionEnd
    dom.input.value = current.slice(0, start) + value + current.slice(end)
    const caret = start + value.length
    if (dom.input.setSelectionRange) dom.input.setSelectionRange(caret, caret)
    closeSlashMenu()
    autoResize()
    updateSendState()
    dom.input.focus()
    dom.input.scrollTop = dom.input.scrollHeight
  }

  // Full-size preview for images in the transcript and attachment strip.
  let imagePreview = null
  let imagePreviewKeyHandler = null

  function closeImagePreview() {
    if (!imagePreview) return
    imagePreview.remove()
    imagePreview = null
    if (imagePreviewKeyHandler) {
      document.removeEventListener('keydown', imagePreviewKeyHandler, true)
      imagePreviewKeyHandler = null
    }
  }

  function openImagePreview(src, alt) {
    if (!src) return
    closeImagePreview()
    const overlay = document.createElement('div')
    overlay.className = 'image-preview'
    const img = document.createElement('img')
    img.src = src
    img.alt = alt || 'Image preview'
    const hint = document.createElement('div')
    hint.className = 'image-preview-hint'
    hint.textContent = '点击空白处或按 Esc 关闭'
    overlay.appendChild(img)
    overlay.appendChild(hint)
    overlay.addEventListener('click', event => {
      if (event.target === overlay) closeImagePreview()
    })
    document.body.appendChild(overlay)
    imagePreview = overlay
    imagePreviewKeyHandler = event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closeImagePreview()
    }
    document.addEventListener('keydown', imagePreviewKeyHandler, true)
  }

  function addSystemNote(text, variant) {
    const message = appendMessage('system', `system ${variant || ''}`)
    const note = document.createElement('div')
    note.className = 'system-note'
    note.textContent = text
    message.blocks.appendChild(note)
    scrollToBottom()
  }

  function addErrorBubble(text) {
    const message = appendMessage('system', 'system error-bubble')
    const note = document.createElement('div')
    note.className = 'system-note error-note'
    note.textContent = text
    message.blocks.appendChild(note)
    scrollToBottom(true)
  }

  function createAssistantBubble() {
    return appendMessage('assistant')
  }

  // -------------------------------------------------------------- tool cards

  function pickString(input, keys) {
    if (!input || typeof input !== 'object') return ''
    for (const key of keys) {
      if (typeof input[key] === 'string' && input[key]) return input[key]
    }
    return ''
  }

  function summarizeTool(name, input) {
    if (!input || typeof input !== 'object') return ''
    switch (name) {
      case 'Bash':
        return pickString(input, ['command', 'cmd'])
      case 'BashOutput':
        return pickString(input, ['shell_id'])
      case 'Read':
      case 'Write':
      case 'Edit':
      case 'MultiEdit':
        return pickString(input, ['file_path', 'filePath', 'path'])
      case 'NotebookEdit':
        return pickString(input, ['notebook_path'])
      case 'Grep':
        return [pickString(input, ['pattern']), pickString(input, ['path', 'glob'])]
          .filter(Boolean)
          .join('  ')
      case 'Glob':
        return pickString(input, ['pattern'])
      case 'WebFetch':
        return pickString(input, ['url'])
      case 'WebSearch':
        return pickString(input, ['query'])
      case 'Task':
      case 'Agent':
        return pickString(input, ['description', 'prompt'])
      case 'TodoWrite':
        return Array.isArray(input.todos) ? `${input.todos.length} todos` : ''
      case 'Skill':
        return pickString(input, ['skill', 'name'])
      case 'EnterPlanMode':
      case 'ExitPlanMode':
        return ''
      default:
        return pickString(input, [
          'path',
          'file_path',
          'url',
          'query',
          'command',
          'description',
          'pattern',
        ])
    }
  }

  function toolFilePath(input) {
    if (!input || typeof input !== 'object') return ''
    return (
      pickString(input, [
        'file_path',
        'filePath',
        'notebook_path',
        'path',
      ]) || ''
    )
  }

  function createToolCard(toolId, name, input) {
    if (toolId && state.toolCards.has(toolId)) {
      return state.toolCards.get(toolId)
    }
    hideWelcome()
    const root = document.createElement('div')
    root.className = 'tool'
    root.dataset.toolId = toolId || ''

    const head = document.createElement('div')
    head.className = 'tool-head'

    const statusEl = document.createElement('span')
    statusEl.className = 'tool-status running'
    statusEl.title = 'Running'

    const nameEl = document.createElement('span')
    nameEl.className = 'tool-name'
    nameEl.textContent = name || 'tool'

    const summaryEl = document.createElement('span')
    summaryEl.className = 'tool-summary'
    const summary = summarizeTool(name, input)
    summaryEl.textContent = truncate(summary, 160)
    summaryEl.title = summary

    const spacer = document.createElement('span')
    spacer.className = 'tool-spacer'

    const filePath = toolFilePath(input)
    const openButton = document.createElement('button')
    openButton.className = 'tool-button'
    openButton.textContent = 'Open'
    openButton.hidden = !filePath
    openButton.addEventListener('click', event => {
      event.stopPropagation()
      post({ type: 'openFile', path: filePath })
    })

    const isEditTool =
      name === 'Edit' || name === 'Write' || name === 'MultiEdit'
    const diffButton = document.createElement('button')
    diffButton.className = 'tool-button'
    diffButton.textContent = 'Diff'
    diffButton.hidden = !isEditTool || !filePath
    diffButton.addEventListener('click', event => {
      event.stopPropagation()
      post({ type: 'openEditDiff', input })
    })

    const toggle = document.createElement('button')
    toggle.className = 'tool-button tool-toggle'
    toggle.textContent = 'Details'

    head.appendChild(statusEl)
    head.appendChild(nameEl)
    head.appendChild(summaryEl)
    head.appendChild(spacer)
    head.appendChild(openButton)
    head.appendChild(diffButton)
    head.appendChild(toggle)

    const body = document.createElement('div')
    body.className = 'tool-body'
    body.hidden = true

    const inputLabel = document.createElement('div')
    inputLabel.className = 'tool-label'
    inputLabel.textContent = 'Input'
    const inputPre = document.createElement('pre')
    inputPre.className = 'tool-input'
    inputPre.textContent = truncate(
      input && Object.keys(input).length ? JSON.stringify(input, null, 2) : '(none)',
      6000,
    )

    const resultLabel = document.createElement('div')
    resultLabel.className = 'tool-label result-label'
    resultLabel.textContent = 'Result'
    resultLabel.hidden = true
    const resultPre = document.createElement('pre')
    resultPre.className = 'tool-result'
    resultPre.hidden = true

    body.appendChild(inputLabel)
    body.appendChild(inputPre)
    body.appendChild(resultLabel)
    body.appendChild(resultPre)

    const toggleBody = () => {
      body.hidden = !body.hidden
      toggle.textContent = body.hidden ? 'Details' : 'Hide'
    }
    head.addEventListener('click', toggleBody)
    toggle.addEventListener('click', event => {
      event.stopPropagation()
      toggleBody()
    })

    root.appendChild(head)
    root.appendChild(body)

    const card = {
      root,
      head,
      statusEl,
      summaryEl,
      openButton,
      body,
      inputPre,
      resultPre,
      resultLabel,
      input,
      toolId,
    }
    if (toolId) state.toolCards.set(toolId, card)
    return card
  }

  function setToolResult(toolId, text, isError) {
    const card = state.toolCards.get(toolId)
    if (!card) return
    card.statusEl.className = `tool-status ${isError ? 'error' : 'done'}`
    card.statusEl.title = isError ? 'Failed' : 'Done'
    card.resultLabel.hidden = false
    card.resultPre.hidden = false
    card.resultPre.textContent = truncate(text || '(no output)', 12000)
    if (isError) {
      card.body.hidden = false
    }
  }

  // --------------------------------------------------------------- rendering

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
          block.type === 'redacted_thinking' ? 'Thinking (redacted)' : 'Thinking'
        details.appendChild(summary)
        if (block.thinking) {
          const el = document.createElement('div')
          el.className = 'md'
          el.innerHTML = renderMarkdown(block.thinking)
          details.appendChild(el)
        }
        blocksEl.appendChild(details)
      } else if (block.type === 'tool_use') {
        const card = createToolCard(block.id, block.name, block.input)
        blocksEl.appendChild(card.root)
      }
    }
  }

  function handleStreamEvent(ev) {
    const event = ev.event
    if (!event || typeof event !== 'object') return
    if (event.type === 'message_start') {
      state.stream = createAssistantBubble()
      return
    }
    const stream = state.stream
    if (!stream) return

    if (event.type === 'content_block_start') {
      const block = event.content_block || {}
      if (block.type === 'text') {
        const el = document.createElement('div')
        el.className = 'md streaming'
        if (block.text) el.innerHTML = renderMarkdown(block.text)
        stream.blocks.appendChild(el)
        stream.index = stream.index || new Map()
        stream.index.set(event.index, { kind: 'text', el, text: block.text || '' })
        scrollToBottom()
      } else if (block.type === 'thinking') {
        const details = document.createElement('details')
        details.className = 'thinking streaming'
        details.open = true
        const summary = document.createElement('summary')
        summary.textContent = 'Thinking…'
        const el = document.createElement('div')
        el.className = 'md'
        details.appendChild(summary)
        details.appendChild(el)
        stream.blocks.appendChild(details)
        stream.index = stream.index || new Map()
        const entry = {
          kind: 'thinking',
          el,
          details,
          summary,
          userToggled: false,
          text: block.thinking || '',
        }
        summary.addEventListener('click', () => {
          entry.userToggled = true
        })
        stream.index.set(event.index, entry)
        scrollToBottom()
      }
      return
    }

    const entry =
      stream.index && stream.index.get(event.index) ? stream.index.get(event.index) : null
    if (!entry) return

    if (event.type === 'content_block_delta') {
      const delta = event.delta || {}
      if (delta.type === 'text_delta' && entry.kind === 'text') {
        entry.text += delta.text || ''
        scheduleMarkdownRender(entry.el, entry.text)
      } else if (delta.type === 'thinking_delta' && entry.kind === 'thinking') {
        entry.text = (entry.text || '') + (delta.thinking || '')
        scheduleMarkdownRender(entry.el, entry.text)
      }
      scrollToBottom()
    } else if (event.type === 'content_block_stop') {
      if (entry.kind === 'text') entry.el.classList.remove('streaming')
      if (entry.kind === 'thinking') {
        entry.details.classList.remove('streaming')
        entry.summary.textContent = 'Thinking'
        if (!entry.userToggled) entry.details.open = false
      }
    }
  }

  const pendingRenders = new Map()
  function scheduleMarkdownRender(el, text) {
    pendingRenders.set(el, text)
    if (pendingRenders.size === 1) {
      requestAnimationFrame(() => {
        for (const [target, value] of pendingRenders) {
          target.innerHTML = renderMarkdown(value)
        }
        pendingRenders.clear()
        scrollToBottom()
      })
    }
  }

  function handleAssistant(ev) {
    const stream = state.stream
    state.stream = null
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
      errorEl.className = 'inline-error'
      errorEl.textContent = `Assistant error: ${ev.error}`
      bubble.blocks.appendChild(errorEl)
    }
    scrollToBottom()
  }

  function handleUserEvent(ev) {
    const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : []
    for (const block of content) {
      if (!block || block.type !== 'tool_result') continue
      const text = contentToText(block.content)
      setToolResult(block.tool_use_id, text, Boolean(block.is_error))
    }
    scrollToBottom()
  }

  function handleResult(ev, interrupted) {
    if (ev.subtype === 'success') {
      const parts = ['Done']
      if (Number.isFinite(ev.num_turns)) parts.push(`${ev.num_turns} turns`)
      if (Number.isFinite(ev.duration_ms)) {
        parts.push(`${(ev.duration_ms / 1000).toFixed(1)}s`)
      }
      if (Number.isFinite(ev.total_cost_usd)) {
        parts.push(`$${ev.total_cost_usd.toFixed(4)}`)
      }
      state.lastStats = parts.join(' · ')
      dom.hint.textContent = state.lastStats
    } else if (interrupted && ev.subtype === 'error_during_execution') {
      // The user pressed Stop: the CLI aborts the request and reports the
      // turn as error_during_execution with the raw abort stack. That is not
      // a failure, so show a neutral note instead of a red error bubble.
      state.stream = null
      addSystemNote('Interrupted')
      state.lastStats = 'Interrupted'
      dom.hint.textContent = state.lastStats
    } else {
      const message =
        ev.result ||
        (Array.isArray(ev.errors) && ev.errors.length
          ? ev.errors.join('\n')
          : `Turn ended with subtype ${ev.subtype}`)
      addErrorBubble(message)
      state.lastStats = 'Turn ended with an error'
      dom.hint.textContent = state.lastStats
    }
    for (const card of state.toolCards.values()) {
      if (card.statusEl.classList.contains('running')) {
        card.statusEl.className = 'tool-status done'
        card.statusEl.title = 'Finished'
      }
    }
    state.nearBottom = true
    scrollToBottom(true)
  }

  function handleEvent(ev, interrupted) {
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
        handleResult(ev, interrupted)
        break
      case 'system':
        if (ev.subtype === 'init') {
          state.info = {
            ...state.info,
            model: ev.model,
            sessionId: ev.session_id,
            cwd: ev.cwd,
            permissionMode: ev.permissionMode,
          }
          setCommandsFromInit(ev)
          if (ev.permissionMode) {
            dom.permissionMode.value = ev.permissionMode
          }
          updateBadges()
        } else if (ev.subtype === 'status' && ev.permissionMode) {
          dom.permissionMode.value = ev.permissionMode
        } else if (ev.subtype === 'compact_boundary') {
          addSystemNote('Context was compacted to stay within the model window.', 'info')
        }
        break
      case 'rate_limit_event':
        if (ev.rate_limit_info && ev.rate_limit_info.status !== 'allowed') {
          addSystemNote(`Rate limit: ${ev.rate_limit_info.status}`, 'warn')
        }
        break
      default:
        break
    }
  }

  // ------------------------------------------------------------- permissions

  function summarizePermissionInput(input) {
    if (!input || typeof input !== 'object') return '(no input)'
    if (typeof input.command === 'string') return input.command
    if (typeof input.file_path === 'string') return input.file_path
    return truncate(JSON.stringify(input, null, 2), 3000)
  }

  function parseQuestionInput(input) {
    if (!input || typeof input !== 'object') return null
    if (!Array.isArray(input.questions) || input.questions.length === 0) {
      return null
    }
    const questions = []
    for (const raw of input.questions) {
      if (
        !raw ||
        typeof raw.question !== 'string' ||
        !raw.question.trim() ||
        !Array.isArray(raw.options) ||
        raw.options.length === 0
      ) {
        return null
      }
      const options = []
      for (const option of raw.options) {
        if (!option || typeof option.label !== 'string' || !option.label.trim()) {
          continue
        }
        options.push({
          label: option.label,
          description:
            typeof option.description === 'string' ? option.description : '',
        })
      }
      if (options.length === 0) return null
      questions.push({
        question: raw.question.trim(),
        header: typeof raw.header === 'string' ? raw.header.trim() : '',
        multiSelect: Boolean(raw.multiSelect),
        options,
      })
    }
    return questions
  }

  function finishQuestionCard(card, requestId, label, variant) {
    state.permissions.delete(requestId)
    const actions = card.querySelector('.perm-actions')
    if (actions) actions.remove()
    const status = document.createElement('div')
    status.className = `perm-status ${variant}`
    status.textContent = label
    card.appendChild(status)
    setTimeout(() => card.remove(), 1200)
  }

  function addQuestionCard(request, questions) {
    hideWelcome()
    const card = document.createElement('div')
    card.className = 'permission-card question-card'
    card.dataset.requestId = request.requestId

    const title = document.createElement('div')
    title.className = 'perm-title'
    title.textContent = 'FoolCode needs your input'

    const subtitle = document.createElement('div')
    subtitle.className = 'perm-subtitle'
    subtitle.textContent = 'Choose an answer for each question, then submit.'

    const selections = questions.map(question => ({
      question: question.question,
      multiSelect: question.multiSelect,
      labels: new Set(),
      otherText: '',
    }))

    let submit
    function updateSubmit() {
      const ready = selections.every(
        selection =>
          selection.labels.size > 0 ||
          selection.otherText.trim().length > 0,
      )
      if (submit) submit.disabled = !ready
    }

    const form = document.createElement('div')
    form.className = 'question-form'

    questions.forEach((question, index) => {
      const selection = selections[index]
      const block = document.createElement('div')
      block.className = 'question-block'

      if (question.header) {
        const header = document.createElement('span')
        header.className = 'question-header'
        header.textContent = question.header
        block.appendChild(header)
      }

      const text = document.createElement('div')
      text.className = 'question-text'
      text.textContent = question.question
      block.appendChild(text)

      const options = document.createElement('div')
      options.className = 'question-options'
      const buttons = []

      function sync() {
        for (const entry of buttons) {
          const selected = selection.labels.has(entry.label)
          entry.button.classList.toggle('selected', selected)
          entry.button.setAttribute('aria-checked', String(selected))
          entry.mark.textContent = question.multiSelect
            ? selected
              ? '☑'
              : '☐'
            : selected
              ? '●'
              : '○'
        }
      }

      const otherInput = document.createElement('input')
      otherInput.type = 'text'
      otherInput.className = 'question-other-input'
      otherInput.placeholder = 'Other — type your answer…'
      otherInput.addEventListener('input', () => {
        selection.otherText = otherInput.value
        if (otherInput.value.trim() && !question.multiSelect) {
          selection.labels.clear()
          sync()
        }
        updateSubmit()
      })

      for (const option of question.options) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'question-option'
        button.dataset.label = option.label
        button.setAttribute(
          'role',
          question.multiSelect ? 'checkbox' : 'radio',
        )
        button.setAttribute('aria-checked', 'false')

        const mark = document.createElement('span')
        mark.className = 'question-mark'
        mark.textContent = question.multiSelect ? '☐' : '○'

        const body = document.createElement('span')
        body.className = 'question-option-body'
        const label = document.createElement('span')
        label.className = 'question-option-label'
        label.textContent = option.label
        body.appendChild(label)
        if (option.description) {
          const description = document.createElement('span')
          description.className = 'question-option-desc'
          description.textContent = option.description
          body.appendChild(description)
        }

        button.appendChild(mark)
        button.appendChild(body)
        button.addEventListener('click', () => {
          if (!question.multiSelect && selection.otherText) {
            selection.otherText = ''
            otherInput.value = ''
          }
          if (question.multiSelect) {
            if (selection.labels.has(option.label)) {
              selection.labels.delete(option.label)
            } else {
              selection.labels.add(option.label)
            }
          } else {
            selection.labels.clear()
            selection.labels.add(option.label)
          }
          sync()
          updateSubmit()
        })

        buttons.push({ label: option.label, button, mark })
        options.appendChild(button)
      }

      const other = document.createElement('label')
      other.className = 'question-other'
      const otherMark = document.createElement('span')
      otherMark.className = 'question-mark'
      otherMark.textContent = '…'
      other.appendChild(otherMark)
      other.appendChild(otherInput)
      options.appendChild(other)

      block.appendChild(options)
      form.appendChild(block)
      sync()
    })

    const actions = document.createElement('div')
    actions.className = 'perm-actions question-actions'

    submit = document.createElement('button')
    submit.type = 'button'
    submit.className = 'perm-allow'
    submit.textContent = 'Submit'
    submit.disabled = true

    const deny = document.createElement('button')
    deny.type = 'button'
    deny.className = 'perm-deny'
    deny.textContent = 'Skip'

    submit.addEventListener('click', () => {
      if (submit.disabled) return
      const answers = {}
      for (const selection of selections) {
        const parts = [...selection.labels]
        const other = selection.otherText.trim()
        if (other) parts.push(other)
        answers[selection.question] = parts.join(', ')
      }
      submit.disabled = true
      deny.disabled = true
      post({
        type: 'permissionDecision',
        requestId: request.requestId,
        toolUseId: request.toolUseId,
        decision: 'allow',
        answers,
      })
      finishQuestionCard(card, request.requestId, 'Answered', 'allowed')
    })

    deny.addEventListener('click', () => {
      submit.disabled = true
      deny.disabled = true
      post({
        type: 'permissionDecision',
        requestId: request.requestId,
        toolUseId: request.toolUseId,
        decision: 'deny',
        message: 'The user skipped these questions.',
      })
      finishQuestionCard(card, request.requestId, 'Skipped', 'denied')
    })

    actions.appendChild(submit)
    actions.appendChild(deny)

    card.appendChild(title)
    card.appendChild(subtitle)
    form.appendChild(actions)
    card.appendChild(form)
    dom.permissions.appendChild(card)
    state.permissions.set(request.requestId, card)
    dom.permissions.scrollIntoView({ block: 'nearest' })
  }

  function addPermissionCard(request) {
    const existing = state.permissions.get(request.requestId)
    if (existing) return

    if (request.toolName === 'AskUserQuestion') {
      const questions = parseQuestionInput(request.input)
      if (questions) {
        addQuestionCard(request, questions)
        return
      }
    }

    if (request.toolName === 'ExitPlanMode') {
      addPlanCard(request)
      return
    }

    hideWelcome()
    const card = document.createElement('div')
    card.className = 'permission-card'
    card.dataset.requestId = request.requestId

    const title = document.createElement('div')
    title.className = 'perm-title'
    const toolName = request.toolName || 'a tool'
    title.textContent = request.title || `Allow ${toolName}?`

    const subtitle = document.createElement('div')
    subtitle.className = 'perm-subtitle'
    subtitle.textContent = request.description
      ? request.description
      : `FoolCode wants to use ${toolName}.`

    const pre = document.createElement('pre')
    pre.className = 'perm-input'
    pre.textContent = summarizePermissionInput(request.input)

    const actions = document.createElement('div')
    actions.className = 'perm-actions'

    const allow = document.createElement('button')
    allow.className = 'perm-allow'
    allow.textContent = 'Allow'
    allow.addEventListener('click', () => decide(request, 'allow'))

    const always = document.createElement('button')
    always.className = 'perm-always'
    always.textContent = 'Always allow'
    always.hidden = !(Array.isArray(request.suggestions) && request.suggestions.length)
    always.addEventListener('click', () => decide(request, 'always'))

    const deny = document.createElement('button')
    deny.className = 'perm-deny'
    deny.textContent = 'Deny'
    deny.addEventListener('click', () => decide(request, 'deny'))

    actions.appendChild(allow)
    actions.appendChild(always)
    actions.appendChild(deny)

    card.appendChild(title)
    if (request.description) card.appendChild(subtitle)
    card.appendChild(pre)
    card.appendChild(actions)
    dom.permissions.appendChild(card)

    state.permissions.set(request.requestId, card)
    dom.permissions.scrollIntoView({ block: 'nearest' })
  }

  /**
   * Plan approval (ExitPlanMode).
   *
   * The raw permission payload is `{allowedPrompts, plan, planFilePath}`. The
   * plan is the thing the user reviews, so render it as Markdown instead of
   * escaped JSON, and let a rejection carry feedback the agent can act on.
   */
  function addPlanCard(request) {
    hideWelcome()
    const input =
      request.input && typeof request.input === 'object' ? request.input : {}
    const plan = typeof input.plan === 'string' ? input.plan.trim() : ''
    const allowedPrompts = Array.isArray(input.allowedPrompts)
      ? input.allowedPrompts
      : []

    const card = document.createElement('div')
    card.className = 'permission-card plan-card'
    card.dataset.requestId = request.requestId

    const title = document.createElement('div')
    title.className = 'perm-title'
    title.textContent = request.title || 'Approve this plan?'

    const subtitle = document.createElement('div')
    subtitle.className = 'perm-subtitle'
    subtitle.textContent =
      'Review the plan below. Approve to start implementing, or reject with feedback so the agent can revise it.'

    card.appendChild(title)
    card.appendChild(subtitle)

    if (plan) {
      const body = document.createElement('div')
      body.className = 'plan-body md'
      body.innerHTML = renderMarkdown(plan)
      card.appendChild(body)
    } else {
      const pre = document.createElement('pre')
      pre.className = 'perm-input'
      pre.textContent = summarizePermissionInput(input)
      card.appendChild(pre)
    }

    if (allowedPrompts.length > 0) {
      const perms = document.createElement('div')
      perms.className = 'plan-perms'
      const label = document.createElement('span')
      label.className = 'plan-perms-label'
      label.textContent = '计划中需要的权限：'
      perms.appendChild(label)
      for (const entry of allowedPrompts) {
        const tool = entry && entry.tool ? String(entry.tool) : ''
        const prompt = entry && entry.prompt ? String(entry.prompt) : ''
        if (!tool && !prompt) continue
        const chip = document.createElement('span')
        chip.className = 'plan-perm'
        chip.textContent = tool && prompt ? `${tool} · ${prompt}` : tool || prompt
        perms.appendChild(chip)
      }
      card.appendChild(perms)
    }

    const feedback = document.createElement('textarea')
    feedback.className = 'plan-feedback'
    feedback.rows = 2
    feedback.placeholder =
      '给 agent 的反馈（可选）：拒绝时会带上，让它按你的意见调整计划'
    card.appendChild(feedback)

    const actions = document.createElement('div')
    actions.className = 'perm-actions'

    const approve = document.createElement('button')
    approve.className = 'perm-allow'
    approve.textContent = 'Approve'
    approve.addEventListener('click', () => {
      approve.disabled = true
      reject.disabled = true
      decide(request, 'allow')
    })

    const reject = document.createElement('button')
    reject.className = 'perm-deny'
    reject.textContent = 'Reject'
    reject.addEventListener('click', () => {
      approve.disabled = true
      reject.disabled = true
      const text = feedback.value.trim()
      decide(
        request,
        'deny',
        text || 'The user rejected the plan. Please revise it.',
      )
    })

    actions.appendChild(approve)
    actions.appendChild(reject)
    card.appendChild(actions)

    dom.permissions.appendChild(card)
    state.permissions.set(request.requestId, card)
    dom.permissions.scrollIntoView({ block: 'nearest' })
  }

  function decide(request, decision, message) {
    post({
      type: 'permissionDecision',
      requestId: request.requestId,
      toolUseId: request.toolUseId,
      decision,
      ...(message ? { message } : {}),
    })
  }

  function resolvePermission(requestId, label, variant) {
    const card = state.permissions.get(requestId)
    if (!card) return
    state.permissions.delete(requestId)
    const actions = card.querySelector('.perm-actions')
    if (actions) actions.remove()
    const status = document.createElement('div')
    status.className = `perm-status ${variant || ''}`
    status.textContent = label
    card.appendChild(status)
    // Do not leave resolved cards pinned above the composer; show the result
    // briefly, then reclaim the space.
    setTimeout(() => card.remove(), 800)
  }

  function clearPermissionCards() {
    for (const card of state.permissions.values()) {
      card.remove()
    }
    state.permissions.clear()
    dom.permissions.innerHTML = ''
  }

  // ------------------------------------------------------------------- status

  const STATUS_LABELS = {
    idle: 'Idle',
    starting: 'Starting…',
    working: 'Working…',
    exited: 'Session ended',
  }

  function setStatus(status, detail) {
    state.status = status
    if (status !== 'working' && status !== 'starting') {
      state.heartbeatSummary = ''
    }
    dom.statusDot.className = `dot ${status}`
    dom.statusText.textContent = detail || STATUS_LABELS[status] || status
    const working = status === 'working'
    const starting = status === 'starting'
    if (!working && !starting) {
      state.stopping = false
      // A finished/interrupted turn must not leave permission prompts pinned
      // over the transcript.
      clearPermissionCards()
    }
    // Switching the model mid-turn would either drop the turn (new provider)
    // or land in the middle of it, so the picker waits for a quiet moment.
    dom.modelSelect.disabled = working || starting
    // A background session start (e.g. the slash menu priming the CLI) must
    // not block sending. Only an in-flight turn disables Send.
    dom.input.disabled = false
    updateSendState()
    updateComposerHint()
  }

  /**
   * Heartbeat: the CLI goes quiet while a tool runs, so the extension times
   * the turn and tells us how long it has been running and what it is doing.
   */
  function applyHeartbeat(summary) {
    if (!summary) return
    state.heartbeatSummary = String(summary)
    if (state.status === 'working' || state.status === 'starting') {
      dom.statusText.textContent = state.heartbeatSummary
    }
    updateComposerHint()
  }

  function updateComposerHint() {
    if (state.voice === 'starting') {
      dom.hint.textContent = '正在启动录音…'
      return
    }
    if (state.voice === 'recording') {
      dom.hint.textContent = '正在录音…松开结束并识别'
      return
    }
    if (state.voice === 'loading') {
      dom.hint.textContent = state.voiceDetail || '正在准备离线语音模型…'
      return
    }
    if (state.voice === 'transcribing') {
      dom.hint.textContent = state.voiceDetail || '正在识别语音…'
      return
    }
    if (state.status === 'working') {
      const queued = state.queue.length
      const queueNote = queued > 0 ? ` (${queued} queued)` : ''
      dom.hint.textContent = state.heartbeatSummary
        ? `FoolCode is working — ${state.heartbeatSummary} — press Stop to interrupt; Enter queues your next message${queueNote}.`
        : `FoolCode is working — press Stop to interrupt; Enter queues your next message${queueNote}.`
    } else if (state.status === 'starting') {
      dom.hint.textContent = 'Starting FoolCode…'
    } else if (state.status === 'exited') {
      dom.hint.textContent = 'Session ended — send a message to start a new one.'
    } else if (state.config.cliAvailable === false) {
      dom.hint.textContent =
        'FoolCode CLI is missing — reinstall the extension.'
    } else if (modelConfigNeedsAttention()) {
      dom.hint.textContent =
        '尚未配置模型：请点击顶部提示条打开 settings.json 填写 authToken 或 apiKey。'
    } else {
      dom.hint.textContent = state.lastStats || ''
    }
  }

  function updateBadges() {
    if (state.info.sessionId) {
      const id = String(state.info.sessionId)
      dom.sessionBadge.hidden = false
      dom.sessionBadge.textContent = `session ${id.slice(0, 8)}`
      dom.sessionBadge.title = id
    }
    const cwd = state.info.cwd || state.config.cwd
    if (cwd) {
      dom.cwdBadge.hidden = false
      const parts = cwd.replace(/\\/g, '/').split('/')
      dom.cwdBadge.textContent = parts[parts.length - 1] || cwd
      dom.cwdBadge.title = cwd
    }
  }

  // ----------------------------------------------------------- changed files

  function clearChanges() {
    // New conversations start with the file list open so changes are visible
    // immediately; the user can still collapse it.
    state.changesOpen = true
    dom.changes.hidden = true
    dom.changesList.hidden = true
    dom.changesList.innerHTML = ''
    dom.changesSummary.textContent = ''
    dom.changesCaret.textContent = '▸'
  }

  function renderChanges(files) {
    const list = Array.isArray(files) ? files : []
    if (list.length === 0) {
      clearChanges()
      return
    }

    let added = 0
    let removed = 0
    for (const file of list) {
      added += Number(file.added) || 0
      removed += Number(file.removed) || 0
    }

    dom.changes.hidden = false
    dom.changesSummary.textContent =
      `${list.length} file${list.length === 1 ? '' : 's'} · +${added} -${removed}`
    dom.changesList.innerHTML = ''

    for (const file of list) {
      const row = document.createElement('div')
      row.className = file.deleted ? 'change-row change-row-deleted' : 'change-row'

      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'change-file'
      open.title = file.deleted ? `${file.path}（已删除）` : file.path

      const name = document.createElement('span')
      name.className = 'change-path'
      name.textContent = file.path

      const stats = document.createElement('span')
      stats.className = 'change-stats'
      const plus = document.createElement('span')
      plus.className = 'change-added'
      plus.textContent = `+${Number(file.added) || 0}`
      const minus = document.createElement('span')
      minus.className = 'change-removed'
      minus.textContent = `-${Number(file.removed) || 0}`
      stats.appendChild(plus)
      stats.appendChild(minus)

      open.appendChild(name)
      if (file.deleted) {
        const badge = document.createElement('span')
        badge.className = 'change-deleted'
        badge.textContent = '已删除'
        open.appendChild(badge)
      }
      open.appendChild(stats)
      open.addEventListener('click', () => {
        post({ type: 'openChangeDiff', path: file.path })
      })

      const accept = document.createElement('button')
      accept.type = 'button'
      accept.className = 'change-action change-accept'
      accept.title = 'Accept this change'
      accept.textContent = '✓'
      accept.addEventListener('click', () => {
        post({ type: 'acceptChange', path: file.path })
      })

      const reject = document.createElement('button')
      reject.type = 'button'
      reject.className = 'change-action change-reject'
      reject.title = 'Reject this change'
      reject.textContent = '✕'
      reject.addEventListener('click', () => {
        post({ type: 'rejectChange', path: file.path })
      })

      row.appendChild(open)
      row.appendChild(accept)
      row.appendChild(reject)
      dom.changesList.appendChild(row)
    }

    dom.changesList.hidden = !state.changesOpen
    dom.changesCaret.textContent = state.changesOpen ? '▾' : '▸'
  }

  function modelConfigNeedsAttention() {
    const config = state.config && state.config.modelConfig
    return Boolean(config && config.needsAttention)
  }

  function modelConfigSettingsPath() {
    const config = state.config && state.config.modelConfig
    return (config && config.settingsPath) || '~/.fool/settings.json'
  }

  function updateBanner() {
    const cliMissing = !state.config || state.config.cliAvailable === false
    if (cliMissing) {
      dom.banner.hidden = false
      dom.bannerText.textContent =
        'FoolCode CLI not found. Reinstall the extension (its bundled CLI is missing).'
      dom.bannerSettings.textContent = 'Settings'
      dom.bannerSettings.dataset.action = 'settings'
      if (dom.bannerGuide) dom.bannerGuide.hidden = true
      return
    }
    if (modelConfigNeedsAttention()) {
      const modelConfig = state.config.modelConfig || {}
      dom.banner.hidden = false
      dom.bannerText.textContent =
        modelConfig.reason === 'invalid-settings'
          ? `模型配置文件无法解析：请修复 ${modelConfigSettingsPath()} 的 JSON 格式。`
          : modelConfig.reason === 'invalid-providers'
            ? `模型供应商配置不完整：请检查 ${modelConfigSettingsPath()} 中的 id、models 和凭据。`
            : `尚未配置模型：请在 ${modelConfigSettingsPath()} 的 providers 中填入 authToken 或 apiKey。`
      dom.bannerSettings.textContent = '打开 settings.json'
      dom.bannerSettings.dataset.action = 'model'
      if (dom.bannerGuide) dom.bannerGuide.hidden = false
      return
    }
    dom.banner.hidden = true
  }

  function updateWelcomeConfig() {
    const guide = document.getElementById('welcome-config')
    if (!guide) return
    const needs = modelConfigNeedsAttention()
    guide.hidden = !needs
    const pathEl = document.getElementById('welcome-config-path')
    if (pathEl) pathEl.textContent = modelConfigSettingsPath()
  }

  function bindWelcomeConfigButtons() {
    const open = document.getElementById('welcome-open-config')
    if (open) {
      open.onclick = () => post({ type: 'openModelConfig' })
    }
    const guide = document.getElementById('welcome-config-guide')
    if (guide) {
      guide.onclick = () => post({ type: 'openModelConfigGuide' })
    }
  }

  function applyConfig(config) {
    state.config = config || {}
    if (config && config.permissionMode) {
      dom.permissionMode.value = config.permissionMode
    }
    updateBanner()
    updateWelcomeConfig()
    updateBadges()
    updateComposerHint()
  }

  // ------------------------------------------------------------ model picker

  function modelValue(providerId, modelId) {
    return `${providerId || ''}::${modelId || ''}`
  }

  function parseModelValue(value) {
    const raw = String(value || '')
    const index = raw.indexOf('::')
    if (index < 0) return { providerId: '', modelId: raw }
    return {
      providerId: raw.slice(0, index),
      modelId: raw.slice(index + 2),
    }
  }

  /**
   * Rebuild the model picker.
   *
   * The extension owns the list: one group per provider, plus the models the
   * CLI reports for the default configuration. Credentials never reach the
   * webview.
   */
  function renderModels(payload) {
    const groups = Array.isArray(payload && payload.groups) ? payload.groups : []
    const active = (payload && payload.active) || {}
    state.models = {
      groups,
      active: {
        providerId: String(active.providerId || ''),
        modelId: String(active.modelId || ''),
      },
      current: String((payload && payload.current) || ''),
    }

    const select = dom.modelSelect
    if (!select) return

    const previous = select.value
    const values = new Set()
    select.innerHTML = ''

    for (const group of groups) {
      const providerId = String(group.id || '')
      const models = Array.isArray(group.models) ? group.models : []
      if (models.length === 0) continue
      const optgroup = document.createElement('optgroup')
      optgroup.label = String(group.label || providerId || '默认配置')
      for (const model of models) {
        const id = String(model.id || '')
        if (!id) continue
        const option = document.createElement('option')
        option.value = modelValue(providerId, id)
        option.textContent = String(model.label || id)
        optgroup.appendChild(option)
        values.add(option.value)
      }
      select.appendChild(optgroup)
    }

    // A custom model is added to the provider that is active right now, so
    // its option carries that provider id.
    const custom = document.createElement('option')
    custom.value = modelValue(state.models.active.providerId, CUSTOM_MODEL)
    custom.textContent = '自定义模型…'
    select.appendChild(custom)

    let selected = modelValue(
      state.models.active.providerId,
      state.models.active.modelId,
    )
    if (!values.has(selected)) {
      const fallback = modelValue('', state.models.current)
      selected = values.has(fallback) ? fallback : ''
    }
    if (!selected && values.has(previous)) selected = previous
    select.value = selected || custom.value
    updateModelTitle()
  }

  function updateModelTitle() {
    const select = dom.modelSelect
    if (!select) return
    const { providerId, modelId } = parseModelValue(select.value)
    if (!modelId || modelId === CUSTOM_MODEL) {
      select.title = '模型与供应商'
      return
    }
    const group = state.models.groups.find(
      item => String(item.id || '') === providerId,
    )
    const label = group ? String(group.label || '') : ''
    select.title = label ? `${label} · ${modelId}` : modelId
  }

  function resetUi() {
    hideWelcome()
    if (dom.welcome) dom.welcome.remove()
    dom.messages.innerHTML = ''
    clearPermissionCards()
    state.stream = null
    state.toolCards = new Map()
    state.messageCount = 0
    state.info = {}
    state.stopping = false
    state.lastStats = ''
    state.images = []
    state.files = []
    renderAttachments()
    state.queue = []
    renderQueue()
    state.controlCommands = []
    state.initCommands = []
    state.skillNames = new Set()
    state.slashItems = []
    state.loadingCommands = false
    closeSlashMenu()
    clearChanges()
    dom.hint.textContent = ''
    dom.sessionBadge.hidden = true
    dom.cwdBadge.hidden = true
    const welcome = document.createElement('div')
    welcome.id = 'welcome'
    welcome.className = 'welcome'
    welcome.innerHTML =
      '<div class="welcome-title">FoolCode</div>' +
      '<div class="welcome-sub">Chat with the agent. Every tool call and permission prompt appears inline.</div>' +
      '<div class="welcome-hints"><code>Enter</code> send · <code>Shift+Enter</code> newline · <code>Stop</code> interrupts the current turn</div>' +
      '<div id="welcome-config" class="welcome-config" hidden>' +
      '<div class="welcome-config-title">模型配置需要处理</div>' +
      '<div class="welcome-config-sub">FoolCode 还没有可用的模型配置，或配置有误。</div>' +
      '<ol class="welcome-config-steps">' +
      '<li>打开配置文件 <code id="welcome-config-path">~/.fool/settings.json</code>，确认 JSON 格式正确</li>' +
      '<li>在 <code>providers</code> 中填好 <code>id</code>、<code>models</code>，并把 <code>authToken</code> 的占位值换成你的 API 令牌（或填写 <code>apiKey</code>）</li>' +
      '<li>保存后点击右上角 <code>＋</code> 新建会话，即可开始对话</li>' +
      '</ol>' +
      '<div class="welcome-config-actions">' +
      '<button id="welcome-open-config" class="link-button">打开 settings.json</button>' +
      '<button id="welcome-config-guide" class="link-button">查看完整配置说明</button>' +
      '</div>' +
      '</div>'
    dom.messages.appendChild(welcome)
    dom.welcome = welcome
    bindWelcomeConfigButtons()
    updateWelcomeConfig()
  }

  // --------------------------------------------------------------- slash menu

  function normalizeCommandName(name) {
    return String(name || '').replace(/^\//, '').trim()
  }

  function setCommandsFromControl(commands, agents) {
    state.controlCommands = (Array.isArray(commands) ? commands : [])
      .map(command => ({
        name: normalizeCommandName(
          typeof command === 'string' ? command : command && command.name,
        ),
        description:
          command && typeof command.description === 'string'
            ? command.description
            : '',
        argumentHint:
          command && typeof command.argumentHint === 'string'
            ? command.argumentHint
            : '',
      }))
      .filter(command => command.name)
    state.agents = Array.isArray(agents) ? agents : []
    state.loadingCommands = false
    rebuildSlashItems()
  }

  function setCommandsFromInit(event) {
    if (Array.isArray(event.slash_commands)) {
      state.initCommands = event.slash_commands
        .map(normalizeCommandName)
        .filter(Boolean)
    }
    if (Array.isArray(event.skills)) {
      state.skillNames = new Set(
        event.skills.map(normalizeCommandName).filter(Boolean),
      )
    }
    state.loadingCommands = false
    rebuildSlashItems()
  }

  function rebuildSlashItems() {
    const byName = new Map()
    for (const command of state.controlCommands) {
      byName.set(command.name, {
        ...command,
        kind: state.skillNames.has(command.name) ? 'skill' : 'command',
      })
    }
    for (const name of state.initCommands) {
      if (!byName.has(name)) {
        byName.set(name, {
          name,
          description: '',
          argumentHint: '',
          kind: state.skillNames.has(name) ? 'skill' : 'command',
        })
      }
    }
    for (const name of state.skillNames) {
      if (!byName.has(name)) {
        byName.set(name, {
          name,
          description: '',
          argumentHint: '',
          kind: 'skill',
        })
      }
    }
    state.slashItems = Array.from(byName.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    refreshSlashMenu()
  }

  function refreshSlashMenu() {
    if (!state.slash.open) return
    const query = state.slash.query || ''
    const items = state.slashItems
      .filter(item => item.name.toLowerCase().includes(query))
      .slice(0, 80)
    state.slash.items = items
    state.slash.loading =
      items.length === 0 && state.slashItems.length === 0 && state.loadingCommands
    state.slash.active = Math.min(
      state.slash.active,
      Math.max(0, items.length - 1),
    )
    renderSlashMenu()
  }

  function updateSlashMenu() {
    const value = dom.input.value
    const caret =
      dom.input.selectionStart == null ? value.length : dom.input.selectionStart
    const before = value.slice(0, caret)
    const match = before.match(/(?:^|\s)\/([^\s/]*)$/)
    if (!match) {
      closeSlashMenu()
      return
    }

    const start = caret - match[1].length - 1
    const query = match[1].toLowerCase()
    if (query !== state.slash.query) state.slash.active = 0
    state.slash.open = true
    state.slash.start = start
    state.slash.end = caret
    state.slash.query = query

    if (
      state.slashItems.length === 0 &&
      !state.loadingCommands &&
      state.initCommands.length === 0
    ) {
      state.loadingCommands = true
      post({ type: 'loadCommands' })
      setTimeout(() => {
        if (state.loadingCommands) {
          state.loadingCommands = false
          refreshSlashMenu()
        }
      }, 8000)
    }

    refreshSlashMenu()
  }

  function renderSlashMenu() {
    const menu = dom.slashMenu
    if (!menu) return
    if (!state.slash.open) {
      menu.hidden = true
      menu.innerHTML = ''
      return
    }
    if (state.slash.loading) {
      menu.innerHTML = '<div class="slash-empty">Loading commands from FoolCode…</div>'
      menu.hidden = false
      return
    }
    if (state.slash.items.length === 0) {
      const text =
        state.slashItems.length === 0
          ? 'No commands available yet. Send a message to initialize the session.'
          : 'No matching commands'
      menu.innerHTML = `<div class="slash-empty">${escapeHtml(text)}</div>`
      menu.hidden = false
      return
    }

    menu.innerHTML = state.slash.items
      .map((item, index) => {
        const active = index === state.slash.active ? ' active' : ''
        const argument = item.argumentHint
          ? `<span class="slash-arg">${escapeHtml(item.argumentHint)}</span>`
          : ''
        return (
          `<div class="slash-item${active}" data-index="${index}" title="${escapeAttr(item.description || `Run /${item.name}`)}">` +
          `<span class="slash-name">/${escapeHtml(item.name)}</span>` +
          argument +
          `<span class="slash-desc">${escapeHtml(item.description || '')}</span>` +
          `<span class="slash-kind ${item.kind}">${item.kind}</span>` +
          '</div>'
        )
      })
      .join('')
    menu.hidden = false
    const active = menu.querySelector('.slash-item.active')
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest' })
    }
  }

  function moveSlashActive(delta) {
    const count = state.slash.items.length
    if (count === 0) return
    state.slash.active = (state.slash.active + delta + count) % count
    renderSlashMenu()
  }

  function selectSlash(index) {
    const item = state.slash.items[index]
    if (!item) return
    const value = dom.input.value
    const start = state.slash.start
    const end = state.slash.end
    const inserted = `/${item.name} `
    dom.input.value = value.slice(0, start) + inserted + value.slice(end)
    const caret = start + inserted.length
    dom.input.setSelectionRange(caret, caret)
    closeSlashMenu()
    dom.input.focus()
    autoResize()
    updateSendState()
  }

  function closeSlashMenu() {
    state.slash.open = false
    state.slash.items = []
    if (dom.slashMenu) {
      dom.slashMenu.hidden = true
      dom.slashMenu.innerHTML = ''
    }
  }

  // ------------------------------------------------------------------ events

  window.addEventListener('message', event => {
    const message = event.data
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'config':
        applyConfig(message.config)
        break
      case 'models':
        renderModels(message)
        break
      case 'changes':
        renderChanges(message.files)
        break
      case 'commands':
        setCommandsFromControl(message.commands, message.agents)
        break
      case 'status':
        setStatus(message.status, message.detail)
        if (message.status === 'exited') {
          state.loadingCommands = false
          refreshSlashMenu()
        }
        break
      case 'queue':
        setQueue(message.items)
        break
      case 'heartbeat':
        applyHeartbeat(message.summary)
        break
      case 'info':
        state.info = { ...state.info, ...message }
        updateBadges()
        break
      case 'userMessage':
        addUserMessage(message.text, message.images, message.files)
        setStatus('working')
        break
      case 'attachmentsPicked':
        addPickedAttachments(message)
        break
      case 'event':
        handleEvent(message.event, message.interrupted === true)
        break
      case 'appendComposer':
        appendComposerText(message.text)
        break
      case 'voiceState':
        setVoiceState(message.state, message.detail)
        break
      case 'voiceText':
        insertVoiceText(message.text)
        break
      case 'voiceError':
        setVoiceState('idle')
        addSystemNote(`语音输入失败：${message.message}`, 'warn')
        break
      case 'permissionRequest':
        addPermissionCard(message)
        break
      case 'permissionResolved':
        resolvePermission(
          message.requestId,
          message.decision === 'deny' ? 'Denied' : 'Allowed',
          message.decision === 'deny' ? 'denied' : 'allowed',
        )
        break
      case 'permissionCancelled':
        resolvePermission(message.requestId, 'Cancelled', 'cancelled')
        break
      case 'notice':
        addSystemNote(message.text, 'warn')
        break
      case 'error':
        addErrorBubble(message.message)
        state.loadingCommands = false
        refreshSlashMenu()
        break
      case 'reset':
        resetUi()
        break
      case 'replay':
        resetUi()
        for (const item of message.items || []) {
          if (!item || typeof item !== 'object') continue
          switch (item.type) {
            case 'userMessage':
              addUserMessage(item.text, item.images, item.files)
              break
            case 'event':
              handleEvent(item.event, item.interrupted === true)
              break
            case 'permissionRequest':
              addPermissionCard(item)
              break
            case 'permissionResolved':
              resolvePermission(
                item.requestId,
                item.decision === 'deny' ? 'Denied' : 'Allowed',
                item.decision === 'deny' ? 'denied' : 'allowed',
              )
              break
            case 'permissionCancelled':
              resolvePermission(item.requestId, 'Cancelled', 'cancelled')
              break
            case 'error':
              addErrorBubble(item.message)
              break
            case 'systemNote':
              addSystemNote(item.text, item.variant || 'info')
              break
            default:
              break
          }
        }
        break
      default:
        break
    }
  })

  // -------------------------------------------------------------- composer

  function autoResize() {
    dom.input.style.height = 'auto'
    dom.input.style.height = `${Math.min(dom.input.scrollHeight, 200)}px`
  }

  function hasComposerContent() {
    return (
      Boolean(dom.input.value.trim()) ||
      state.images.length > 0 ||
      state.files.length > 0
    )
  }

  function updateSendState() {
    const hasContent = hasComposerContent()
    // One button serves both roles: while a turn is running and the composer
    // is empty it interrupts the turn; otherwise it sends (or queues).
    const stopMode = state.stopping || (state.status === 'working' && !hasContent)
    dom.send.classList.toggle('stop-button', stopMode)
    dom.send.classList.toggle('send-button', !stopMode)
    if (stopMode) {
      dom.send.textContent = state.stopping ? 'Stopping…' : 'Stop'
      dom.send.title = state.stopping
        ? 'Interrupt requested'
        : 'Stop the current turn'
      dom.send.setAttribute('aria-label', dom.send.textContent)
      dom.send.disabled = state.stopping
      return
    }
    dom.send.textContent = 'Send'
    dom.send.title = state.status === 'working' ? 'Queue message' : 'Send'
    dom.send.setAttribute('aria-label', 'Send')
    dom.send.disabled = !hasContent
  }

  function renderAttachments() {
    if (!dom.attachments) return
    if (state.images.length === 0 && state.files.length === 0) {
      dom.attachments.hidden = true
      dom.attachments.innerHTML = ''
      return
    }
    dom.attachments.hidden = false
    const images = state.images
      .map(
        (image, index) =>
          `<div class="attachment" title="${escapeAttr(image.name || 'Pasted image')}">` +
          `<img src="data:${escapeAttr(image.mediaType)};base64,${escapeAttr(image.data)}" alt="${escapeAttr(image.name || 'Pasted image')}">` +
          `<button class="attachment-remove" data-kind="image" data-index="${index}" title="Remove image">✕</button>` +
          '</div>',
      )
      .join('')
    const files = state.files
      .map(
        (file, index) =>
          `<div class="attachment attachment-file" title="${escapeAttr(file.path)}">` +
          `<span class="attachment-file-badge">${escapeHtml(fileBadge(file.name))}</span>` +
          `<span class="attachment-file-name">${escapeHtml(file.name)}</span>` +
          `<button class="attachment-remove" data-kind="file" data-index="${index}" title="移除附件">✕</button>` +
          '</div>',
      )
      .join('')
    dom.attachments.innerHTML = images + files
  }

  function renderQueue() {
    if (!dom.queue) return
    const items = Array.isArray(state.queue) ? state.queue : []
    if (items.length === 0) {
      dom.queue.hidden = true
      dom.queue.innerHTML = ''
      return
    }
    dom.queue.hidden = false
    dom.queue.innerHTML = ''
    const title = document.createElement('div')
    title.className = 'queue-title'
    title.textContent = `排队中（${items.length}）`
    dom.queue.appendChild(title)
    items.forEach((item, index) => {
      const row = document.createElement('div')
      row.className = 'queue-item'
      const badge = document.createElement('span')
      badge.className = 'queue-index'
      badge.textContent = String(index + 1)
      row.appendChild(badge)
      const text = document.createElement('span')
      text.className = 'queue-text'
      const extras = []
      if (item.imageCount > 0) extras.push(`${item.imageCount} 张图片`)
      const files = Array.isArray(item.files) ? item.files : []
      if (files.length > 0) extras.push(files.join(', '))
      const body = String(item.text || '') || extras.join(' · ')
      text.textContent = body
      text.title = extras.length > 0 ? `${body}\n${extras.join(' · ')}` : body
      row.appendChild(text)
      if (extras.length > 0 && item.text) {
        const meta = document.createElement('span')
        meta.className = 'queue-meta'
        meta.textContent = extras.join(' · ')
        row.appendChild(meta)
      }
      dom.queue.appendChild(row)
    })
  }

  function setQueue(items) {
    state.queue = Array.isArray(items) ? items.slice() : []
    renderQueue()
    updateComposerHint()
  }

  function addPickedAttachments(message) {
    const items = Array.isArray(message.items) ? message.items : []
    let changed = false
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      if (item.kind === 'image') {
        const mediaType = ALLOWED_IMAGE_TYPES.has(item.mediaType)
          ? item.mediaType
          : ''
        if (!mediaType || typeof item.data !== 'string' || !item.data) continue
        if (state.images.length >= MAX_IMAGES) {
          addSystemNote(`每条消息最多 ${MAX_IMAGES} 张图片。`, 'warn')
          continue
        }
        state.images.push({
          mediaType,
          data: item.data,
          name:
            typeof item.name === 'string' && item.name ? item.name : 'image',
        })
        changed = true
      } else if (item.kind === 'file') {
        const filePath = typeof item.path === 'string' ? item.path : ''
        if (!filePath) continue
        if (state.files.some(file => file.path === filePath)) continue
        if (state.files.length >= MAX_FILES) {
          addSystemNote(`每条消息最多 ${MAX_FILES} 个文件附件。`, 'warn')
          continue
        }
        state.files.push({
          path: filePath,
          name:
            typeof item.name === 'string' && item.name
              ? item.name
              : filePath.split(/[\\/]/).pop() || filePath,
        })
        changed = true
      }
    }
    for (const warning of Array.isArray(message.warnings)
      ? message.warnings
      : []) {
      if (typeof warning === 'string' && warning) {
        addSystemNote(warning, 'warn')
      }
    }
    if (changed) {
      renderAttachments()
      updateSendState()
    }
  }

  function mediaTypeForFile(file) {
    if (!file) return ''
    if (ALLOWED_IMAGE_TYPES.has(file.type)) return file.type
    const name = String(file.name || '')
    const dot = name.lastIndexOf('.')
    if (dot < 0 || dot === name.length - 1) return ''
    return IMAGE_MEDIA_TYPES[name.slice(dot + 1).toLowerCase()] || ''
  }

  function addImageFile(file) {
    if (!file) return
    const mediaType = mediaTypeForFile(file)
    if (!mediaType) {
      addSystemNote('不支持的图片格式（仅支持 PNG/JPEG/GIF/WebP）。', 'warn')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      addSystemNote('图片超过 5 MB，已忽略。', 'warn')
      return
    }
    if (state.images.length >= MAX_IMAGES) {
      addSystemNote(`每条消息最多 ${MAX_IMAGES} 张图片。`, 'warn')
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      if (state.images.length >= MAX_IMAGES) {
        addSystemNote(`每条消息最多 ${MAX_IMAGES} 张图片。`, 'warn')
        return
      }
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      if (comma < 0) return
      state.images.push({
        mediaType,
        data: result.slice(comma + 1),
        name: file.name || 'pasted-image',
      })
      renderAttachments()
      updateSendState()
    }
    reader.onerror = () => addSystemNote('读取图片失败。', 'warn')
    reader.readAsDataURL(file)
  }

  function handleImagePaste(event) {
    const items = event.clipboardData && event.clipboardData.items
    if (!items || items.length === 0) return
    const imageItems = Array.from(items).filter(
      item => item.kind === 'file' && item.type.startsWith('image/'),
    )
    if (imageItems.length === 0) return
    event.preventDefault()
    for (const item of imageItems) {
      const file = item.getAsFile()
      if (file) addImageFile(file)
    }
  }

  function dropTypes(dt) {
    const types = []
    try {
      const raw = dt.types
      if (raw) {
        for (let i = 0; i < raw.length; i++) {
          const value = String(raw[i] || '').toLowerCase()
          if (value) types.push(value)
        }
      }
    } catch {
      // Some sandboxes throw on protected dataTransfer access.
    }
    try {
      if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item && item.kind === 'file' && !types.includes('files')) {
            types.push('files')
          }
        }
      }
    } catch {
      // ignore
    }
    return types
  }

  function isAttachmentDrag(event) {
    if (internalTextDrag) return false
    const dt = event.dataTransfer
    if (!dt) return false
    const types = dropTypes(dt)
    if (types.length > 0) return true
    // Some webviews expose no types until drop but still populate files.
    try {
      return Boolean(dt.files && dt.files.length > 0)
    } catch {
      return false
    }
  }

  function collectDropUris(dt) {
    const uris = []
    for (const mime of ['application/vnd.code.uri-list', 'text/uri-list']) {
      let raw = ''
      try {
        raw = dt.getData(mime) || ''
      } catch {
        raw = ''
      }
      if (!raw) continue
      for (const line of raw.split(/\r?\n/)) {
        const value = line.trim()
        if (!value || value.startsWith('#')) continue
        uris.push(value)
      }
    }
    return uris
  }

  function collectStrings(value, out, depth) {
    if (depth > 4) return
    if (typeof value === 'string') {
      out.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) collectStrings(item, out, depth + 1)
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) collectStrings(item, out, depth + 1)
    }
  }

  function collectDropPathsFromData(dt) {
    const paths = []
    const uris = []
    const candidates = []
    const mimes = new Set([
      'text/plain',
      'codefiles',
      'application/vnd.code.files',
      'application/vnd.code.uri-list',
      'text/uri-list',
    ])
    for (const type of dropTypes(dt)) {
      if (type.startsWith('application/vnd.code.')) mimes.add(type)
    }
    for (const mime of mimes) {
      let raw = ''
      try {
        raw = dt.getData(mime) || ''
      } catch {
        raw = ''
      }
      if (!raw) continue
      const trimmed = raw.trim()
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed)
          collectStrings(parsed, candidates, 0)
          continue
        } catch {
          // Fall through to line parsing.
        }
      }
      for (const line of trimmed.split(/\r?\n/)) candidates.push(line)
    }
    for (const candidate of candidates) {
      const value = String(candidate || '')
        .trim()
        .replace(/^["']|["']$/g, '')
      if (!value) continue
      if (/^file:/i.test(value)) {
        uris.push(value)
      } else if (/^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(value)) {
        paths.push(value)
      }
    }
    return { paths, uris }
  }

  function collectDropFiles(dt) {
    const files = []
    const seen = new Set()
    const add = file => {
      if (!file) return
      const key = `${file.name || ''}:${file.size || 0}:${file.lastModified || 0}`
      if (seen.has(key)) return
      seen.add(key)
      files.push(file)
    }
    try {
      for (const file of Array.from(dt.files || [])) add(file)
    } catch {
      // ignore
    }
    try {
      if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item && item.kind === 'file' && item.getAsFile) {
            add(item.getAsFile())
          }
        }
      }
    } catch {
      // ignore
    }
    return files
  }

  function uploadDroppedFile(file) {
    const name = file.name || 'attachment'
    if (file.size > MAX_DROP_FILE_BYTES) {
      addSystemNote(`文件 ${name} 超过 5 MB，已忽略。`, 'warn')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      if (comma < 0) {
        addSystemNote(`读取拖入的文件 ${name} 失败。`, 'warn')
        return
      }
      const data = result.slice(comma + 1)
      if (!data && file.size > 0) {
        addSystemNote(`读取拖入的文件 ${name} 失败。`, 'warn')
        return
      }
      post({ type: 'dropUploads', files: [{ name, data }] })
    }
    reader.onerror = () => {
      addSystemNote(`读取拖入的文件 ${name} 失败。`, 'warn')
    }
    reader.readAsDataURL(file)
  }

  function handleAttachmentDrop(event) {
    const dt = event.dataTransfer
    if (!dt) return
    const uris = collectDropUris(dt)
    const fromData = collectDropPathsFromData(dt)
    for (const uri of fromData.uris) {
      if (!uris.includes(uri)) uris.push(uri)
    }
    const files = collectDropFiles(dt)
    const paths = []
    for (const file of files) {
      if (file && typeof file.path === 'string' && file.path) {
        paths.push(file.path)
      }
    }
    for (const value of fromData.paths) {
      if (!paths.includes(value)) paths.push(value)
    }
    if (paths.length > 0 || uris.length > 0) {
      post({ type: 'dropAttachments', paths, uris })
    }
    // A uri-list already identifies the dropped resources (VS Code explorer
    // drags); reading the File objects too would attach them twice.
    if (uris.length > 0) return
    let handled = paths.length > 0
    for (const file of files) {
      if (!file) continue
      if (typeof file.path === 'string' && file.path) continue
      if (mediaTypeForFile(file)) {
        handled = true
        addImageFile(file)
      } else {
        handled = true
        uploadDroppedFile(file)
      }
    }
    if (!handled) {
      let plain = ''
      try {
        plain = dt.getData('text/plain') || ''
      } catch {
        plain = ''
      }
      if (plain) {
        insertDroppedText(plain)
        return
      }
      const types = dropTypes(dt).join(', ') || 'unknown'
      addSystemNote(
        `未能识别拖入的内容（${types}），请改用回形针按钮选择文件。`,
        'warn',
      )
    }
  }

  function insertDroppedText(text) {
    const value = String(text || '')
    if (!value) return
    const current = dom.input.value
    const start =
      dom.input.selectionStart == null ? current.length : dom.input.selectionStart
    const end =
      dom.input.selectionEnd == null ? start : dom.input.selectionEnd
    dom.input.value = current.slice(0, start) + value + current.slice(end)
    const caret = start + value.length
    if (dom.input.setSelectionRange) dom.input.setSelectionRange(caret, caret)
    dom.input.focus()
    autoResize()
    updateSendState()
  }

  function sendCurrentInput() {
    const text = dom.input.value.trim()
    const images = state.images.slice()
    const files = state.files.slice()
    if (!text && images.length === 0 && files.length === 0) return
    if (modelConfigNeedsAttention()) {
      addSystemNote(
        `尚未配置模型凭据。请打开 ${modelConfigSettingsPath()}，在 providers 中填入 authToken 或 apiKey，保存后再发送。`,
        'warn',
      )
      post({ type: 'modelConfigHelp' })
      updateBanner()
      return
    }
    closeSlashMenu()
    dom.input.value = ''
    state.images = []
    state.files = []
    renderAttachments()
    autoResize()
    dom.send.disabled = true
    post({ type: 'send', text, images, files })
    if (state.status === 'working') {
      updateSendState()
    } else {
      setStatus('working')
    }
  }

  dom.input.addEventListener('input', () => {
    autoResize()
    updateSendState()
    updateSlashMenu()
  })

  dom.input.addEventListener('paste', handleImagePaste)

  let internalTextDrag = false
  let dropDepth = 0
  const setDropOverlay = active => {
    if (dom.dropOverlay) dom.dropOverlay.hidden = !active
    if (dom.composer) dom.composer.classList.toggle('drop-target', active)
  }
  document.addEventListener(
    'dragstart',
    () => {
      internalTextDrag = true
    },
    true,
  )
  document.addEventListener(
    'dragend',
    () => {
      internalTextDrag = false
      dropDepth = 0
      setDropOverlay(false)
    },
    true,
  )
  document.addEventListener(
    'dragenter',
    event => {
      if (internalTextDrag || !isAttachmentDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      dropDepth += 1
      setDropOverlay(true)
    },
    true,
  )
  document.addEventListener(
    'dragover',
    event => {
      if (internalTextDrag || !isAttachmentDrag(event)) return
      event.preventDefault()
      // Keep VS Code's webview host from seeing this drag: it would disable
      // the iframe's pointer events mid-drag and swallow the drop.
      event.stopPropagation()
      try {
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      } catch {
        // ignore
      }
    },
    true,
  )
  document.addEventListener(
    'drag',
    event => {
      if (internalTextDrag) return
      event.stopPropagation()
    },
    true,
  )
  document.addEventListener(
    'dragleave',
    event => {
      if (internalTextDrag || dropDepth === 0) return
      if (event.relatedTarget === null) {
        dropDepth = 0
        setDropOverlay(false)
        return
      }
      dropDepth = Math.max(0, dropDepth - 1)
      if (dropDepth === 0) setDropOverlay(false)
    },
    true,
  )
  document.addEventListener(
    'drop',
    event => {
      if (internalTextDrag) return
      const dt = event.dataTransfer
      dropDepth = 0
      setDropOverlay(false)
      if (!isAttachmentDrag(event)) {
        const fileCount =
          dt && dt.files && typeof dt.files.length === 'number'
            ? dt.files.length
            : 0
        const hasUris = dt ? collectDropUris(dt).length > 0 : false
        if (fileCount === 0 && !hasUris) return
      }
      event.preventDefault()
      event.stopPropagation()
      handleAttachmentDrop(event)
    },
    true,
  )
  dom.input.addEventListener('click', updateSlashMenu)
  dom.input.addEventListener('keyup', event => {
    if (
      event.key === 'Escape' ||
      event.key === 'Enter' ||
      event.key === 'Tab'
    ) {
      return
    }
    updateSlashMenu()
  })

  dom.input.addEventListener('keydown', event => {
    if (state.slash.open) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        moveSlashActive(1)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        moveSlashActive(-1)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        if (state.slash.items.length > 0) {
          event.preventDefault()
          selectSlash(state.slash.active)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        closeSlashMenu()
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      sendCurrentInput()
    }
  })

  if (dom.attachments) {
    dom.attachments.addEventListener('click', event => {
      const image = event.target.closest && event.target.closest('img')
      if (image) {
        openImagePreview(image.src, image.alt)
        return
      }
      const button =
        event.target.closest && event.target.closest('.attachment-remove')
      if (!button) return
      const index = Number(button.dataset.index)
      if (!Number.isInteger(index)) return
      if (button.dataset.kind === 'file') {
        state.files.splice(index, 1)
      } else {
        state.images.splice(index, 1)
      }
      renderAttachments()
      updateSendState()
    })
  }

  if (dom.slashMenu) {
    dom.slashMenu.addEventListener('mousedown', event => {
      const item =
        event.target.closest && event.target.closest('.slash-item')
      if (!item) return
      event.preventDefault()
      selectSlash(Number(item.dataset.index))
    })
  }

  document.addEventListener('mousedown', event => {
    if (!state.slash.open) return
    if (event.target === dom.input) return
    if (dom.slashMenu && dom.slashMenu.contains(event.target)) return
    closeSlashMenu()
  })

  if (dom.attach) {
    dom.attach.addEventListener('click', () => {
      post({ type: 'pickAttachments' })
    })
  }

  // Long-press the composer to talk: holding starts recording, releasing
  // transcribes the speech into the input at the caret.
  const VOICE_LONG_PRESS_MS = 500
  const VOICE_CANCEL_MOVE_PX = 8
  const voicePress = {
    timer: null,
    pointerId: null,
    startX: 0,
    startY: 0,
    pressing: false,
    triggered: false,
  }

  function resetVoicePress() {
    if (voicePress.timer) {
      clearTimeout(voicePress.timer)
      voicePress.timer = null
    }
    voicePress.pointerId = null
    voicePress.pressing = false
    voicePress.triggered = false
  }

  function finishVoicePress(event) {
    if (
      event &&
      voicePress.pointerId !== null &&
      event.pointerId !== voicePress.pointerId
    ) {
      return
    }
    const triggered = voicePress.triggered
    resetVoicePress()
    if (!triggered) return
    if (state.voice === 'recording') {
      post({ type: 'voiceStop' })
    } else {
      // voiceStart was just posted; wait for recording to begin, then stop.
      pendingVoiceStop = true
    }
  }

  dom.input.addEventListener('pointerdown', event => {
    if (state.voice !== 'idle') return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    resetVoicePress()
    voicePress.pointerId = event.pointerId
    voicePress.startX = event.clientX
    voicePress.startY = event.clientY
    voicePress.pressing = true
    voicePress.timer = setTimeout(() => {
      voicePress.timer = null
      if (!voicePress.pressing || state.voice !== 'idle') return
      voicePress.triggered = true
      pendingVoiceStop = false
      post({ type: 'voiceStart' })
      updateComposerHint()
    }, VOICE_LONG_PRESS_MS)
  })
  window.addEventListener('pointermove', event => {
    if (!voicePress.pressing || !voicePress.timer) return
    const dx = event.clientX - voicePress.startX
    const dy = event.clientY - voicePress.startY
    if (Math.hypot(dx, dy) > VOICE_CANCEL_MOVE_PX) {
      // The user is selecting text, not holding to talk.
      clearTimeout(voicePress.timer)
      voicePress.timer = null
      voicePress.pressing = false
    }
  })
  window.addEventListener('pointerup', finishVoicePress)
  window.addEventListener('pointercancel', finishVoicePress)
  window.addEventListener('blur', () => finishVoicePress())
  dom.input.addEventListener('contextmenu', event => {
    if (voicePress.triggered || state.voice !== 'idle') {
      event.preventDefault()
    }
  })
  dom.send.addEventListener('click', () => {
    if (dom.send.classList.contains('stop-button')) {
      if (state.stopping) return
      state.stopping = true
      updateSendState()
      post({ type: 'interrupt' })
      dom.hint.textContent = 'Interrupt requested…'
      return
    }
    sendCurrentInput()
  })
  dom.newSession.addEventListener('click', () => {
    post({ type: 'newSession' })
  })
  dom.changesToggle.addEventListener('click', () => {
    if (dom.changes.hidden) return
    state.changesOpen = !state.changesOpen
    dom.changesList.hidden = !state.changesOpen
    dom.changesCaret.textContent = state.changesOpen ? '▾' : '▸'
  })
  dom.changesAcceptAll.addEventListener('click', () => {
    post({ type: 'acceptAllChanges' })
  })
  dom.changesRejectAll.addEventListener('click', () => {
    post({ type: 'rejectAllChanges' })
  })
  dom.history.addEventListener('click', () => {
    post({ type: 'showSessions' })
  })
  dom.deleteSession.addEventListener('click', () => {
    post({ type: 'deleteSessionPicker' })
  })
  dom.openTab.addEventListener('click', () => {
    post({ type: 'openTab' })
  })
  dom.permissionMode.addEventListener('change', () => {
    post({ type: 'setPermissionMode', mode: dom.permissionMode.value })
  })
  dom.modelSelect.addEventListener('change', () => {
    const { providerId, modelId } = parseModelValue(dom.modelSelect.value)
    if (!modelId) return
    post({ type: 'selectModel', providerId, modelId })
  })
  dom.bannerSettings.addEventListener('click', () => {
    if (dom.bannerSettings.dataset.action === 'model') {
      post({ type: 'openModelConfig' })
    } else {
      post({ type: 'openSettings' })
    }
  })
  if (dom.bannerGuide) {
    dom.bannerGuide.addEventListener('click', () => {
      post({ type: 'openModelConfigGuide' })
    })
  }
  bindWelcomeConfigButtons()
  updateWelcomeConfig()

  dom.messages.addEventListener('scroll', () => {
    state.nearBottom = isNearBottom()
  })

  dom.messages.addEventListener('click', event => {
    const anchor =
      event.target.closest && event.target.closest('a[data-href], a[href]')
    if (!anchor) return
    event.preventDefault()
    const url =
      anchor.getAttribute('data-href') || anchor.getAttribute('href') || ''
    if (/^https?:\/\//i.test(url)) {
      post({ type: 'openExternal', url })
      return
    }
    const file = parseFileLink(url)
    if (file) {
      post({ type: 'openFile', path: file.path, line: file.line })
    }
  })

  // The extension owns the conversation transcript; ask it to replay.
  post({ type: 'ready' })
  setStatus('idle')
  autoResize()
})()
