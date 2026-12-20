'use strict'

/**
 * First-run model configuration for the VS Code extension.
 *
 * Model routing lives in the `providers` list of the CLI's settings file
 * (`<configHome>/settings.json`, `~/.fool/settings.json` by default). When no
 * credential is configured anywhere, this module writes one sample provider
 * and lets the caller prompt the user to fill in the token.
 *
 * The legacy `env` block is still read by the CLI, but the extension treats a
 * routing-only `env` block as an implicit provider (see providers.js), so the
 * user only has one place to think about.
 *
 * This module has no dependency on `vscode` so it can be tested headlessly.
 */

const fs = require('node:fs')
const path = require('node:path')

// Sample provider written to settings.json. The token is a placeholder on
// purpose: the user must replace it.
const PROVIDER_TEMPLATE = {
  id: 'minimax',
  label: 'MiniMax',
  baseUrl: 'https://api.minimax.cn/anthropic',
  authToken: 'REPLACE_WITH_YOUR_TOKEN',
  models: [
    { id: 'MiniMax-M3.1-Flash', label: 'M3.1 Flash' },
    { id: 'MiniMax-M3', label: 'M3' },
  ],
  defaultModel: 'MiniMax-M3.1-Flash',
  smallFastModel: 'MiniMax-M3.1-Flash',
  // Upper bound on the auto-compact threshold, in tokens. It is a cap
  // (Math.min against the model's own context window), so it never inflates a
  // smaller window — it only stops a 1M+ model from compacting too early.
  env: { FOOL_CODE_AUTO_COMPACT_WINDOW: '1000000' },
}

function isPlaceholderToken(value) {
  if (typeof value !== 'string') return true
  const text = value.trim()
  return (
    text === '' ||
    text === 'your-token-here' ||
    text === 'REPLACE_WITH_YOUR_TOKEN' ||
    /^<.+>$/.test(text)
  )
}

/**
 * Replace `${env:NAME}` references using `env`. An unknown variable resolves
 * to an empty string, which then counts as a missing credential.
 */
function resolveEnvRefs(value, env = process.env) {
  if (typeof value !== 'string') return ''
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    return typeof found === 'string' ? found : ''
  })
}

function hasUsableToken(value, env = process.env) {
  return !isPlaceholderToken(resolveEnvRefs(value, env))
}

function providerHasCredentials(provider, env = process.env) {
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    return false
  }
  // Check both fields independently: the template ships an `authToken`
  // placeholder, so someone filling only `apiKey` must not be mistaken for an
  // unconfigured provider (and vice versa).
  for (const value of [
    provider.authToken,
    provider.auth_token,
    provider.apiKey,
    provider.api_key,
  ]) {
    if (hasUsableToken(value, env)) return true
  }
  return false
}

/**
 * The CLI ignores a provider without an id or at least one model, so it cannot
 * be used even when it carries a valid token.
 */
function providerIsUsable(provider, env = process.env) {
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    return false
  }
  if (!String(provider.id || '').trim()) return false
  const models = Array.isArray(provider.models) ? provider.models : []
  const hasModel = models.some(entry => {
    if (typeof entry === 'string') return entry.trim().length > 0
    if (!entry || typeof entry !== 'object') return false
    return String(entry.id || entry.value || '').trim().length > 0
  })
  return hasModel && providerHasCredentials(provider, env)
}

/** True when an `env`-shaped object carries a non-placeholder credential. */
function envHasCredentials(env, sourceEnv = process.env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false
  for (const key of [
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'FOOL_ANTHROPIC_AUTH_TOKEN',
    'FOOL_ANTHROPIC_API_KEY',
  ]) {
    if (hasUsableToken(env[key], sourceEnv)) return true
  }
  return false
}

