/**
 * Settings validation (src/utils/settings/validation.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  filterInvalidPermissionRules,
  validateSettingsFileContent,
} from 'src/utils/settings/validation.js'

describe('filterInvalidPermissionRules', () => {
  test('does nothing without a permissions object', () => {
    expect(filterInvalidPermissionRules({}, 'settings.json')).toEqual([])
    expect(filterInvalidPermissionRules(null, 'settings.json')).toEqual([])
    expect(
      filterInvalidPermissionRules({ permissions: 'nope' }, 'settings.json'),
    ).toEqual([])
  })

  test('keeps the valid rules', () => {
    const data = { permissions: { allow: ['Bash', 'Read(file.txt)'] } }
    const warnings = filterInvalidPermissionRules(data, 'settings.json')
    expect(warnings).toEqual([])
    expect(data.permissions.allow).toEqual(['Bash', 'Read(file.txt)'])
  })

  test('removes a non-string rule and warns', () => {
    const data = { permissions: { allow: ['Bash', 42] } } as {
      permissions: { allow: unknown[] }
    }
    const warnings = filterInvalidPermissionRules(data, 'settings.json')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.path).toBe('permissions.allow')
    expect(data.permissions.allow).toEqual(['Bash'])
  })

  test('removes an invalid rule and warns', () => {
    const data = { permissions: { deny: ['Bash(git'] } } as {
      permissions: { deny: unknown[] }
    }
    const warnings = filterInvalidPermissionRules(data, 'settings.json')
    expect(warnings.length).toBeGreaterThan(0)
    expect(data.permissions.deny).toEqual([])
  })

  test('checks every rule list', () => {
    const data = { permissions: { allow: [1], deny: [2], ask: [3] } } as {
      permissions: { allow: unknown[]; deny: unknown[]; ask: unknown[] }
    }
    const warnings = filterInvalidPermissionRules(data, 'settings.json')
    expect(warnings.map(w => w.path)).toEqual([
      'permissions.allow',
      'permissions.deny',
      'permissions.ask',
    ])
  })

  test('ignores a rule list that is not an array', () => {
    const data = { permissions: { allow: 'Bash' } }
    expect(filterInvalidPermissionRules(data, 'settings.json')).toEqual([])
  })
})

describe('validateSettingsFileContent', () => {
  test('accepts valid content', () => {
    const result = validateSettingsFileContent('{"model": "claude-opus-4-6"}')
    expect(result.isValid).toBe(true)
  })

  test('rejects invalid JSON', () => {
    const result = validateSettingsFileContent('{ not json')
    expect(result.isValid).toBe(false)
    if (!('error' in result)) return
    expect(result.error).toContain('Invalid JSON')
  })

  test('rejects an unknown field in strict mode', () => {
    const result = validateSettingsFileContent('{"notARealSetting": true}')
    expect(result.isValid).toBe(false)
    if (!('error' in result)) return
    expect(result.error).toContain('notARealSetting')
  })

  test('rejects a wrong type', () => {
    const result = validateSettingsFileContent('{"model": 42}')
    expect(result.isValid).toBe(false)
    if (!('error' in result)) return
    expect(result.error).toContain('model')
  })

  test('returns the schema when the content is invalid', () => {
    const result = validateSettingsFileContent('{"model": 42}')
    expect(result.isValid).toBe(false)
    if (!('error' in result)) return
    expect(result.fullSchema.length).toBeGreaterThan(0)
  })
})
