'use strict'

/**
 * First-run model configuration for the VS Code extension.
 *
 * The extension itself has no model settings; it launches the FoolCode CLI,
 * which reads global configuration from `<configHome>/settings.json`
 * (`~/.fool/settings.json` by default) and applies its `env` block to the
 * process environment. When no credentials are configured anywhere, write a
 * sample routing block there and let the caller prompt the user to fill in
 * the token.
 *
 * This module has no dependency on `vscode` so it can be tested headlessly.
 */

const fs = require('node:fs')
const path = require('node:path')

// Sample model routing written to settings.json. The token is a placeholder on
// purpose: the user must replace it.
const MODEL_ENV_TEMPLATE = {
  ANTHROPIC_BASE_URL: 'https://api.minimax.cn/anthropic',
  ANTHROPIC_AUTH_TOKEN: 'REPLACE_WITH_YOUR_TOKEN',
  ANTHROPIC_MODEL: 'MiniMax-M3.1-Flash',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'MiniMax-M3.1-Flash',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'MiniMax-M3',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3.1-Flash',
  // Upper bound on the auto-compact threshold, in tokens. It is a cap
  // (Math.min against the model's own context window), so it never inflates a
  // smaller window — it only stops a 1M+ model from compacting too early.
  FOOL_CODE_AUTO_COMPACT_WINDOW: '1000000',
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
      if (!isPlaceholderToken(value)) return true
    }
  } catch {
    // Missing or unreadable file: no credentials here.
  }
  return false
}

/**
 * Ensure the CLI's global settings file contains a model-config template.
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
  const settingsPath = path.join(configHome, 'settings.json')
  const exists = fs.existsSync(settingsPath)
  let settings = {}

  if (exists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        log(`Model config: ${settingsPath} is not a JSON object; leaving it untouched.`)
        return { settingsPath, needsAttention: false }
      }
      settings = parsed
    } catch (error) {
      log(`Model config: failed to parse ${settingsPath}: ${error.message}`)
      return { settingsPath, needsAttention: false }
    }
  }

  const env =
    settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env)
      ? settings.env
      : {}
  if (!isPlaceholderToken(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY)) {
    return { settingsPath, needsAttention: false }
  }

  if (
    !isPlaceholderToken(
      process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY,
    )
  ) {
    return { settingsPath, needsAttention: false }
  }

  if ((candidateEnvFiles || []).some(envFileHasCredentials)) {
    return { settingsPath, needsAttention: false }
  }

  let changed = false
  if (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)) {
    settings.env = {}
    changed = true
  }
  for (const [key, value] of Object.entries(MODEL_ENV_TEMPLATE)) {
    if (settings.env[key] === undefined || settings.env[key] === '') {
      settings.env[key] = value
      changed = true
    }
  }

  if (!exists || changed) {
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
      log(`Model config template written: ${settingsPath}`)
    } catch (error) {
      log(`Model config: failed to write ${settingsPath}: ${error.message}`)
      return { settingsPath, needsAttention: false }
    }
  }

  return { settingsPath, needsAttention: true, created: !exists }
}

module.exports = {
  MODEL_ENV_TEMPLATE,
  isPlaceholderToken,
  envFileHasCredentials,
  ensureModelSettings,
}