/** True when a .env file sets a non-placeholder auth token or API key. */
function envFileHasCredentials(filePath) {
  try {
    for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim()
      const match = line.match(
        /^(?:export\s+)?(?:FOOL_)?ANTHROPIC_(?:AUTH_TOKEN|API_KEY)\s*=\s*(.*)$/,
      )
      if (!match) continue
      const value = match[1].trim().replace(/^(['"])(.*)\1$/, '$2')
      if (hasUsableToken(value)) return true
    }
  } catch {
    // Missing or unreadable file: no credentials here.
  }
  return false
}

function findActiveProvider(settings, providers) {
  const wanted = String(
    settings && typeof settings.provider === 'string' ? settings.provider : '',
  )
    .trim()
    .toLowerCase()
  const usable = providers.filter(
    provider => provider && typeof provider === 'object' && !Array.isArray(provider),
  )
  if (wanted) {
    const match = usable.find(
      provider => String(provider.id || '').trim().toLowerCase() === wanted,
    )
    if (match) return match
  }
  return usable[0]
}

/**
 * Read the model configuration without modifying anything.
 *
 * `needsAttention` is true when no usable credential exists anywhere the
 * extension/CLI looks (settings providers, legacy env block, process
 * environment, candidate `.env` files). `reason` distinguishes a missing
 * provider list (template not written yet) from providers whose credential is
 * still a placeholder.
 *
 * Invalid settings files are reported as `reason: 'invalid-settings'` with
 * `needsAttention: false`, matching `ensureModelSettings`: we never risk
 * overwriting a file we cannot parse.
 */
function inspectModelSettings(configHome, candidateEnvFiles = []) {
  const settingsPath = path.join(configHome, 'settings.json')
  const exists = fs.existsSync(settingsPath)
  let settings = {}

  if (exists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          settingsPath,
          exists,
          providers: [],
          needsAttention: false,
          reason: 'invalid-settings',
          error: `${settingsPath} is not a JSON object; leaving it untouched.`,
        }
      }
      settings = parsed
    } catch (error) {
      return {
        settingsPath,
        exists,
        providers: [],
        needsAttention: false,
        reason: 'invalid-settings',
        error: `failed to parse ${settingsPath}: ${error.message}`,
      }
    }
  }

  const providers = Array.isArray(settings.providers) ? settings.providers : []
  const base = { settingsPath, exists, providers, settings }

  if (providers.some(provider => providerIsUsable(provider))) {
    return { ...base, needsAttention: false, reason: 'providers' }
  }

  // A routing-only `env` block (a legacy setup) is shown as an implicit
  // provider; it is still a configured credential source.
  if (envHasCredentials(settings.env)) {
    return { ...base, needsAttention: false, reason: 'settings-env' }
  }

  if (envHasCredentials(process.env)) {
    return { ...base, needsAttention: false, reason: 'process-env' }
  }

  if ((candidateEnvFiles || []).some(envFileHasCredentials)) {
    return { ...base, needsAttention: false, reason: 'env-file' }
  }

  const hasCredentialsButNoModels = providers.some(
    provider =>
      providerHasCredentials(provider) &&
      !providerIsUsable(provider),
  )
  const reason =
    providers.length === 0
      ? 'missing-providers'
      : hasCredentialsButNoModels
        ? 'invalid-providers'
        : 'missing-credentials'
  const activeProvider = findActiveProvider(settings, providers)
  return {
    ...base,
    needsAttention: true,
    reason,
    activeProviderId: activeProvider ? String(activeProvider.id || '') : '',
    activeProviderLabel: activeProvider
      ? String(activeProvider.label || activeProvider.id || '')
      : '',
  }
}

/**
 * Ensure the CLI's global settings file contains a provider template.
 *
 * @param {string} configHome Directory holding settings.json (usually ~/.fool).
 * @param {string[]} candidateEnvFiles .env files the extension would load.
 * @param {(message: string) => void} [log] Diagnostic sink (output channel).
 * @returns {{settingsPath: string, needsAttention: boolean, created?: boolean}}
 *   needsAttention is true when the user still has to replace the placeholder
 *   token. It is false when credentials already exist or the file could not be
 *   read/written (leaving existing configuration untouched).
 */
