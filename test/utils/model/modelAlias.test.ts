/**
 * Model alias resolution (src/utils/model/model.ts).
 *
 * The default models come from ANTHROPIC_DEFAULT_*_MODEL, so the test pins
 * them to make the alias resolution deterministic.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  parseUserSpecifiedModel,
  renderModelSetting,
} from 'src/utils/model/model.js'

const saved = {
  opus: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL,
  sonnet: process.env.ANTHROPIC_DEFAULT_SONNET_MODEL,
  haiku: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL,
}

beforeEach(() => {
  process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'claude-opus-4-6'
  process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'claude-sonnet-4-6'
  process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'claude-haiku-4-5'
})

afterEach(() => {
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  restore('ANTHROPIC_DEFAULT_OPUS_MODEL', saved.opus)
  restore('ANTHROPIC_DEFAULT_SONNET_MODEL', saved.sonnet)
  restore('ANTHROPIC_DEFAULT_HAIKU_MODEL', saved.haiku)
})

describe('parseUserSpecifiedModel', () => {
  test('resolves the family aliases', () => {
    expect(parseUserSpecifiedModel('opus')).toBe('claude-opus-4-6')
    expect(parseUserSpecifiedModel('sonnet')).toBe('claude-sonnet-4-6')
    expect(parseUserSpecifiedModel('haiku')).toBe('claude-haiku-4-5')
  })

  test('opusplan resolves to sonnet', () => {
    expect(parseUserSpecifiedModel('opusplan')).toBe('claude-sonnet-4-6')
  })

  test('carries the 1m suffix over', () => {
    expect(parseUserSpecifiedModel('sonnet[1m]')).toBe('claude-sonnet-4-6[1m]')
    expect(parseUserSpecifiedModel('opus[1m]')).toBe('claude-opus-4-6[1m]')
  })

  test('passes a custom model name through', () => {
    expect(parseUserSpecifiedModel('my-deployment-id')).toBe('my-deployment-id')
  })

  test('trims a custom model name but keeps its case', () => {
    expect(parseUserSpecifiedModel('  My-Deployment  ')).toBe('My-Deployment')
  })

  test('keeps the 1m suffix on a custom model name', () => {
    expect(parseUserSpecifiedModel('my-deployment[1m]')).toBe('my-deployment[1m]')
  })
})

describe('renderModelSetting', () => {
  test('describes the opusplan alias', () => {
    expect(renderModelSetting('opusplan')).toBe('Opus Plan')
  })

  test('capitalizes an alias', () => {
    expect(renderModelSetting('sonnet')).toBe('Sonnet')
  })
})
