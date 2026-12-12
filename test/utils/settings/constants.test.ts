/**
 * Setting source names and the --setting-sources flag (src/utils/settings/constants.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  getEnabledSettingSources,
  getSettingSourceDisplayNameCapitalized,
  getSettingSourceDisplayNameLowercase,
  getSettingSourceName,
  getSourceDisplayName,
  parseSettingSourcesFlag,
  SETTING_SOURCES,
} from 'src/utils/settings/constants.js'

describe('getSettingSourceName', () => {
  test('names every source', () => {
    expect(getSettingSourceName('userSettings')).toBe('user')
    expect(getSettingSourceName('projectSettings')).toBe('project')
    expect(getSettingSourceName('localSettings')).toBe('project, gitignored')
    expect(getSettingSourceName('flagSettings')).toBe('cli flag')
    expect(getSettingSourceName('policySettings')).toBe('managed')
  })
})

describe('getSourceDisplayName', () => {
  test('names every source', () => {
    expect(getSourceDisplayName('userSettings')).toBe('User')
    expect(getSourceDisplayName('projectSettings')).toBe('Project')
    expect(getSourceDisplayName('localSettings')).toBe('Local')
    expect(getSourceDisplayName('flagSettings')).toBe('Flag')
    expect(getSourceDisplayName('policySettings')).toBe('Managed')
    expect(getSourceDisplayName('plugin')).toBe('Plugin')
    expect(getSourceDisplayName('built-in')).toBe('Built-in')
  })
})

describe('display names', () => {
  test('lowercase names', () => {
    expect(getSettingSourceDisplayNameLowercase('userSettings')).toBe(
      'user settings',
    )
    expect(getSettingSourceDisplayNameLowercase('policySettings')).toBe(
      'enterprise managed settings',
    )
    expect(getSettingSourceDisplayNameLowercase('session')).toBe('current session')
  })

  test('capitalized names', () => {
    expect(getSettingSourceDisplayNameCapitalized('userSettings')).toBe(
      'User settings',
    )
    expect(getSettingSourceDisplayNameCapitalized('cliArg')).toBe('CLI argument')
  })
})

describe('parseSettingSourcesFlag', () => {
  test('parses a comma-separated list', () => {
    expect(parseSettingSourcesFlag('user,project')).toEqual([
      'userSettings',
      'projectSettings',
    ])
  })

  test('trims the entries', () => {
    expect(parseSettingSourcesFlag(' user , local ')).toEqual([
      'userSettings',
      'localSettings',
    ])
  })

  test('an empty flag disables every source', () => {
    expect(parseSettingSourcesFlag('')).toEqual([])
  })

  test('throws on an unknown source', () => {
    expect(() => parseSettingSourcesFlag('nope')).toThrow(/Invalid setting source/)
  })
})

describe('getEnabledSettingSources', () => {
  test('always includes the policy and flag sources', () => {
    const enabled = getEnabledSettingSources()
    expect(enabled).toContain('policySettings')
    expect(enabled).toContain('flagSettings')
    for (const source of enabled) {
      expect(SETTING_SOURCES).toContain(source)
    }
  })
})
