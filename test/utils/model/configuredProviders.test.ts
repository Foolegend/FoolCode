/**
 * Provider routing rules (src/utils/model/configuredProviders.ts).
 *
 * These are the settings the VS Code extension writes and the CLI reads, so
 * both entry points must agree on merging, normalization and env derivation.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  applyConfiguredProviderEnvironment,
  configuredProviderEnv,
  getActiveConfiguredProvider,
  getConfiguredProviders,
  normalizeConfiguredProvider,
  PROVIDER_ROUTING_ENV_KEYS,
} from 'src/utils/model/configuredProviders.js'

const raw = (overrides: Record<string, unknown> = {}) => ({
  id: 'deepseek',
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/anthropic',
  authToken: 'token',
  models: [{ id: 'deepseek-v4-pro', label: 'V4 Pro' }],
  ...overrides,
})

describe('normalizeConfiguredProvider', () => {
  test('accepts a well-formed provider', () => {
    const provider = normalizeConfiguredProvider(raw())
    expect(provider).toEqual({
      id: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiKey: '',
      authToken: 'token',
      models: [{ id: 'deepseek-v4-pro', label: 'V4 Pro' }],
      defaultModel: 'deepseek-v4-pro',
      smallFastModel: '',
      env: {},
    })
  })

  test('rejects entries without a usable id', () => {
    expect(normalizeConfiguredProvider(undefined)).toBeUndefined()
    expect(normalizeConfiguredProvider('deepseek')).toBeUndefined()
    expect(normalizeConfiguredProvider([])).toBeUndefined()
    expect(normalizeConfiguredProvider(raw({ id: '' }))).toBeUndefined()
    expect(normalizeConfiguredProvider(raw({ id: '---' }))).toBeUndefined()
  })

  test('rejects a provider without models', () => {
    expect(normalizeConfiguredProvider(raw({ models: [] }))).toBeUndefined()
    expect(normalizeConfiguredProvider(raw({ models: 'not-an-array' }))).toBeUndefined()
  })

  test('normalizes the id to a slug', () => {
    expect(normalizeConfiguredProvider(raw({ id: 'DeepSeek' }))?.id).toBe('deepseek')
    expect(normalizeConfiguredProvider(raw({ id: 'my provider' }))?.id).toBe('my-provider')
    expect(normalizeConfiguredProvider(raw({ id: 'a.b' }))?.id).toBe('a-b')
    expect(normalizeConfiguredProvider(raw({ id: 'ok_id-1' }))?.id).toBe('ok_id-1')
    expect(normalizeConfiguredProvider(raw({ id: '-bad-' }))?.id).toBe('bad')
  })

  test('falls back to the id when no label is given', () => {
    expect(normalizeConfiguredProvider(raw({ label: '' }))?.label).toBe('deepseek')
    expect(normalizeConfiguredProvider(raw({ label: undefined, name: 'Alt' }))?.label).toBe('Alt')
  })

  test('accepts snake_case field aliases', () => {
    const provider = normalizeConfiguredProvider(
      raw({
        label: undefined,
        baseUrl: undefined,
        base_url: 'https://example.test/anthropic',
        apiKey: undefined,
        api_key: 'key',
        authToken: undefined,
        auth_token: 'token',
        defaultModel: undefined,
        default_model: 'deepseek-v4-pro',
        smallFastModel: undefined,
        small_fast_model: 'deepseek-flash',
      }),
    )
    expect(provider?.baseUrl).toBe('https://example.test/anthropic')
    expect(provider?.apiKey).toBe('key')
    expect(provider?.authToken).toBe('token')
    expect(provider?.defaultModel).toBe('deepseek-v4-pro')
    expect(provider?.smallFastModel).toBe('deepseek-flash')
  })

  test('accepts models as plain strings', () => {
    const provider = normalizeConfiguredProvider(
      raw({ models: ['deepseek-v4-pro', 'deepseek-flash'] }),
    )
    expect(provider?.models).toEqual([
      { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro' },
      { id: 'deepseek-flash', label: 'deepseek-flash' },
    ])
  })

  test('accepts value/name aliases on model entries and dedupes by id', () => {
    const provider = normalizeConfiguredProvider(
      raw({
        models: [
          { value: 'm1', name: 'Model One' },
          { id: 'm1', label: 'Duplicate' },
          { id: 'm2' },
        ],
      }),
    )
    expect(provider?.models).toEqual([
      { id: 'm1', label: 'Model One' },
      { id: 'm2', label: 'm2' },
    ])
  })

  test('falls back to the first model when defaultModel is unknown', () => {
    const provider = normalizeConfiguredProvider(
      raw({
        models: ['m1', 'm2'],
        defaultModel: 'does-not-exist',
      }),
    )
    expect(provider?.defaultModel).toBe('m1')
  })

  test('keeps defaultModel when it is a known model', () => {
    const provider = normalizeConfiguredProvider(
      raw({ models: ['m1', 'm2'], defaultModel: 'm2' }),
    )
    expect(provider?.defaultModel).toBe('m2')
  })

  test('stringifies numeric env values and drops non-scalars', () => {
    const provider = normalizeConfiguredProvider(
      raw({ env: { FOO: 'bar', COUNT: 3, FLAG: true } }),
    )
    expect(provider?.env).toEqual({ FOO: 'bar', COUNT: '3' })
  })
})

describe('getConfiguredProviders', () => {
  test('returns an empty list without a providers array', () => {
    expect(getConfiguredProviders(undefined)).toEqual([])
    expect(getConfiguredProviders({})).toEqual([])
    expect(getConfiguredProviders({ providers: 'nope' })).toEqual([])
  })

  test('skips unusable entries', () => {
    const providers = getConfiguredProviders({
      providers: [raw({ id: '' }), raw({ models: [] }), raw()],
    })
    expect(providers).toHaveLength(1)
    expect(providers[0]?.id).toBe('deepseek')
  })

  test('later entries with the same id win', () => {
    // Settings sources merge low-to-high, so the last one is the more specific.
    const providers = getConfiguredProviders({
      providers: [
        raw({ label: 'First' }),
        raw({ label: 'Second' }),
      ],
    })
    expect(providers).toHaveLength(1)
    expect(providers[0]?.label).toBe('Second')
  })
})

describe('getActiveConfiguredProvider', () => {
  test('is undefined when nothing is configured', () => {
    expect(getActiveConfiguredProvider({})).toBeUndefined()
  })

  test('uses the first provider when no selection is made', () => {
    const provider = getActiveConfiguredProvider({
      providers: [raw({ id: 'first' }), raw({ id: 'second' })],
    })
    expect(provider?.id).toBe('first')
  })

  test('honors settings.provider', () => {
    const provider = getActiveConfiguredProvider({
      provider: 'second',
      providers: [raw({ id: 'first' }), raw({ id: 'second' })],
    })
    expect(provider?.id).toBe('second')
  })

  test('falls back to the first provider when the selection does not match', () => {
    const provider = getActiveConfiguredProvider({
      provider: 'missing',
      providers: [raw({ id: 'first' }), raw({ id: 'second' })],
    })
    expect(provider?.id).toBe('first')
  })
})

describe('configuredProviderEnv', () => {
  const provider = normalizeConfiguredProvider(
    raw({ models: ['m1', 'm2'], defaultModel: 'm1', smallFastModel: 'm2' }),
  )!

  test('derives the ANTHROPIC_* routing variables', () => {
    const env = configuredProviderEnv(provider, {})
    expect(env.ANTHROPIC_MODEL).toBe('m1')
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('m1')
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('m1')
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('m2')
    expect(env.ANTHROPIC_SMALL_FAST_MODEL).toBe('m2')
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('token')
  })

  test('settings.model wins over the provider default', () => {
    const env = configuredProviderEnv(provider, { model: 'm2' })
    expect(env.ANTHROPIC_MODEL).toBe('m2')
  })

  test('the small fast model falls back to the main model', () => {
    const withoutSmall = normalizeConfiguredProvider(raw({ models: ['m1'] }))!
    const env = configuredProviderEnv(withoutSmall, {})
    expect(env.ANTHROPIC_SMALL_FAST_MODEL).toBe('m1')
  })

  test('omits credential variables that are not set', () => {
    const env = configuredProviderEnv(provider, {})
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  test("the provider's own env is applied last", () => {
    const withEnv = normalizeConfiguredProvider(
      raw({ env: { ANTHROPIC_MODEL: 'from-provider-env', EXTRA: '1' } }),
    )!
    const env = configuredProviderEnv(withEnv, { model: 'm2' })
    expect(env.ANTHROPIC_MODEL).toBe('from-provider-env')
    expect(env.EXTRA).toBe('1')
  })
})

describe('applyConfiguredProviderEnvironment', () => {
  const saved = { ...process.env }

  beforeEach(() => {
    process.env = { ...saved }
    for (const key of PROVIDER_ROUTING_ENV_KEYS) delete process.env[key]
  })

  afterEach(() => {
    process.env = { ...saved }
  })

  test('applies the active provider to process.env', () => {
    const applied = applyConfiguredProviderEnvironment({
      provider: 'deepseek',
      providers: [raw()],
    })
    expect(applied?.id).toBe('deepseek')
    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(process.env.ANTHROPIC_MODEL).toBe('deepseek-v4-pro')
  })

  test('clears routing variables the provider does not set', () => {
    process.env.ANTHROPIC_API_KEY = 'stale-key'
    applyConfiguredProviderEnvironment({ providers: [raw()] })
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  test('keeps unrelated variables', () => {
    process.env.FOOL_CODE_SUBAGENT_MODEL = 'keep-me'
    applyConfiguredProviderEnvironment({ providers: [raw()] })
    expect(process.env.FOOL_CODE_SUBAGENT_MODEL).toBe('keep-me')
  })

  test('is a no-op without providers', () => {
    process.env.ANTHROPIC_MODEL = 'untouched'
    expect(applyConfiguredProviderEnvironment({ env: { ANTHROPIC_MODEL: 'x' } })).toBeUndefined()
    expect(process.env.ANTHROPIC_MODEL).toBe('untouched')
  })

  test('the host owns the routing when FOOL_CODE_PROVIDER_MANAGED_BY_HOST is set', () => {
    process.env.FOOL_CODE_PROVIDER_MANAGED_BY_HOST = '1'
    process.env.ANTHROPIC_MODEL = 'host-model'
    expect(applyConfiguredProviderEnvironment({ providers: [raw()] })).toBeUndefined()
    expect(process.env.ANTHROPIC_MODEL).toBe('host-model')
  })

  test('the host owns the routing over the SSH tunnel', () => {
    process.env.ANTHROPIC_UNIX_SOCKET = '/tmp/socket'
    process.env.ANTHROPIC_MODEL = 'tunnel-model'
    expect(applyConfiguredProviderEnvironment({ providers: [raw()] })).toBeUndefined()
    expect(process.env.ANTHROPIC_MODEL).toBe('tunnel-model')
  })
})
