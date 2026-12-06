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

function providerHasCredentials(provider) {
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    return false
  }
  if (
    !isPlaceholderToken(
      provider.authToken || provider.auth_token || provider.apiKey || provider.api_key,
    )
  ) {
    return true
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
      if (!isPlaceholderToken(value)) return true
    }
  } catch {
    // Missing or unreadable file: no credentials here.
  }
  return false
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

  const providers = Array.isArray(settings.providers) ? settings.providers : []
  if (providers.some(providerHasCredentials)) {
    return { settingsPath, needsAttention: false }
  }

  // A routing-only `env` block (a legacy setup) is shown as an implicit
  // provider; it is still a configured credential source.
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

  // A provider list exists but none carries a usable credential: do not touch
  // it, just ask the user to fill one in.
  if (providers.length > 0) {
    return { settingsPath, needsAttention: true, created: false }
  }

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

  return { settingsPath, needsAttention: true, created: !exists }
}

module.exports = {
  PROVIDER_TEMPLATE,
  isPlaceholderToken,
  providerHasCredentials,
  envFileHasCredentials,
  ensureModelSettings,
}
