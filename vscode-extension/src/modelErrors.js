'use strict'

/**
 * Recognize model configuration failures coming back from the CLI/API so the
 * extension can point the user at settings.json instead of only showing a raw
 * provider error. Headless (no vscode dependency) for testing.
 */

function textOf(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n')
  if (value && typeof value === 'object') return textOf(value.text || '')
  return ''
}

/**
 * Flatten the error information on a stream-json assistant message or result
 * message into one string for classification.
 */
function collectCliErrorText(message) {
  if (!message || typeof message !== 'object') return ''
  const parts = []
  const inner = message.message && typeof message.message === 'object' ? message.message : {}
  if (message.is_error) parts.push('is_error')
  if (inner.error) parts.push(String(inner.error))
  if (inner.errorDetails) parts.push(String(inner.errorDetails))
  // The SDK assistant event carries `error` at the top level and keeps the
  // human-readable API error text inside message.content, so include the
  // content whenever it is present (callers only classify API error events).
  const contentText = textOf(inner.content || message.content)
  if (contentText) parts.push(contentText)
  if (message.error) parts.push(String(message.error))
  if (message.result) parts.push(String(message.result))
  if (Array.isArray(message.errors)) {
    for (const error of message.errors) parts.push(String(error))
  }
  if (message.subtype && message.subtype !== 'success') {
    parts.push(String(message.subtype))
  }
  return parts.filter(Boolean).join('\n')
}

function matches(text, patterns) {
  return patterns.some(pattern =>
    pattern instanceof RegExp ? pattern.test(text) : text.includes(pattern),
  )
}

const AUTH_ERROR_MARKERS = [
  'invalid api key',
  'invalid_api_key',
  'incorrect api key',
  'invalid x-api-key',
  'authentication_failed',
  'authentication failed',
  'failed to authenticate',
  'authentication error',
  'unauthorized',
  'please run /login',
  'not logged in',
  'token revoked',
  'oauth token has been revoked',
  'invalid bearer token',
  'api key not valid',
  'api key is invalid',
  'invalid access token',
  /\b401\b/,
  /\b403\b.*(forbidden|unauthorized|denied|permission|access)/,
]

const MODEL_ERROR_MARKERS = [
  'not available on your',
  'selected model',
  'model_not_found',
  'no such model',
  'unsupported model',
  'invalid model',
  'model does not exist',
  'model is not available',
  'model not found',
  'model not exist',
  /\bmodel\b[^\n]{0,80}\b(not found|not exist|does not exist|not available|unsupported|invalid|does not support|no access)\b/,
  /\b404\b/,
]

const ENDPOINT_ERROR_MARKERS = [
  'econnrefused',
  'enotfound',
  'econnreset',
  'etimedout',
  'getaddrinfo',
  'fetch failed',
  'apiconnectionerror',
  'connection error',
  'socket hang up',
  'network error',
  'self-signed certificate',
  'unable to verify the first certificate',
  'certificate has expired',
  'invalid url',
  'invalid baseurl',
  'invalid base url',
  'baseurl',
  'base url',
]

/**
 * Classify an API/CLI error as a model configuration problem.
 *
 * @returns {{kind: 'auth' | 'model' | 'endpoint', title: string} | null}
 */
function classifyModelError(input) {
  const text = String(textOf(input) || '').toLowerCase()
  if (!text) return null
  if (matches(text, AUTH_ERROR_MARKERS)) {
    return { kind: 'auth', title: '模型鉴权失败' }
  }
  if (matches(text, MODEL_ERROR_MARKERS)) {
    return { kind: 'model', title: '模型不可用' }
  }
  if (matches(text, ENDPOINT_ERROR_MARKERS)) {
    return { kind: 'endpoint', title: '无法连接模型接口' }
  }
  return null
}

/**
 * Build a short notice + detailed steps for a classified model error.
 */
function buildModelErrorGuidance(problem, options = {}) {
  const settingsPath = options.settingsPath || '~/.fool/settings.json'
  const providerLabel = options.providerLabel
    ? `「${options.providerLabel}」`
    : '当前供应商'
  const kind = problem && problem.kind
  if (kind === 'auth') {
    return {
      message: `模型鉴权失败：请检查 ${settingsPath} 中${providerLabel}的凭据。`,
      detail: [
        `1. 打开配置文件：${settingsPath}`,
        `2. 检查 providers 中${providerLabel}的 authToken 或 apiKey 是否正确、未过期（两者只需填一个）`,
        '3. 确认该令牌与 baseUrl 对应同一家供应商；切换供应商时要一起修改 baseUrl 和 models',
        '4. 保存文件后回到聊天面板，点击右上角 ＋ 新建会话再试',
      ].join('\n'),
    }
  }
  if (kind === 'model') {
    return {
      message: `模型不可用：请检查 ${settingsPath} 中${providerLabel}的模型配置。`,
      detail: [
        `1. 打开配置文件：${settingsPath}`,
        `2. 检查 providers 中${providerLabel}的 models / defaultModel 是否是该供应商支持的模型 ID`,
        '3. 确认 baseUrl 指向的供应商确实提供该模型，且令牌有访问权限',
        '4. 也可以在聊天面板顶部的模型下拉框里换一个模型；修改后保存并新建会话再试',
      ].join('\n'),
    }
  }
  if (kind === 'endpoint') {
    return {
      message: `无法连接模型接口：请检查 ${settingsPath} 中${providerLabel}的 baseUrl。`,
      detail: [
        `1. 打开配置文件：${settingsPath}`,
        `2. 检查 providers 中${providerLabel}的 baseUrl 是否是正确、可访问的 Anthropic 兼容端点`,
        '3. 检查本机网络、代理、VPN 或企业证书设置，确认能访问该地址',
        '4. 修改后保存文件，点击右上角 ＋ 新建会话再试',
      ].join('\n'),
    }
  }
  return {
    message: `模型请求失败：请检查 ${settingsPath} 中的模型配置。`,
    detail: '请确认 providers 中的 baseUrl、authToken/apiKey 和 models 配置正确，保存后新建会话再试。',
  }
}

module.exports = {
  collectCliErrorText,
  classifyModelError,
  buildModelErrorGuidance,
}
