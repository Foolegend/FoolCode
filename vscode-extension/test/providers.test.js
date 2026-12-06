'use strict'

/**
 * Headless tests for the model/provider configuration.
 *
 * Providers live under the `providers` key of the CLI's settings file
 * (`<configHome>/settings.json`).
 *
 * Run from the repository root:
 *   node vscode-extension/test/providers.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  loadProviders,
  readSelection,
  updateSelection,
  resolveCurrentRouting,
  providerFromEnv,
  isFirstPartyBaseUrl,
  normalizeProviderId,
  normalizeProvider,
} = require('../src/providers')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-providers-'))
}

function writeSettings(home, content) {
  fs.writeFileSync(
    path.join(home, 'settings.json'),
    typeof content === 'string' ? content : JSON.stringify(content, null, 2),
  )
}

test('normalizes provider ids', () => {
  assert.strictEqual(normalizeProviderId('DeepSeek'), 'deepseek')
  assert.strictEqual(normalizeProviderId(' my provider '), 'my-provider')
  assert.strictEqual(normalizeProviderId('a_b-c'), 'a_b-c')
  assert.strictEqual(normalizeProviderId(''), '')
  assert.strictEqual(normalizeProviderId('???'), '')
})

test('accepts string models and object models', () => {
  const provider = normalizeProvider({
    id: 'x',
    models: ['deepseek-flash', { id: 'deepseek-v4-pro', label: 'V4 Pro' }],
  })
  assert.deepStrictEqual(provider.models, [
    { id: 'deepseek-flash', label: 'deepseek-flash' },
    { id: 'deepseek-v4-pro', label: 'V4 Pro' },
  ])
  assert.strictEqual(provider.defaultModel, 'deepseek-flash')
  assert.strictEqual(provider.label, 'x')
})

test('rejects providers without an id or models', () => {
  assert.strictEqual(normalizeProvider({ models: ['a'] }), undefined)
  assert.strictEqual(normalizeProvider({ id: 'a' }), undefined)
  assert.strictEqual(normalizeProvider({ id: 'a', models: [] }), undefined)
  assert.strictEqual(normalizeProvider(null), undefined)
})

test('reads providers from settings.json', () => {
  const home = tempHome()
  writeSettings(home, {
    env: { ANTHROPIC_MODEL: 'default-model' },
    providers: [
      {
        id: 'deepseek',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/anthropic',
        authToken: 'sk-file',
        models: [{ id: 'deepseek-v4-pro', label: 'V4 Pro' }],
      },
    ],
  })

  const { providers, filePath } = loadProviders({ configHome: home })
  assert.strictEqual(filePath, path.join(home, 'settings.json'))
  assert.strictEqual(providers.length, 1)
  assert.strictEqual(providers[0].id, 'deepseek')
  assert.strictEqual(providers[0].baseUrl, 'https://api.deepseek.com/anthropic')
  assert.strictEqual(providers[0].authToken, 'sk-file')
  fs.rmSync(home, { recursive: true, force: true })
})

test('returns no providers when settings.json has none', () => {
  const home = tempHome()
  writeSettings(home, { env: { ANTHROPIC_MODEL: 'default-model' } })
  const { providers } = loadProviders({ configHome: home })
  assert.deepStrictEqual(providers, [])
  fs.rmSync(home, { recursive: true, force: true })
})

test('ignores a missing settings file', () => {
  const home = tempHome()
  const { providers } = loadProviders({ configHome: home })
  assert.deepStrictEqual(providers, [])
  fs.rmSync(home, { recursive: true, force: true })
})

test('expands ${env:VAR} references', () => {
  const home = tempHome()
  writeSettings(home, {
    providers: [
      {
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com/anthropic',
        apiKey: '${env:DEEPSEEK_KEY}',
        models: ['${env:DEEPSEEK_MODEL}'],
      },
    ],
  })

  const { providers } = loadProviders({
    configHome: home,
    env: { DEEPSEEK_KEY: 'sk-123', DEEPSEEK_MODEL: 'deepseek-v4-pro' },
  })
  assert.strictEqual(providers[0].apiKey, 'sk-123')
  assert.strictEqual(providers[0].models[0].id, 'deepseek-v4-pro')
  fs.rmSync(home, { recursive: true, force: true })
})

test('skips unusable entries and keeps the first duplicate', () => {
  const home = tempHome()
  writeSettings(home, {
    providers: [
      { id: 'good', models: ['m'] },
      { models: ['m'] },
      { id: 'bad', models: [] },
      'nope',
      { id: 'good', models: ['other'] },
    ],
  })
  const { providers } = loadProviders({ configHome: home })
  assert.strictEqual(providers.length, 1)
  assert.strictEqual(providers[0].models[0].id, 'm')
  fs.rmSync(home, { recursive: true, force: true })
})

test('leaves an unparseable settings file alone', () => {
  const home = tempHome()
  writeSettings(home, '{ not json }')
  const { providers, error } = loadProviders({ configHome: home })
  assert.deepStrictEqual(providers, [])
  assert.strictEqual(error, null)
  fs.rmSync(home, { recursive: true, force: true })
})

test('reads the provider/model selection from settings.json', () => {
  const home = tempHome()
  writeSettings(home, {
    provider: 'deepseek',
    model: 'deepseek-v4-pro[1m]',
    providers: [{ id: 'deepseek', models: ['deepseek-flash'] }],
  })
  assert.deepStrictEqual(readSelection(home), {
    providerId: 'deepseek',
    modelId: 'deepseek-v4-pro[1m]',
  })

  // An id with no usable characters is not a selection.
  writeSettings(home, { provider: '!!!' })
  assert.deepStrictEqual(readSelection(home), { providerId: '', modelId: '' })

  fs.rmSync(home, { recursive: true, force: true })
})

test('updateSelection preserves other settings and clears removed keys', () => {
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  writeSettings(home, {
    env: { FOOL_CODE_AUTO_COMPACT_WINDOW: '1000000' },
    providers: [{ id: 'deepseek', models: ['deepseek-flash'] }],
    provider: 'old',
    model: 'old-model',
  })

  updateSelection(home, { providerId: 'deepseek', modelId: 'deepseek-flash' })
  let settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  assert.strictEqual(settings.provider, 'deepseek')
  assert.strictEqual(settings.model, 'deepseek-flash')
  assert.deepStrictEqual(settings.env, {
    FOOL_CODE_AUTO_COMPACT_WINDOW: '1000000',
  })
  assert.strictEqual(settings.providers.length, 1)

  // Empty values remove the keys instead of writing empty strings.
  updateSelection(home, { providerId: '', modelId: '' })
  settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  assert.strictEqual('provider' in settings, false)
  assert.strictEqual('model' in settings, false)
  assert.deepStrictEqual(settings.env, {
    FOOL_CODE_AUTO_COMPACT_WINDOW: '1000000',
  })

  fs.rmSync(home, { recursive: true, force: true })
})

test('updateSelection creates settings.json when it is missing', () => {
  const home = tempHome()
  updateSelection(home, { providerId: 'deepseek', modelId: 'deepseek-flash' })
  const settings = JSON.parse(
    fs.readFileSync(path.join(home, 'settings.json'), 'utf8'),
  )
  assert.strictEqual(settings.provider, 'deepseek')
  assert.strictEqual(settings.model, 'deepseek-flash')
  if (process.platform !== 'win32') {
    assert.strictEqual(
      fs.statSync(path.join(home, 'settings.json')).mode & 0o777,
      0o600,
    )
  }
  fs.rmSync(home, { recursive: true, force: true })
})

test('turns a legacy env routing into a provider', () => {
  const provider = providerFromEnv({
    baseUrl: 'https://api.minimax.cn/anthropic',
    authToken: 'sk-token',
    model: 'MiniMax-M3.1-Flash',
    sonnetModel: 'MiniMax-M3.1-Flash',
    opusModel: 'MiniMax-M3',
    haikuModel: 'MiniMax-M3.1-Flash',
    smallFastModel: '',
  })

  assert.strictEqual(provider.id, 'default')
  assert.strictEqual(provider.label, '默认配置')
  assert.strictEqual(provider.baseUrl, 'https://api.minimax.cn/anthropic')
  assert.strictEqual(provider.authToken, 'sk-token')
  assert.strictEqual(provider.defaultModel, 'MiniMax-M3.1-Flash')
  assert.strictEqual(provider.smallFastModel, 'MiniMax-M3.1-Flash')
  assert.deepStrictEqual(
    provider.models.map(model => model.id),
    ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
  )
})

test('keeps the api key style when synthesizing from env', () => {
  const provider = providerFromEnv({
    baseUrl: 'https://api.deepseek.com/anthropic',
    apiKey: 'sk-api',
    authToken: '',
    model: 'deepseek-flash',
  })
  assert.strictEqual(provider.apiKey, 'sk-api')
  assert.strictEqual(provider.authToken, '')
})

test('does not synthesize a provider without any model', () => {
  assert.strictEqual(
    providerFromEnv({ baseUrl: 'https://x.test', authToken: 'sk' }),
    undefined,
  )
  assert.strictEqual(providerFromEnv(undefined), undefined)
})

test('detects first-party endpoints', () => {
  assert.strictEqual(isFirstPartyBaseUrl(''), true)
  assert.strictEqual(isFirstPartyBaseUrl(undefined), true)
  assert.strictEqual(isFirstPartyBaseUrl('https://api.anthropic.com'), true)
  assert.strictEqual(
    isFirstPartyBaseUrl('https://api.minimax.cn/anthropic'),
    false,
  )
  assert.strictEqual(isFirstPartyBaseUrl('https://api.deepseek.com/anthropic'), false)
  assert.strictEqual(isFirstPartyBaseUrl('not a url'), false)
})

test('resolves the routing the CLI would use on its own', () => {
  const home = tempHome()
  const envFile = path.join(home, '.env')
  fs.writeFileSync(
    envFile,
    'ANTHROPIC_BASE_URL=http://from-env-file\nFOOL_ANTHROPIC_AUTH_TOKEN=sk-from-env-file\n',
  )

  const saved = {
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
  }
  process.env.ANTHROPIC_BASE_URL = 'http://from-process-env'
  process.env.ANTHROPIC_MODEL = 'model-from-process-env'

  // The env file wins over the process environment...
  let routing = resolveCurrentRouting({ envFile, configHome: home })
  assert.strictEqual(routing.baseUrl, 'http://from-env-file')
  assert.strictEqual(routing.model, 'model-from-process-env')
  // `FOOL_ANTHROPIC_*` is understood like `ANTHROPIC_*` (the CLI's preload).
  assert.strictEqual(routing.authToken, 'sk-from-env-file')

  // ...and the settings file wins over both.
  writeSettings(home, {
    env: {
      ANTHROPIC_BASE_URL: 'http://from-settings',
      ANTHROPIC_MODEL: 'model-from-settings',
    },
  })
  routing = resolveCurrentRouting({ envFile, configHome: home })
  assert.strictEqual(routing.baseUrl, 'http://from-settings')
  assert.strictEqual(routing.model, 'model-from-settings')

  if (saved.ANTHROPIC_BASE_URL === undefined) delete process.env.ANTHROPIC_BASE_URL
  else process.env.ANTHROPIC_BASE_URL = saved.ANTHROPIC_BASE_URL
  if (saved.ANTHROPIC_MODEL === undefined) delete process.env.ANTHROPIC_MODEL
  else process.env.ANTHROPIC_MODEL = saved.ANTHROPIC_MODEL
  fs.rmSync(home, { recursive: true, force: true })
})

try {
  for (const { name, fn } of tests) {
    fn()
    console.log(`ok - ${name}`)
  }
  console.log(`\nALL ${tests.length} TESTS PASSED`)
} catch (error) {
  console.error(error)
  process.exit(1)
}
