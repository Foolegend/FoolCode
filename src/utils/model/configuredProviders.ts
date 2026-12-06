/**
 * Model providers stored in the user's settings file.
 *
 * A provider bundles the routing details for one vendor (endpoint, credential,
 * model ids). `settings.provider` names the active one; without it the first
 * provider wins. The VS Code extension writes these keys when the user picks a
 * vendor in the chat header, and the CLI applies the same provider on startup.
 * A plain `FoolCode` command in a terminal therefore uses exactly the same routing
 * as the extension — there is one config and one code path.
 *
 * Applying a provider is a no-op when `providers` is absent, which keeps the
 * old `settings.env` behavior for users who don't use the provider list.
 *
 * Pure on purpose: callers pass the merged settings object in, so the rules
 * can be unit-tested without touching the real config.
 */

import { isEnvTruthy } from '../envUtils.js'

export type ConfiguredProviderModel = { id: string; label: string }

export type ConfiguredProvider = {
  id: string
  label: string
  baseUrl: string
  apiKey: string
  authToken: string
  models: ConfiguredProviderModel[]
  defaultModel: string
  smallFastModel: string
  env: Record<string, string>
}

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]*$/

/** Routing variables a provider owns. Cleared before its env is applied. */
export const PROVIDER_ROUTING_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
] as const

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeId(value: unknown): string {
  const id = str(value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return PROVIDER_ID_RE.test(id) ? id : ''
}

function normalizeModels(value: unknown): ConfiguredProviderModel[] {
  if (!Array.isArray(value)) return []
  const models: ConfiguredProviderModel[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    let id = ''
    let label = ''
    if (typeof entry === 'string') {
      id = entry.trim()
    } else {
      const record = asRecord(entry)
      if (record) {
        id = str(record.id) || str(record.value)
        label = str(record.label) || str(record.name)
      }
    }
    if (!id || seen.has(id)) continue
    seen.add(id)
    models.push({ id, label: label || id })
  }
  return models
}

export function normalizeConfiguredProvider(
  value: unknown,
): ConfiguredProvider | undefined {
  const raw = asRecord(value)
  if (!raw) return undefined

  const id = normalizeId(raw.id)
  if (!id) return undefined
  const models = normalizeModels(raw.models)
  if (models.length === 0) return undefined

  const env: Record<string, string> = {}
  const rawEnv = asRecord(raw.env)
  if (rawEnv) {
    for (const [key, entry] of Object.entries(rawEnv)) {
      if (typeof entry === 'string' || typeof entry === 'number') {
        env[key] = String(entry)
      }
    }
  }

  const requestedDefault = str(raw.defaultModel) || str(raw.default_model)
  return {
    id,
    label: str(raw.label) || str(raw.name) || id,
    baseUrl: str(raw.baseUrl) || str(raw.base_url),
    apiKey: str(raw.apiKey) || str(raw.api_key),
    authToken: str(raw.authToken) || str(raw.auth_token),
    models,
    defaultModel: models.some(model => model.id === requestedDefault)
      ? requestedDefault
      : models[0].id,
    smallFastModel: str(raw.smallFastModel) || str(raw.small_fast_model),
    env,
  }
}

/** Every usable provider in the settings file. */
export function getConfiguredProviders(settings: unknown): ConfiguredProvider[] {
  const record = asRecord(settings)
  const list =
    record && Array.isArray(record.providers) ? record.providers : []
  // Settings sources are merged low-to-high priority, so a later entry with
  // the same id is the more specific one and replaces the earlier value.
  const byId = new Map<string, ConfiguredProvider>()
  for (const entry of list) {
    const provider = normalizeConfiguredProvider(entry)
    if (provider) byId.set(provider.id, provider)
  }
  return [...byId.values()]
}

/**
 * The provider a session should use: `settings.provider` when it matches, the
 * first provider otherwise.
 */
export function getActiveConfiguredProvider(
  settings: unknown,
): ConfiguredProvider | undefined {
  const providers = getConfiguredProviders(settings)
  if (providers.length === 0) return undefined
  const record = asRecord(settings)
  const wanted = record ? normalizeId(record.provider) : ''
  return providers.find(provider => provider.id === wanted) ?? providers[0]
}

/**
 * Environment for a provider.
 *
 * `settings.model` (written by the extension when the user picks a model) wins
 * over the provider's `defaultModel`, so a model choice made in the chat header
 * also applies to the next terminal run.
 */
export function configuredProviderEnv(
  provider: ConfiguredProvider,
  settings: unknown,
): Record<string, string> {
  const record = asRecord(settings)
  const requested = record ? str(record.model) : ''
  const model = requested || provider.defaultModel
  const small = provider.smallFastModel || model

  const env: Record<string, string> = {
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    ANTHROPIC_SMALL_FAST_MODEL: small,
  }
  if (provider.baseUrl) env.ANTHROPIC_BASE_URL = provider.baseUrl
  if (provider.apiKey) env.ANTHROPIC_API_KEY = provider.apiKey
  if (provider.authToken) env.ANTHROPIC_AUTH_TOKEN = provider.authToken
  for (const [key, value] of Object.entries(provider.env)) {
    env[key] = value
  }
  return env
}

/**
 * Apply the active provider to `process.env`.
 *
 * Only the routing keys a provider owns are cleared, so unrelated settings
 * such as `FOOL_CODE_SUBAGENT_MODEL` survive. Returns the applied provider so
 * callers can log it.
 */
export function applyConfiguredProviderEnvironment(
  settings: unknown,
): ConfiguredProvider | undefined {
  // A host (the extension of old, a test harness, a checkout `.env`) that sets
  // this flag owns the routing; its spawn env must not be replaced.
  if (isEnvTruthy(process.env.FOOL_CODE_PROVIDER_MANAGED_BY_HOST)) {
    return undefined
  }
  // An SSH remote routes through a forwarded socket; the launcher's placeholder
  // auth must not be replaced by a local provider block.
  if (process.env.ANTHROPIC_UNIX_SOCKET) return undefined

  const provider = getActiveConfiguredProvider(settings)
  if (!provider) return undefined

  const env = configuredProviderEnv(provider, settings)
  for (const key of PROVIDER_ROUTING_ENV_KEYS) {
    delete process.env[key]
  }
  Object.assign(process.env, env)
  return provider
}
