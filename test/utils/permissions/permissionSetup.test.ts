/**
 * Permission setup checks (src/utils/permissions/permissionSetup.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  findOverlyBroadBashPermissions,
  isDangerousBashPermission,
  isDangerousPowerShellPermission,
  isDangerousTaskPermission,
  isOverlyBroadBashAllowRule,
  parseToolListFromCLI,
} from 'src/utils/permissions/permissionSetup.js'

describe('isDangerousBashPermission', () => {
  test('flags a tool-level allow', () => {
    expect(isDangerousBashPermission('Bash', undefined)).toBe(true)
    expect(isDangerousBashPermission('Bash', '')).toBe(true)
    expect(isDangerousBashPermission('Bash', '*')).toBe(true)
  })

  test('flags an interpreter prefix rule', () => {
    expect(isDangerousBashPermission('Bash', 'python:*')).toBe(true)
    expect(isDangerousBashPermission('Bash', 'python*')).toBe(true)
    expect(isDangerousBashPermission('Bash', 'node:*')).toBe(true)
    expect(isDangerousBashPermission('Bash', 'npx:*')).toBe(true)
  })

  test('does not flag a specific command', () => {
    expect(isDangerousBashPermission('Bash', 'git status')).toBe(false)
    expect(isDangerousBashPermission('Bash', 'npm run test')).toBe(false)
  })

  test('ignores other tools', () => {
    expect(isDangerousBashPermission('Read', undefined)).toBe(false)
    expect(isDangerousBashPermission('PowerShell', '*')).toBe(false)
  })
})

describe('isDangerousPowerShellPermission', () => {
  test('flags a tool-level allow', () => {
    expect(isDangerousPowerShellPermission('PowerShell', undefined)).toBe(true)
    expect(isDangerousPowerShellPermission('PowerShell', '*')).toBe(true)
  })

  test('flags an interpreter or evaluator rule', () => {
    expect(isDangerousPowerShellPermission('PowerShell', 'node:*')).toBe(true)
    expect(isDangerousPowerShellPermission('PowerShell', 'iex:*')).toBe(true)
    expect(isDangerousPowerShellPermission('PowerShell', 'powershell:*')).toBe(true)
  })

  test('does not flag a read-only cmdlet', () => {
    expect(isDangerousPowerShellPermission('PowerShell', 'Get-Process')).toBe(false)
  })

  test('ignores other tools', () => {
    expect(isDangerousPowerShellPermission('Bash', undefined)).toBe(false)
  })
})

describe('isDangerousTaskPermission', () => {
  test('flags the agent tool', () => {
    expect(isDangerousTaskPermission('Agent', undefined)).toBe(true)
    expect(isDangerousTaskPermission('Task', undefined)).toBe(true)
  })

  test('ignores other tools', () => {
    expect(isDangerousTaskPermission('Bash', undefined)).toBe(false)
  })
})

describe('isOverlyBroadBashAllowRule', () => {
  test('flags a rule without content', () => {
    expect(isOverlyBroadBashAllowRule({ toolName: 'Bash' })).toBe(true)
  })

  test('does not flag a rule with content', () => {
    expect(
      isOverlyBroadBashAllowRule({ toolName: 'Bash', ruleContent: 'git status' }),
    ).toBe(false)
  })
})

describe('findOverlyBroadBashPermissions', () => {
  test('finds an overly broad rule in the settings', () => {
    const found = findOverlyBroadBashPermissions(
      [
        {
          source: 'userSettings',
          ruleBehavior: 'allow',
          ruleValue: { toolName: 'Bash' },
        },
      ],
      [],
    )
    expect(found).toHaveLength(1)
    expect(found[0]?.ruleDisplay).toBe('Bash(*)')
  })

  test('finds an overly broad rule on the command line', () => {
    const found = findOverlyBroadBashPermissions([], ['Bash'])
    expect(found).toHaveLength(1)
    expect(found[0]?.source).toBe('cliArg')
    expect(found[0]?.sourceDisplay).toBe('--allowed-tools')
  })

  test('ignores narrow rules', () => {
    const found = findOverlyBroadBashPermissions(
      [
        {
          source: 'userSettings',
          ruleBehavior: 'allow',
          ruleValue: { toolName: 'Bash', ruleContent: 'git status' },
        },
      ],
      ['Bash(git:*)'],
    )
    expect(found).toEqual([])
  })
})

describe('parseToolListFromCLI', () => {
  test('keeps the tool specs', () => {
    expect(parseToolListFromCLI(['Bash', 'Bash(git:*)'])).toEqual([
      'Bash',
      'Bash(git:*)',
    ])
  })

  test('splits a comma-separated list', () => {
    expect(parseToolListFromCLI(['Read,Write'])).toEqual(['Read', 'Write'])
  })

  test('ignores empty entries', () => {
    expect(parseToolListFromCLI([])).toEqual([])
    expect(parseToolListFromCLI([''])).toEqual([])
  })

  test('keeps a parenthesized rule together', () => {
    expect(parseToolListFromCLI(['Bash(git commit:*)'])).toEqual([
      'Bash(git commit:*)',
    ])
  })
})
