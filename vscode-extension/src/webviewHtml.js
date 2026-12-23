'use strict'

const crypto = require('node:crypto')
const vscode = require('vscode')

function getChatHtml(webview, extensionUri) {
  const nonce = crypto.randomBytes(16).toString('base64')
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'chat.js'),
  )
  const markedUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'vendor', 'marked.umd.js'),
  )
  const katexScriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'vendor', 'katex', 'katex.min.js'),
  )
  const katexCssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'vendor', 'katex', 'katex.min.css'),
  )
  const styleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'media', 'chat.css'),
  )
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: https:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="${katexCssUri}" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>FoolCode</title>
</head>
<body>
  <div id="app">
    <header id="header">
      <div class="header-main">
        <span class="brand">Chat</span>
        <span id="status-dot" class="dot idle" title="Idle"></span>
        <span id="status-text" class="status-text">Idle</span>
      </div>
      <div class="header-meta">
        <select id="permission-mode" title="FoolCode agent mode">
          <option value="default">FoolCode</option>
          <option value="acceptEdits">FoolCode · Accept edits</option>
          <option value="plan">FoolCode · Plan</option>
          <option value="bypassPermissions">FoolCode · Bypass</option>
        </select>
        <select id="model-select" title="模型与供应商"></select>
        <span id="session-badge" class="badge muted" hidden></span>
        <span id="cwd-badge" class="badge muted" hidden></span>
      </div>
      <div class="header-actions">
        <button id="history" class="icon-button" title="Resume a previous session">⟲</button>
        <button id="delete-session" class="icon-button" title="Delete saved sessions">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 5h10"></path>
            <path d="M6 5V3.5h4V5"></path>
            <path d="M5 5l.5 8h5l.5-8"></path>
          </svg>
        </button>
        <button id="open-tab" class="icon-button" title="Open in editor tab">⧉</button>
        <button id="new-session" class="icon-button" title="New session">＋</button>
      </div>
    </header>

    <div id="banner" class="banner" hidden>
      <span id="banner-text"></span>
      <span class="banner-actions">
        <button id="banner-settings" class="link-button">Settings</button>
        <button id="banner-guide" class="link-button" hidden>配置说明</button>
      </span>
    </div>

    <main id="messages" tabindex="0">
      <div id="welcome" class="welcome">
        <div class="welcome-title">FoolCode</div>
        <div class="welcome-sub">Chat with the agent. Every tool call and permission prompt appears inline.</div>
        <div class="welcome-hints">
          <code>Enter</code> send · <code>Shift+Enter</code> newline · <code>Stop</code> interrupts the current turn
        </div>
        <div id="welcome-config" class="welcome-config" hidden>
          <div class="welcome-config-title">模型配置需要处理</div>
          <div class="welcome-config-sub">FoolCode 还没有可用的模型配置，或配置有误。</div>
          <ol class="welcome-config-steps">
            <li>打开配置文件 <code id="welcome-config-path">~/.fool/settings.json</code>，确认 JSON 格式正确</li>
            <li>在 <code>providers</code> 中填好 <code>id</code>、<code>models</code>，并把 <code>authToken</code> 的占位值换成你的 API 令牌（或填写 <code>apiKey</code>）</li>
            <li>保存后点击右上角 <code>＋</code> 新建会话，即可开始对话</li>
          </ol>
          <div class="welcome-config-actions">
            <button id="welcome-open-config" class="link-button">打开 settings.json</button>
            <button id="welcome-config-guide" class="link-button">查看完整配置说明</button>
          </div>
        </div>
      </div>
    </main>

    <div id="permissions"></div>

    <footer id="composer">
      <div id="slash-menu" class="slash-menu" hidden></div>
      <div id="changes" class="changes" hidden>
        <div class="changes-head">
          <button id="changes-toggle" class="changes-toggle" type="button" title="Files changed in this conversation (line counts estimated from edit inputs)">
            <span id="changes-caret" class="changes-caret">▸</span>
            <span id="changes-summary" class="changes-summary"></span>
          </button>
          <div class="changes-actions">
            <button id="changes-accept-all" class="changes-action changes-accept" type="button" title="Accept all changes">Accept all</button>
            <button id="changes-reject-all" class="changes-action changes-reject" type="button" title="Reject all changes">Reject all</button>
          </div>
        </div>
        <div id="changes-list" class="changes-list" hidden></div>
      </div>
      <div id="queue" class="queue" hidden></div>
      <div id="attachments" class="attachments" hidden></div>
      <textarea
        id="input"
        rows="1"
        placeholder="Ask FoolCode to inspect, change, or run something…"
        spellcheck="false"
      ></textarea>
      <div class="composer-actions">
        <button id="attach" class="icon-button attach-button" type="button" title="添加附件" aria-label="添加附件">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.5 4.5 5.6 9.4a1.6 1.6 0 0 0 2.3 2.3l4.9-4.9a2.9 2.9 0 0 0-4.1-4.1L3.4 7.7a4.2 4.2 0 0 0 5.9 5.9l4.2-4.2"></path>
          </svg>
        </button>
        <button id="voice" class="icon-button voice-button" type="button" title="语音输入" aria-label="语音输入">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
            <rect x="5.5" y="1.5" width="5" height="8" rx="2.5"></rect>
            <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0"></path>
            <path d="M8 12v2.5"></path>
            <path d="M5.5 14.5h5"></path>
          </svg>
        </button>
        <button id="stop" class="stop-button" hidden>Stop</button>
        <button id="send" class="send-button" disabled>Send</button>
      </div>
      <div id="composer-hint" class="composer-hint"></div>
    </footer>
    <div id="drop-overlay" class="drop-overlay" hidden>
      <span>松开以添加附件</span>
    </div>
  </div>
  <script nonce="${nonce}" src="${katexScriptUri}"></script>
  <script nonce="${nonce}" src="${markedUri}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
}

module.exports = { getChatHtml }
