/**
 * Source-checkout preload (compat/preload.ts).
 *
 * The preload maps project-local `FOOL_ANTHROPIC_*` keys onto the upstream
 * `ANTHROPIC_*` names, bridges the VS Code extension's `CLAUDE_CODE_SSE_PORT`,
 * and installs the build-time `MACRO` object. It runs for side effects, so the
 * test seeds the environment, imports it once, and asserts the result.
 */
import { afterAll, describe, expect, test } from 'bun:test'

const savedEnv = { ...process.env }

// Project-local values the preload should copy down.
process.env.FOOL_ANTHROPIC_BASE_URL = 'https://project.example/anthropic'
process.env.FOOL_ANTHROPIC_AUTH_TOKEN = 'project-token'
process.env.FOOL_ANTHROPIC_MODEL = 'project-model'
// A stale value inherited from a parent process must lose.
process.env.ANTHROPIC_BASE_URL = 'https://stale.example'
// An upstream-named key with no FOOL_ counterpart must survive untouched.
process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'inherited-model'
// Version + port bridges.
process.env.FOOL_CODE_VERSION = '9.9.9'
process.env.CLAUDE_CODE_SSE_PORT = '4242'
delete process.env.FOOL_CODE_SSE_PORT

await import('../../compat/preload.ts')

afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key]
  }
  Object.assign(process.env, savedEnv)
})

describe('FOOL_ANTHROPIC_* mapping', () => {
  test('copies the project values onto the ANTHROPIC_* names', () => {
    expect(process.env.ANTHROPIC_BASE_URL).toBe(
      'https://project.example/anthropic',
    )
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('project-token')
    expect(process.env.ANTHROPIC_MODEL).toBe('project-model')
  })

  test('project values win over stale inherited values', () => {
    expect(process.env.ANTHROPIC_BASE_URL).not.toBe('https://stale.example')
  })

  test('leaves keys without a FOOL_ counterpart alone', () => {
    expect(process.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('inherited-model')
  })
})

describe('CLAUDE_CODE_* bridge', () => {
  test('fills FOOL_CODE_SSE_PORT from the extension variable', () => {
    expect(process.env.FOOL_CODE_SSE_PORT).toBe('4242')
  })
})

describe('MACRO', () => {
  test('is installed with the configured version', () => {
    const macro = (globalThis as { MACRO?: { VERSION: string } }).MACRO
    expect(macro?.VERSION).toBe('9.9.9')
  })
})
