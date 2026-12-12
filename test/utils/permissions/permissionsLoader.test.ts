/**
 * Permission rule loading (src/utils/permissions/permissionsLoader.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setOriginalCwd } from 'src/bootstrap/state.js'
import {
  getPermissionRulesForSource,
  loadAllPermissionRulesFromDisk,
  shouldAllowManagedPermissionRulesOnly,
  shouldShowAlwaysAllowOptions,
} from 'src/utils/permissions/permissionsLoader.js'
import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'

const savedConfigDir = process.env.FOOL_CONFIG_DIR
const savedCwd = process.cwd()

const setup = ({
  user,
  project,
}: {
  user?: unknown
  project?: unknown
}) => {
  const configDir = mkdtempSync(join(tmpdir(), 'fool-user-'))
  const projectDir = mkdtempSync(join(tmpdir(), 'fool-project-'))
  if (user !== undefined) {
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(user))
  }
  if (project !== undefined) {
    const dir = join(projectDir, '.fool')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(project))
  }
  process.env.FOOL_CONFIG_DIR = configDir
  setOriginalCwd(projectDir)
  resetSettingsCache()
}

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.FOOL_CONFIG_DIR
  else process.env.FOOL_CONFIG_DIR = savedConfigDir
  setOriginalCwd(savedCwd)
  resetSettingsCache()
})

describe('getPermissionRulesForSource', () => {
  test('reads the rules of a source', () => {
    setup({ user: { permissions: { allow: ['Bash(git status)'] } } })
    const rules = getPermissionRulesForSource('userSettings')
    expect(rules).toHaveLength(1)
    expect(rules[0]?.ruleBehavior).toBe('allow')
    expect(rules[0]?.ruleValue).toEqual({
      toolName: 'Bash',
      ruleContent: 'git status',
    })
  })

  test('is empty when the source has no permissions', () => {
    setup({ user: { model: 'claude-opus-4-6' } })
    expect(getPermissionRulesForSource('userSettings')).toEqual([])
  })

  test('collects the deny and ask rules too', () => {
    setup({
      user: {
        permissions: {
          allow: ['Bash(git status)'],
          deny: ['Read(.env)'],
          ask: ['Bash(git push:*)'],
        },
      },
    })
    const rules = getPermissionRulesForSource('userSettings')
    expect(rules.map(r => r.ruleBehavior).sort()).toEqual([
      'allow',
      'ask',
      'deny',
    ])
  })
})

describe('loadAllPermissionRulesFromDisk', () => {
  test('merges the rules of every enabled source', () => {
    setup({
      user: { permissions: { allow: ['Bash(git status)'] } },
      project: { permissions: { allow: ['Read(README.md)'] } },
    })
    const rules = loadAllPermissionRulesFromDisk()
    const contents = rules.map(r => r.ruleValue.ruleContent)
    expect(contents).toContain('git status')
    expect(contents).toContain('README.md')
  })

  test('the user rules come before the project rules', () => {
    setup({
      user: { permissions: { allow: ['Bash(user)'] } },
      project: { permissions: { allow: ['Bash(project)'] } },
    })
    const rules = loadAllPermissionRulesFromDisk()
    const contents = rules.map(r => r.ruleValue.ruleContent)
    expect(contents.indexOf('user')).toBeLessThan(contents.indexOf('project'))
  })
})

describe('managed permission rules only', () => {
  test('is off by default', () => {
    setup({ user: {} })
    expect(shouldAllowManagedPermissionRulesOnly()).toBe(false)
    expect(shouldShowAlwaysAllowOptions()).toBe(true)
  })
})
