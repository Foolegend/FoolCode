'use strict'

/**
 * Model providers for the VS Code extension.
 *
 * A provider bundles the routing details the CLI needs (endpoint, credential,
 * model ids) so the user can switch between vendors from the chat header.
 * Every vendor that exposes an Anthropic-compatible endpoint (MiniMax,
 * DeepSeek, a local gateway, ...) works the same way: set the base URL, the
 * credential and the model ids.
 *
 * Everything lives in the CLI's own settings file, `<configHome>/settings.json`:
 *
 *   {
 *     "env":       { "ANTHROPIC_BASE_URL": ..., ... },   // the default routing
 *     "providers": [ { "id": "deepseek", "models": [...] } ]
 *   }
 *
 * The CLI resolves the active provider itself (see
 * `src/utils/model/configuredProviders.ts`), so the extension no longer builds
 * `ANTHROPIC_*` env or passes `--model`: it writes `provider` / `model` into
 * the same settings file and restarts the CLI. A terminal `FoolCode` run reads the
 * same keys, which is what keeps the two entry points on one code path.
 *
 * This module has no dependency on `vscode` so it can be tested headlessly.
 */

const fs = require('node:fs')
const path = require('node:path')

const { parseDotEnv } = require('./foolcodeSession')

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]*$/
// Id of the provider synthesized from the legacy `env` routing. Only used when
// the settings file has no `providers` list, so it cannot collide with a
// provider the user wrote by hand.
const SYNTHETIC_PROVIDER_ID = 'default'
const DEFAULT_PROVIDER_LABEL = '默认配置'
const ROUTING_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
]

function normalizeProviderId(value) {
  const id = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return PROVIDER_ID_RE.test(id) ? id : ''
}

/**
 * Replace `${env:NAME}` references with the matching environment variable.
 * An unknown variable resolves to an empty string so a half-configured
 * provider never ships a literal `${env:...}` to the CLI.
 */
function expandEnvRefs(value, env = process.env) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    const found = env[name]
    return typeof found === 'string' ? found : ''
  })
}

function normalizeModels(raw) {
  const list = Array.isArray(raw) ? raw : []
  const models = []
  const seen = new Set()
  for (const entry of list) {
    let id = ''
    let label = ''
    if (typeof entry === 'string') {
      id = entry.trim()
      label = id
    } else if (entry && typeof entry === 'object') {
      id = String(entry.id || entry.value || '').trim()
      label = String(entry.label || entry.name || '').trim() || id
    }
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({ id, label })
  }
  return models
}

/**
 * Turn one raw provider entry into the shape the extension works with.
 * Returns undefined when the entry is unusable (no id, or no models).
 */
function normalizeProvider(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const id = normalizeProviderId(raw.id)
  if (!id) return undefined

  const models = normalizeModels(raw.models)
  if (models.length === 0) return undefined

  const apiKey = String(raw.apiKey || raw.api_key || '').trim()
  const authToken = String(raw.authToken || raw.auth_token || '').trim()
  const baseUrl = String(raw.baseUrl || raw.base_url || '').trim()

  let env = {}
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    for (const [key, value] of Object.entries(raw.env)) {
      if (typeof key !== 'string' || !key.trim()) continue
      if (typeof value !== 'string' && typeof value !== 'number') continue
      env[key.trim()] = String(value)
    }
  }

  const defaultModel = String(raw.defaultModel || raw.default_model || '').trim()
  const smallFastModel = String(
    raw.smallFastModel || raw.small_fast_model || '',
  ).trim()

  return {
    id,
    label: String(raw.label || raw.name || '').trim() || id,
    baseUrl,
    apiKey,
    authToken,
    models,
    defaultModel:
      defaultModel && models.some(model => model.id === defaultModel)
        ? defaultModel
        : models[0].id,
    smallFastModel,
    env,
  }
}

function readSettingsProviders(configHome) {
  const settingsPath = path.join(configHome, 'settings.json')
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  } catch {
    return { providers: [], error: null, filePath: settingsPath }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      providers: [],
      error: `${settingsPath} is not a JSON object.`,
      filePath: settingsPath,
    }
  }
  return {
    providers: Array.isArray(parsed.providers) ? parsed.providers : [],
    error: null,
    filePath: settingsPath,
  }
}

