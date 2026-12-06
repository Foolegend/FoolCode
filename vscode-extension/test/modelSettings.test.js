'use strict'

/**
 * Headless tests for the first-run model-config seeding.
 *
 * Run from the repository root:
 *   node vscode-extension/test/modelSettings.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  PROVIDER_TEMPLATE,
  envFileHasCredentials,
  ensureModelSettings,
} = require('../src/modelSettings')

const ENV_KEYS = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))

function clearAuthEnv() {
  delete process.env.ANTHROPIC_AUTH_TOKEN
  delete process.env.ANTHROPIC_API_KEY
}

function restoreAuthEnv() {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-model-settings-'))
}

function readSettings(home) {
  return JSON.parse(
    fs.readFileSync(path.join(home, 'settings.json'), 'utf8'),
  )
}

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('seeds a template when nothing is configured', () => {
  clearAuthEnv()
  const home = tempHome()
  const result = ensureModelSettings(home, [])

  assert.deepStrictEqual(result, {
    settingsPath: path.join(home, 'settings.json'),
    needsAttention: true,
    created: true,
  })
  assert.deepStrictEqual(readSettings(home).providers, [PROVIDER_TEMPLATE])
  if (process.platform !== 'win32') {
    assert.strictEqual(fs.statSync(result.settingsPath).mode & 0o777, 0o600)
  }
  fs.rmSync(home, { recursive: true, force: true })
})

test('does nothing when settings.json already has a real token', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  const existing = { env: { ANTHROPIC_AUTH_TOKEN: 'sk-real' } }
  fs.writeFileSync(settingsPath, JSON.stringify(existing))

  const result = ensureModelSettings(home, [])

  assert.strictEqual(result.needsAttention, false)
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), existing)
  fs.rmSync(home, { recursive: true, force: true })
})

test('seeds a provider without touching an existing env block', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  const env = {
    ANTHROPIC_BASE_URL: 'https://example.test/anthropic',
    ANTHROPIC_MODEL: 'custom-model',
  }
  fs.writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', env }))

  const result = ensureModelSettings(home, [])

  assert.strictEqual(result.needsAttention, true)
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  assert.strictEqual(settings.theme, 'dark')
  assert.deepStrictEqual(settings.env, env)
  assert.deepStrictEqual(settings.providers, [PROVIDER_TEMPLATE])
  fs.rmSync(home, { recursive: true, force: true })
})

test('leaves a placeholder env block and other keys untouched', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  fs.writeFileSync(
    settingsPath,
    JSON.stringify({
      env: {
        ANTHROPIC_AUTH_TOKEN: 'REPLACE_WITH_YOUR_TOKEN',
        FOOL_CODE_AUTO_COMPACT_WINDOW: '250000',
      },
    }),
  )

  ensureModelSettings(home, [])

  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  assert.strictEqual(settings.env.FOOL_CODE_AUTO_COMPACT_WINDOW, '250000')
  assert.strictEqual(
    settings.env.ANTHROPIC_AUTH_TOKEN,
    'REPLACE_WITH_YOUR_TOKEN',
  )
  assert.deepStrictEqual(settings.providers, [PROVIDER_TEMPLATE])
  fs.rmSync(home, { recursive: true, force: true })
})

test('does not seed when a .env candidate has credentials', () => {
  clearAuthEnv()
  const home = tempHome()
  const envPath = path.join(home, 'project.env')
  fs.writeFileSync(envPath, 'FOOL_ANTHROPIC_AUTH_TOKEN="sk-from-env"\n')

  const result = ensureModelSettings(home, [envPath])

  assert.strictEqual(result.needsAttention, false)
  assert.strictEqual(fs.existsSync(path.join(home, 'settings.json')), false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('flags a provider list that has no credential instead of rewriting it', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  const providers = [{ id: 'deepseek', models: ['deepseek-flash'] }]
  fs.writeFileSync(settingsPath, JSON.stringify({ providers }))

  const result = ensureModelSettings(home, [])

  assert.deepStrictEqual(result, {
    settingsPath,
    needsAttention: true,
    created: false,
  })
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  assert.deepStrictEqual(settings.providers, providers)
  fs.rmSync(home, { recursive: true, force: true })
})

test('does not seed when a provider has credentials', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  const providers = [
    { id: 'deepseek', authToken: 'sk-real', models: ['deepseek-flash'] },
  ]
  fs.writeFileSync(settingsPath, JSON.stringify({ providers }))

  const result = ensureModelSettings(home, [])

  assert.strictEqual(result.needsAttention, false)
  assert.deepStrictEqual(
    JSON.parse(fs.readFileSync(settingsPath, 'utf8')).providers,
    providers,
  )
  fs.rmSync(home, { recursive: true, force: true })
})

test('does not seed when the process env already has a token', () => {
  clearAuthEnv()
  process.env.ANTHROPIC_AUTH_TOKEN = 'sk-from-process'
  const home = tempHome()

  const result = ensureModelSettings(home, [])

  assert.strictEqual(result.needsAttention, false)
  assert.strictEqual(fs.existsSync(path.join(home, 'settings.json')), false)
  fs.rmSync(home, { recursive: true, force: true })
  clearAuthEnv()
})

test('leaves an unparseable settings.json untouched', () => {
  clearAuthEnv()
  const home = tempHome()
  const settingsPath = path.join(home, 'settings.json')
  fs.writeFileSync(settingsPath, '{ not json }\n')

  const result = ensureModelSettings(home, [])

  assert.strictEqual(result.needsAttention, false)
  assert.strictEqual(fs.readFileSync(settingsPath, 'utf8'), '{ not json }\n')
  fs.rmSync(home, { recursive: true, force: true })
})

test('envFileHasCredentials understands prefixes, quotes, and placeholders', () => {
  const home = tempHome()
  const plain = path.join(home, 'plain.env')
  fs.writeFileSync(plain, 'ANTHROPIC_API_KEY=sk-plain\n')
  assert.strictEqual(envFileHasCredentials(plain), true)

  const prefixed = path.join(home, 'prefixed.env')
  fs.writeFileSync(prefixed, "export FOOL_ANTHROPIC_AUTH_TOKEN='sk-prefixed'\n")
  assert.strictEqual(envFileHasCredentials(prefixed), true)

  const placeholder = path.join(home, 'placeholder.env')
  fs.writeFileSync(placeholder, 'ANTHROPIC_AUTH_TOKEN=REPLACE_WITH_YOUR_TOKEN\n')
  assert.strictEqual(envFileHasCredentials(placeholder), false)

  assert.strictEqual(envFileHasCredentials(path.join(home, 'missing.env')), false)
  fs.rmSync(home, { recursive: true, force: true })
})

try {
  for (const { name, fn } of tests) {
    fn()
    console.log(`ok - ${name}`)
  }
  console.log(`\nALL ${tests.length} TESTS PASSED`)
} finally {
  restoreAuthEnv()
}
