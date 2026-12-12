/**
 * Bash permission decision (src/tools/BashTool/bashPermissions.ts).
 *
 * Exercises `bashToolHasPermission` end to end with a minimal tool context:
 * path checks, the misparse guard, and the allow/ask/deny rule layers.
 */
import { afterAll, describe, expect, test } from 'bun:test'

const saved = { nodeEnv: process.env.NODE_ENV }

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

const { bashToolHasPermission } = await import(
  'src/tools/BashTool/bashPermissions.js'
)
const { getEmptyToolPermissionContext } = await import('src/Tool.js')

afterAll(() => {
  if (saved.nodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = saved.nodeEnv
})

type Rules = {
  allow?: string[]
  ask?: string[]
  deny?: string[]
}

const run = async (command: string, rules: Rules = {}) => {
  const state = {
    toolPermissionContext: {
      ...getEmptyToolPermissionContext(),
      ...(rules.allow && { alwaysAllowRules: { userSettings: rules.allow } }),
      ...(rules.ask && { alwaysAskRules: { userSettings: rules.ask } }),
      ...(rules.deny && { alwaysDenyRules: { userSettings: rules.deny } }),
    },
  }
  const context = {
    getAppState: () => state,
    abortController: new AbortController(),
    options: { tools: [] },
  }
  return bashToolHasPermission({ command } as never, context as never)
}

const messageOf = (result: unknown): string =>
  (result as { message?: string }).message ?? ''

describe('safe commands', () => {
  test('everyday read-only commands are allowed', async () => {
    for (const command of ['echo hi', 'ls', 'git status']) {
      expect((await run(command)).behavior).toBe('allow')
    }
  })

  test('an empty command is allowed', async () => {
    expect((await run('')).behavior).toBe('allow')
  })
})

describe('commands that need a prompt', () => {
  test('unknown or side-effecting commands pass through to approval', async () => {
    expect((await run('sudo ls')).behavior).toBe('passthrough')
    expect((await run('npm run build')).behavior).toBe('passthrough')
  })

  test('a dangerous rm target asks', async () => {
    const result = await run('rm -rf /')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('Dangerous rm')
  })

  test('removing a directory inside the project still asks', async () => {
    expect((await run('rm -rf ./build')).behavior).toBe('ask')
  })

  test('changing directory outside the project asks', async () => {
    expect((await run('cd ..')).behavior).toBe('ask')
    expect((await run('cd /tmp')).behavior).toBe('ask')
  })

  test('command substitution asks', async () => {
    const result = await run('echo $(whoami)')
    expect(result.behavior).toBe('ask')
    expect(messageOf(result)).toContain('command substitution')
  })
})

describe('permission rules', () => {
  test('an exact allow rule allows the command', async () => {
    expect(
      (await run('git status', { allow: ['Bash(git status)'] })).behavior,
    ).toBe('allow')
  })

  test('an ask rule forces approval', async () => {
    expect((await run('echo hi', { ask: ['Bash(echo:*)'] })).behavior).toBe('ask')
  })

  test('a deny rule denies the command', async () => {
    const result = await run('echo hi', { deny: ['Bash(echo:*)'] })
    expect(result.behavior).toBe('deny')
  })
})