/**
 * Load every provider configured under the top-level `providers` key of
 * `<configHome>/settings.json`.
 *
 * @param {{configHome: string, env?: object, log?: (message: string) => void}} options
 * @returns {{providers: object[], filePath: string, error: string | null}}
 */
function loadProviders(options = {}) {
  const configHome = options.configHome
  const env = options.env || process.env
  const log = options.log || (() => {})
  const file = configHome
    ? readSettingsProviders(configHome)
    : { providers: [], error: null, filePath: '' }
  if (file.error) log(`Model providers: ${file.error}`)

  const providers = []
  const seen = new Set()
  for (const raw of file.providers) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      log('Ignored an unusable provider entry in settings.json.')
      continue
    }
    const provider = normalizeProvider(expandRefs(raw, env))
    if (!provider) {
      log('Ignored a provider entry in settings.json without an id or models.')
      continue
    }
    if (seen.has(provider.id)) {
      log(`Duplicate model provider "${provider.id}"; keeping the first one.`)
      continue
    }
    seen.add(provider.id)
    providers.push(provider)
  }

  return { providers, filePath: file.filePath, error: file.error }
}

/** Expand `${env:...}` references inside every string field of a provider. */
function expandRefs(raw, env) {
  if (!raw || typeof raw !== 'object') return raw
  const out = { ...raw }
  for (const key of ['id', 'label', 'name', 'baseUrl', 'base_url', 'apiKey', 'api_key', 'authToken', 'auth_token', 'defaultModel', 'default_model', 'smallFastModel', 'small_fast_model']) {
    if (typeof out[key] === 'string') out[key] = expandEnvRefs(out[key], env)
  }
  if (Array.isArray(out.models)) {
    out.models = out.models.map(entry => {
      if (typeof entry === 'string') return expandEnvRefs(entry, env)
      if (!entry || typeof entry !== 'object') return entry
      const copy = { ...entry }
      for (const key of ['id', 'value', 'label', 'name']) {
        if (typeof copy[key] === 'string') copy[key] = expandEnvRefs(copy[key], env)
      }
      return copy
    })
  }
  if (out.env && typeof out.env === 'object') {
    const envCopy = {}
    for (const [key, value] of Object.entries(out.env)) {
      envCopy[key] =
        typeof value === 'string' ? expandEnvRefs(value, env) : value
    }
    out.env = envCopy
  }
  return out
}

/**
 * Read the selection the CLI and the extension share.
 *
 * `settings.json` holds `provider` (active provider id) and `model` (model
 * override). The CLI applies them itself; the extension only reads them to
 * render the picker and to know what is active.
 */
function readSelection(configHome) {
  const settingsPath = path.join(configHome, 'settings.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        providerId: normalizeProviderId(parsed.provider),
        modelId: String(parsed.model || '').trim(),
      }
    }
  } catch {
    // No readable settings file.
  }
  return { providerId: '', modelId: '' }
}

/**
 * Persist the selection for both the extension and a terminal run.
 *
 * Only `provider` and `model` are touched; every other key in settings.json
 * is preserved. The write is atomic so a crash cannot truncate the file.
 */
function updateSelection(configHome, selection) {
  const settingsPath = path.join(configHome, 'settings.json')
  let settings = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed
    }
  } catch {
    // Missing or unreadable: start from an empty object.
  }

  const providerId = normalizeProviderId(selection && selection.providerId)
  const modelId = String((selection && selection.modelId) || '').trim()

  // Skip the write when nothing changed: every write makes the running CLI
  // reload its settings.
  const currentProvider = normalizeProviderId(settings.provider)
  const currentModel = String(settings.model || '').trim()
  if (
    currentProvider === providerId &&
    currentModel === modelId &&
    ('provider' in settings) === Boolean(providerId) &&
    ('model' in settings) === Boolean(modelId) &&
    fs.existsSync(settingsPath)
  ) {
    return { providerId, modelId }
  }

  if (providerId) settings.provider = providerId
  else delete settings.provider
  if (modelId) settings.model = modelId
  else delete settings.model

  fs.mkdirSync(configHome, { recursive: true })
  const tempPath = `${settingsPath}.tmp`
  fs.writeFileSync(tempPath, JSON.stringify(settings, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  })
  fs.renameSync(tempPath, settingsPath)
  try {
    fs.chmodSync(settingsPath, 0o600)
  } catch {
    // Best effort on filesystems without POSIX permissions.
  }
  return { providerId, modelId }
}

