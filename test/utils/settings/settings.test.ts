/**
 * Settings parsing and merging (src/utils/settings/settings.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  getSettingsForSource,
  parseSettingsFile,
  settingsMergeCustomizer,
} from 'src/utils/settings/settings.js'
import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'

const savedConfigDir = process.env.FOOL_CONFIG_DIR

const tempDir = () => mkdtempSync(join(tmpdir(), 'fool-settings-'))

const writeSettings = (dir: string, content: unknown) => {
  const path = join(dir, 'settings.json')
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  return path
}

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.FOOL_CONFIG_DIR
  else process.env.FOOL_CONFIG_DIR = savedConfigDir
  resetSettingsCache()
})

describe('settingsMergeCustomizer', () => {
  test('concatenates and dedupes arrays', () => {
    expect(settingsMergeCustomizer(['a', 'b'], ['b', 'c'])).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  test('leaves everything else to the default merge', () => {
    expect(settingsMergeCustomizer('a', 'b')).toBeUndefined()
    expect(settingsMergeCustomizer({ a: 1 }, { b: 2 })).toBeUndefined()
    expect(settingsMergeCustomizer(['a'], 'b')).toBeUndefined()
  })
})

describe('parseSettingsFile', () => {
  test('parses a valid file', () => {
    const dir = tempDir()
    const path = writeSettings(dir, { model: 'claude-opus-4-6' })
    const result = parseSettingsFile(path)
    expect(result.errors).toEqual([])
    expect(result.settings?.model).toBe('claude-opus-4-6')
  })

  test('treats an empty file as empty settings', () => {
    const dir = tempDir()
    const path = writeSettings(dir, '')
    const result = parseSettingsFile(path)
    expect(result.settings).toEqual({})
    expect(result.errors).toEqual([])
  })

  test('keeps unknown keys instead of rejecting the file', () => {
    const dir = tempDir()
    const path = writeSettings(dir, { notARealSetting: true })
    const result = parseSettingsFile(path)
    expect(result.settings).toEqual({ notARealSetting: true })
    expect(result.errors).toEqual([])
  })

  test('reports a validation error for a wrong type', () => {
    const dir = tempDir()
    const path = writeSettings(dir, { model: 42 })
    const result = parseSettingsFile(path)
    expect(result.settings).toBeNull()
    expect(result.errors.length).toBeGreaterThan(0)
  })

  test('keeps one bad permission rule from rejecting the file', () => {
    const dir = tempDir()
    const path = writeSettings(dir, {
      model: 'claude-opus-4-6',
      permissions: { allow: ['Bash(valid)', 42] },
    })
    const result = parseSettingsFile(path)
    expect(result.settings?.model).toBe('claude-opus-4-6')
    expect(result.errors.length).toBeGreaterThan(0)
  })
})

describe('getSettingsForSource', () => {
  test('reads the user settings file', () => {
    const dir = tempDir()
    writeSettings(dir, { model: 'claude-sonnet-4-6' })
    process.env.FOOL_CONFIG_DIR = dir
    resetSettingsCache()
    expect(getSettingsForSource('userSettings')?.model).toBe('claude-sonnet-4-6')
  })

  test('is null when the file does not exist', () => {
    const dir = tempDir()
    process.env.FOOL_CONFIG_DIR = dir
    resetSettingsCache()
    expect(getSettingsForSource('userSettings')).toBeNull()
  })

  test('is null for an empty settings file', () => {
    const dir = tempDir()
    writeSettings(dir, '')
    process.env.FOOL_CONFIG_DIR = dir
    resetSettingsCache()
    expect(getSettingsForSource('userSettings')).toEqual({})
  })
})
