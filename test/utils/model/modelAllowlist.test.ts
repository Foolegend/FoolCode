/**
 * Model allowlist (src/utils/model/modelAllowlist.ts).
 *
 * The allowlist lives in the user settings file, so the test points
 * FOOL_CONFIG_DIR at a temporary directory and resets the settings cache
 * before every case.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isModelAllowed } from 'src/utils/model/modelAllowlist.js'
import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'

const savedConfigDir = process.env.FOOL_CONFIG_DIR

const withAllowlist = (availableModels?: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'fool-allowlist-'))
  const settings: Record<string, unknown> = {}
  if (availableModels) settings.availableModels = availableModels
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings))
  process.env.FOOL_CONFIG_DIR = dir
  resetSettingsCache()
}

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.FOOL_CONFIG_DIR
  else process.env.FOOL_CONFIG_DIR = savedConfigDir
  resetSettingsCache()
})

describe('isModelAllowed', () => {
  test('allows everything when there is no allowlist', () => {
    withAllowlist()
    expect(isModelAllowed('claude-opus-4-6')).toBe(true)
    expect(isModelAllowed('claude-sonnet-4-6')).toBe(true)
  })

  test('blocks everything when the allowlist is empty', () => {
    withAllowlist([])
    expect(isModelAllowed('claude-opus-4-6')).toBe(false)
  })

  test('matches a full model id', () => {
    withAllowlist(['claude-opus-4-5-20251101'])
    expect(isModelAllowed('claude-opus-4-5-20251101')).toBe(true)
    expect(isModelAllowed('claude-opus-4-6')).toBe(false)
  })

  test('matches a family alias', () => {
    withAllowlist(['opus'])
    expect(isModelAllowed('claude-opus-4-5')).toBe(true)
    expect(isModelAllowed('claude-opus-4-6')).toBe(true)
    expect(isModelAllowed('claude-sonnet-4-6')).toBe(false)
  })

  test('a family alias is narrowed by a more specific entry', () => {
    withAllowlist(['opus', 'opus-4-5'])
    expect(isModelAllowed('claude-opus-4-5')).toBe(true)
    expect(isModelAllowed('claude-opus-4-6')).toBe(false)
  })

  test('matches a version prefix at a segment boundary', () => {
    withAllowlist(['opus-4-5'])
    expect(isModelAllowed('claude-opus-4-5-20251101')).toBe(true)
    expect(isModelAllowed('claude-opus-4-50')).toBe(false)
  })

  test('matches the full prefix form too', () => {
    withAllowlist(['claude-opus-4-5'])
    expect(isModelAllowed('claude-opus-4-5-20251101')).toBe(true)
  })

  test('an unrelated model is not allowed', () => {
    withAllowlist(['opus-4-5'])
    expect(isModelAllowed('claude-sonnet-4-6')).toBe(false)
    expect(isModelAllowed('claude-haiku-4-5')).toBe(false)
  })
})
