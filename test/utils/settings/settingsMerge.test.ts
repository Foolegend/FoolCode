/**
 * Settings merge across sources (src/utils/settings/settings.ts).
 *
 * The user settings live in FOOL_CONFIG_DIR, the project and local settings
 * live in the project directory — both are pointed at temporary directories so
 * the machine's own settings never leak into the assertions.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setOriginalCwd } from 'src/bootstrap/state.js'
import { getSettingsWithSources } from 'src/utils/settings/settings.js'
import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'

const savedConfigDir = process.env.FOOL_CONFIG_DIR
const savedCwd = process.cwd()

const writeJson = (path: string, content: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(content))
}

const setup = ({
  user,
  project,
  local,
}: {
  user?: unknown
  project?: unknown
  local?: unknown
}) => {
  const configDir = mkdtempSync(join(tmpdir(), 'fool-user-'))
  const projectDir = mkdtempSync(join(tmpdir(), 'fool-project-'))
  if (user !== undefined) {
    writeJson(join(configDir, 'settings.json'), user)
  }
  if (project !== undefined) {
    writeJson(join(projectDir, '.fool', 'settings.json'), project)
  }
  if (local !== undefined) {
    writeJson(join(projectDir, '.fool', 'settings.local.json'), local)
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

describe('settings merge', () => {
  test('the local settings win over the project and user settings', () => {
    setup({
      user: { model: 'user-model' },
      project: { model: 'project-model' },
      local: { model: 'local-model' },
    })
    const { effective } = getSettingsWithSources()
    expect(effective.model).toBe('local-model')
  })

  test('the project settings win over the user settings', () => {
    setup({
      user: { model: 'user-model' },
      project: { model: 'project-model' },
    })
    const { effective } = getSettingsWithSources()
    expect(effective.model).toBe('project-model')
  })

  test('arrays are concatenated across the sources', () => {
    setup({
      user: { permissions: { allow: ['Bash(user)'] } },
      project: { permissions: { allow: ['Bash(project)'] } },
      local: { permissions: { allow: ['Bash(user)', 'Bash(local)'] } },
    })
    const { effective } = getSettingsWithSources()
    expect(effective.permissions?.allow).toEqual([
      'Bash(user)',
      'Bash(project)',
      'Bash(local)',
    ])
  })

  test('reports which sources contributed', () => {
    setup({
      user: { model: 'user-model' },
      project: { model: 'project-model' },
    })
    const { sources } = getSettingsWithSources()
    const names = sources.map(s => s.source)
    expect(names).toContain('userSettings')
    expect(names).toContain('projectSettings')
  })

  test('a source without settings is not reported', () => {
    setup({ user: { model: 'user-model' } })
    const { sources } = getSettingsWithSources()
    expect(sources.map(s => s.source)).toEqual(['userSettings'])
  })
})