function ensureModelSettings(configHome, candidateEnvFiles, log = () => {}) {
  const status = inspectModelSettings(configHome, candidateEnvFiles)
  const settingsPath = status.settingsPath

  if (status.reason === 'invalid-settings') {
    log(`Model config: ${status.error}`)
    return { settingsPath, needsAttention: false }
  }

  if (!status.needsAttention) {
    return { settingsPath, needsAttention: false }
  }

  // A provider list exists but none carries a usable credential: do not touch
  // it, just ask the user to fill one in.
  if (status.providers.length > 0) {
    return { settingsPath, needsAttention: true, created: false }
  }

  const settings = { ...(status.settings || {}) }
  settings.providers = [JSON.parse(JSON.stringify(PROVIDER_TEMPLATE))]
  try {
    fs.mkdirSync(configHome, { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(settings, null, 2) + '\n',
      { encoding: 'utf8', mode: 0o600 },
    )
    try {
      fs.chmodSync(settingsPath, 0o600)
    } catch {
      // Best effort on filesystems without POSIX permissions.
    }
    log(`Model provider template written: ${settingsPath}`)
  } catch (error) {
    log(`Model config: failed to write ${settingsPath}: ${error.message}`)
    return { settingsPath, needsAttention: false }
  }

  return { settingsPath, needsAttention: true, created: !status.exists }
}

/**
 * Wording for the first-run warning notification. `detail` is shown in a
 * modal dialog; `message` also works as a plain notification headline.
 */
function buildModelConfigPrompt(options = {}) {
  const settingsPath = options.settingsPath || '~/.fool/settings.json'
  const created = Boolean(options.created)
  const reason = options.reason || ''
  const label = options.providerLabel
    ? `「${options.providerLabel}」`
    : '模型供应商'
  if (reason === 'invalid-settings') {
    return {
      message: `FoolCode 的模型配置文件无法解析：${settingsPath}`,
      detail: [
        `1. 打开配置文件：${settingsPath}`,
        '2. 修复 JSON 语法错误（检查多余的逗号、引号或括号）',
        '3. 确认顶层是对象，providers 是数组；保存后点击右上角 ＋ 新建会话再试',
        '完整配置示例见「查看配置说明」。',
      ].join('\n'),
    }
  }
  if (reason === 'invalid-providers') {
    return {
      message: `FoolCode 的模型供应商配置不完整：${settingsPath}`,
      detail: [
        `1. 打开配置文件：${settingsPath}`,
        '2. 每个 providers 条目都需要 id、至少一个 models，以及 authToken 或 apiKey',
        '3. 修正后保存文件，点击右上角 ＋ 新建会话再试',
        '完整配置示例见「查看配置说明」。',
      ].join('\n'),
    }
  }
  const message = created
    ? `FoolCode 还没有配置模型。已在 ${settingsPath} 生成一个${label}配置模板。`
    : 'FoolCode 还没有可用的模型凭据。'
  const detail = [
    `1. 打开配置文件：${settingsPath}`,
    created
      ? '2. 在 providers 中把 authToken 的占位值 REPLACE_WITH_YOUR_TOKEN 替换成你的 API 令牌（也可改用 apiKey 字段）'
      : '2. 在 providers 中填好 authToken 或 apiKey（当前是占位值或缺失）',
    '3. 保存文件后回到聊天面板，点击右上角 ＋ 新建会话即可开始对话',
    '如需接入其它厂商，请同时修改 baseUrl 和 models；完整说明见「查看配置说明」。',
  ].join('\n')
  return { message, detail }
}

/** Full markdown configuration guide opened from the panel/notification. */
function buildModelConfigGuide(options = {}) {
  const settingsPath = options.settingsPath || '~/.fool/settings.json'
  const providerLabel = options.providerLabel || '当前供应商（默认模板为 MiniMax）'
  return [
    '# FoolCode 模型配置指南',
    '',
    'FoolCode 需要配置一个模型供应商的凭据，才能发送消息并收到回复。',
    '',
    '## 配置步骤',
    '',
    `1. 打开配置文件：\`${settingsPath}\``,
    '   （首次启动时扩展已自动生成配置模板；已有配置不会被覆盖。）',
    `2. 在 \`providers\` 数组中找到${providerLabel}，把 \`authToken\` 的占位值`,
    '   `REPLACE_WITH_YOUR_TOKEN` 替换为你的 API 令牌。',
    '   - 如果供应商使用 `x-api-key` 鉴权，可以改用 `apiKey` 字段。',
    '   - `baseUrl` 必须是 Anthropic 兼容端点；换成其它厂商时同时修改 `baseUrl` 和 `models`。',
    '3. 保存文件，然后回到聊天面板，点击右上角的 ＋ 新建会话',
    '   （或执行命令 `FoolCode: New Session`）即可开始对话。',
    '',
    '## 配置示例',
    '',
    '```json',
    '{',
    '  "providers": [',
    '    {',
    '      "id": "minimax",',
    '      "label": "MiniMax",',
    '      "baseUrl": "https://api.minimax.cn/anthropic",',
    '      "authToken": "你的 API 令牌",',
    '      "models": [',
    '        { "id": "MiniMax-M3.1-Flash", "label": "M3.1 Flash" },',
    '        { "id": "MiniMax-M3", "label": "M3" }',
    '      ],',
    '      "defaultModel": "MiniMax-M3.1-Flash",',
    '      "smallFastModel": "MiniMax-M3.1-Flash"',
    '    }',
    '  ]',
    '}',
    '```',
    '',
    '## 其它凭据来源',
    '',
    '- 旧的 `env` 块：在同一个文件写入 `"env": { "ANTHROPIC_AUTH_TOKEN": "…" }`。',
    '- `.env` 文件：写入 `ANTHROPIC_AUTH_TOKEN=…`，并用设置项 `foolcode.envFile` 指定路径。',
    '- 环境变量：`ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY`。',
    '',
    '保存后如果聊天面板仍提示未配置，请重新打开聊天面板或重载窗口。',
    '',
  ].join('\n')
}

module.exports = {
  PROVIDER_TEMPLATE,
  isPlaceholderToken,
  resolveEnvRefs,
  providerHasCredentials,
  providerIsUsable,
  envHasCredentials,
  envFileHasCredentials,
  inspectModelSettings,
  ensureModelSettings,
  buildModelConfigPrompt,
  buildModelConfigGuide,
}
