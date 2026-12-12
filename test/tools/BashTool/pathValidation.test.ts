/**
 * Path constraint validation (src/tools/BashTool/pathValidation.ts).
 *
 * `checkPathConstraints` reads the global config (scratchpad detection), and
 * file paths are formatted with `MACRO.VERSION`. Both are installed here the
 * same way the CLI installs them: MACRO as a global, config isolated in a
 * temp directory.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resetSettingsCache } from 'src/utils/settings/settingsCache.js'

const saved = {
  nodeEnv: process.env.NODE_ENV,
  configDir: process.env.FOOL_CONFIG_DIR,
}

;(globalThis as { MACRO?: unknown }).MACRO = {
  VERSION: '1.0',
  PACKAGE_URL: '',
  NATIVE_PACKAGE_URL: '',
  FEEDBACK_CHANNEL: '',
  BUILD_TIME: '',
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: '',
}
process.env.NODE_ENV = 'test'
process.env.FOOL_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'fool-pathvalidation-'))
resetSettingsCache()

// Imported after the environment is set up.
const { checkPathConstraints, PATH_EXTRACTORS } = await import(
  'src/tools/BashTool/pathValidation.js'
)
const { getEmptyToolPermissionContext } = await import('src/Tool.js')

afterAll(() => {
  if (saved.nodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = saved.nodeEnv
  if (saved.configDir === undefined) delete process.env.FOOL_CONFIG_DIR
  else process.env.FOOL_CONFIG_DIR = saved.configDir
  resetSettingsCache()
})

const cwd = process.cwd()
const context = () => getEmptyToolPermissionContext()

const check = (command: string) =>
  checkPathConstraints({ command } as never, cwd, context())

/** `PermissionResult` is a union; the ask branches all carry a message. */
const messageOf = (result: unknown): string =>
  (result as { message?: string }).message ?? ''

describe('checkPathConstraints', () => {
  test('passes through commands that stay inside the project', () => {
    expect(check('echo hi').behavior).toBe('passthrough')
    expect(check('ls').behavior).toBe('passthrough')
  })

  test('passes through reading a dotfile', () => {
    expect(check('cat .env').behavior).toBe('passthrough')
  })

  test('blocks listing outside the project', () => {
    const result = check('ls /etc')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('/etc')
  })

  test('blocks changing directory outside the project', () => {
    expect(check('cd /etc').behavior).toBe('ask')
    expect(check('cd ..').behavior).toBe('ask')
  })

  test('flags a dangerous rm target', () => {
    const result = check('rm -rf /')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('Dangerous rm')
  })

  test('blocks an rm inside the project by default', () => {
    // Removing files requires an explicit rule even inside the project.
    expect(check('rm -rf ./build').behavior).toBe('ask')
  })

  test('blocks output redirection outside the project', () => {
    const result = check('echo hi > /tmp/x')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('/tmp/x')
  })

  test('blocks writing into .git', () => {
    expect(check('echo hi > .git/config').behavior).toBe('ask')
  })

  test('blocks process substitution', () => {
    const result = check('echo secret > >(tee .git/config)')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('Process substitution')
  })

  test('blocks a find rooted outside the project', () => {
    expect(check('find / -name x').behavior).toBe('ask')
  })
})

describe('PATH_EXTRACTORS', () => {
  test('cd treats all args as one path', () => {
    expect(PATH_EXTRACTORS.cd(['my', 'dir'])).toEqual(['my dir'])
    expect(PATH_EXTRACTORS.cd([])).toHaveLength(1)
  })

  test('ls filters flags and defaults to the current directory', () => {
    expect(PATH_EXTRACTORS.ls(['-la', 'src', '--color'])).toEqual(['src'])
    expect(PATH_EXTRACTORS.ls([])).toEqual(['.'])
  })

  test('find collects search roots', () => {
    expect(PATH_EXTRACTORS.find(['src', '-name', 'x'])).toEqual(['src'])
  })

  test('find treats everything after -- as a path', () => {
    expect(PATH_EXTRACTORS.find(['--', '-weird', 'name'])).toEqual([
      '-weird',
      'name',
    ])
  })
})