/**
 * The routing the CLI currently resolves on its own.
 *
 * The CLI applies `~/.fool/settings.json` on top of the environment the
 * extension hands it, so the settings file wins over the `.env` file, which
 * wins over the process environment.
 */
function resolveCurrentRouting(options = {}) {
  const env = { ...process.env }
  if (options.envFile) {
    try {
      const fileEnv = parseDotEnv(fs.readFileSync(options.envFile, 'utf8'))
      // The CLI's preload maps `FOOL_ANTHROPIC_*` onto `ANTHROPIC_*`; mirror
      // that here so an env file using the namespaced keys is understood.
      for (const key of ROUTING_ENV_KEYS) {
        if (fileEnv[`FOOL_${key}`] !== undefined) {
          fileEnv[key] = fileEnv[`FOOL_${key}`]
        }
      }
      Object.assign(env, fileEnv)
    } catch {
      // No readable env file: the process environment is all we have.
    }
  }
  if (options.configHome) {
    try {
      const settings = JSON.parse(
        fs.readFileSync(path.join(options.configHome, 'settings.json'), 'utf8'),
      )
      if (settings && typeof settings.env === 'object' && !Array.isArray(settings.env)) {
        Object.assign(env, settings.env)
      }
    } catch {
      // No readable settings file.
    }
  }
  const pick = key => String(env[key] || '').trim()
  return {
    baseUrl: pick('ANTHROPIC_BASE_URL'),
    model: pick('ANTHROPIC_MODEL'),
    apiKey: pick('ANTHROPIC_API_KEY'),
    authToken: pick('ANTHROPIC_AUTH_TOKEN'),
    sonnetModel: pick('ANTHROPIC_DEFAULT_SONNET_MODEL'),
    opusModel: pick('ANTHROPIC_DEFAULT_OPUS_MODEL'),
    haikuModel: pick('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
    smallFastModel: pick('ANTHROPIC_SMALL_FAST_MODEL'),
  }
}

/**
 * Turn a routing configuration (the legacy `env` block, a `.env` file, or the
 * process environment) into a provider, so the picker has one uniform model:
 * everything the extension runs is a provider.
 *
 * Returns undefined when there is no routing at all.
 */
function providerFromEnv(routing, options = {}) {
  if (!routing) return undefined
  const ids = []
  for (const id of [
    routing.model,
    routing.opusModel,
    routing.sonnetModel,
    routing.haikuModel,
    routing.smallFastModel,
  ]) {
    if (id && !ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) return undefined

  return {
    id: SYNTHETIC_PROVIDER_ID,
    label: options.label || DEFAULT_PROVIDER_LABEL,
    baseUrl: routing.baseUrl || '',
    apiKey: routing.apiKey || '',
    authToken: routing.authToken || '',
    models: ids.map(id => ({ id, label: id })),
    defaultModel: routing.model || ids[0],
    smallFastModel: routing.haikuModel || routing.smallFastModel || '',
    env: {},
    // Display-only: the CLI resolves this routing from the environment, so
    // the extension never writes it to settings.json.
    implicit: true,
  }
}

/**
 * True when the request would go to Anthropic's own API. Only then are the
 * model ids the CLI reports (Opus/Sonnet/Haiku) meaningful to show.
 */
function isFirstPartyBaseUrl(baseUrl) {
  const value = String(baseUrl || '').trim()
  if (!value) return true
  try {
    return new URL(value).host === 'api.anthropic.com'
  } catch {
    return false
  }
}

module.exports = {
  SYNTHETIC_PROVIDER_ID,
  DEFAULT_PROVIDER_LABEL,
  normalizeProviderId,
  normalizeProvider,
  normalizeModels,
  expandEnvRefs,
  loadProviders,
  readSelection,
  updateSelection,
  resolveCurrentRouting,
  providerFromEnv,
  isFirstPartyBaseUrl,
}
