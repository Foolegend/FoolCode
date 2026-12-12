/**
 * Bash permission helpers (src/tools/BashTool/bashPermissions.ts).
 *
 * Only the pure normalization helpers are covered here — the full permission
 * flow needs the classifier and a tool context.
 */
import { describe, expect, test } from 'bun:test'

import {
  commandHasAnyCd,
  getFirstWordPrefix,
  getSimpleCommandPrefix,
  isNormalizedCdCommand,
  isNormalizedGitCommand,
  MAX_SUBCOMMANDS_FOR_SECURITY_CHECK,
  MAX_SUGGESTED_RULES_FOR_COMPOUND,
  stripAllLeadingEnvVars,
  stripSafeWrappers,
  stripWrappersFromArgv,
} from 'src/tools/BashTool/bashPermissions.js'

describe('getSimpleCommandPrefix', () => {
  test('takes the command and its subcommand', () => {
    expect(getSimpleCommandPrefix('git commit -m "fix"')).toBe('git commit')
    expect(getSimpleCommandPrefix('npm run build')).toBe('npm run')
    expect(getSimpleCommandPrefix('npm run')).toBe('npm run')
  })

  test('skips a safe env var', () => {
    expect(getSimpleCommandPrefix('NODE_ENV=prod npm run build')).toBe('npm run')
  })

  test('refuses an unsafe env var', () => {
    expect(getSimpleCommandPrefix('MY_VAR=1 npm run build')).toBeNull()
    expect(getSimpleCommandPrefix('ANTHROPIC_MODEL=x npm run build')).toBeNull()
  })

  test('refuses when the second token is not a subcommand', () => {
    expect(getSimpleCommandPrefix('ls -la')).toBeNull() // flag
    expect(getSimpleCommandPrefix('cat file.txt')).toBeNull() // filename
    expect(getSimpleCommandPrefix('chmod 755 file')).toBeNull() // number
    expect(getSimpleCommandPrefix('/usr/bin/env')).toBeNull() // path
  })

  test('refuses a single command', () => {
    expect(getSimpleCommandPrefix('npm')).toBeNull()
    expect(getSimpleCommandPrefix('')).toBeNull()
  })
})

describe('getFirstWordPrefix', () => {
  test('takes the first word', () => {
    expect(getFirstWordPrefix('rm -rf /')).toBe('rm')
    expect(getFirstWordPrefix('node script.js')).toBe('node')
  })

  test('skips a safe env var', () => {
    expect(getFirstWordPrefix('NODE_ENV=prod npm test')).toBe('npm')
  })

  test('refuses an unsafe env var', () => {
    expect(getFirstWordPrefix('MY_VAR=1 rm x')).toBeNull()
  })

  test('refuses a bare shell or wrapper', () => {
    expect(getFirstWordPrefix('bash -c x')).toBeNull()
    expect(getFirstWordPrefix('sh -c x')).toBeNull()
    expect(getFirstWordPrefix('env ls')).toBeNull()
    expect(getFirstWordPrefix('sudo ls')).toBeNull()
  })

  test('refuses a path or flag', () => {
    expect(getFirstWordPrefix('./script.sh')).toBeNull()
    expect(getFirstWordPrefix('-rf')).toBeNull()
  })
})

describe('stripSafeWrappers', () => {
  test('strips timeout with its flags and duration', () => {
    expect(stripSafeWrappers('timeout 5 ls -la')).toBe('ls -la')
    expect(stripSafeWrappers('timeout -k 5 10 ls')).toBe('ls')
  })

  test('strips the other safe wrappers', () => {
    expect(stripSafeWrappers('nohup ls')).toBe('ls')
    expect(stripSafeWrappers('time ls')).toBe('ls')
    expect(stripSafeWrappers('nice -n 5 ls')).toBe('ls')
    expect(stripSafeWrappers('nice -5 ls')).toBe('ls')
    expect(stripSafeWrappers('time nice -n 5 ls')).toBe('ls')
  })

  test('strips safe env vars but keeps unsafe ones', () => {
    expect(stripSafeWrappers('NODE_ENV=prod ls')).toBe('ls')
    expect(stripSafeWrappers('MY_VAR=1 ls')).toBe('MY_VAR=1 ls')
  })

  test('drops comment lines', () => {
    expect(stripSafeWrappers('# comment\necho hi')).toBe('echo hi')
  })

  test('does not strip a wrapper across a newline', () => {
    // \n is a command separator in bash; stripping here would hide the
    // second command from the permission check.
    expect(stripSafeWrappers('timeout 5\nrm -rf /')).toBe('timeout 5\nrm -rf /')
  })
})

describe('stripWrappersFromArgv', () => {
  test('strips timeout and nohup', () => {
    expect(stripWrappersFromArgv(['timeout', '5', 'ls'])).toEqual(['ls'])
    expect(stripWrappersFromArgv(['nohup', 'echo', 'hi'])).toEqual([
      'echo',
      'hi',
    ])
  })

  test('leaves a plain argv alone', () => {
    expect(stripWrappersFromArgv(['ls', '-la'])).toEqual(['ls', '-la'])
  })
})

describe('stripAllLeadingEnvVars', () => {
  test('strips every leading assignment', () => {
    expect(stripAllLeadingEnvVars('FOO=1 ls')).toBe('ls')
    expect(stripAllLeadingEnvVars('FOO=1 BAR=2 ls')).toBe('ls')
  })

  test('handles quoted values', () => {
    expect(stripAllLeadingEnvVars('FOO="a b" ls')).toBe('ls')
    expect(stripAllLeadingEnvVars("FOO='a b' ls")).toBe('ls')
  })

  test('stops at a blocklisted variable', () => {
    expect(
      stripAllLeadingEnvVars('FOO=1 ANTHROPIC_X=y ls', /^FOO$/),
    ).toBe('FOO=1 ANTHROPIC_X=y ls')
  })

  test('leaves a plain command alone', () => {
    expect(stripAllLeadingEnvVars('ls')).toBe('ls')
  })
})

describe('isNormalizedGitCommand', () => {
  test('recognizes git after normalization', () => {
    expect(isNormalizedGitCommand('git status')).toBe(true)
    expect(isNormalizedGitCommand('git')).toBe(true)
    expect(isNormalizedGitCommand('timeout 5 git status')).toBe(true)
    expect(isNormalizedGitCommand('xargs git log')).toBe(true)
  })

  test('rejects other commands', () => {
    expect(isNormalizedGitCommand('ls')).toBe(false)
    expect(isNormalizedGitCommand('gitlab')).toBe(false)
  })
})

describe('isNormalizedCdCommand', () => {
  test('recognizes the directory-changing builtins', () => {
    expect(isNormalizedCdCommand('cd /tmp')).toBe(true)
    expect(isNormalizedCdCommand('pushd /tmp')).toBe(true)
    expect(isNormalizedCdCommand('popd')).toBe(true)
  })

  test('recognizes cd behind a safe wrapper', () => {
    expect(isNormalizedCdCommand('timeout 5 cd /tmp')).toBe(true)
  })

  test('does not see through an env var it will not strip', () => {
    // ANTHROPIC_MODEL is not in this module's safe allowlist, so the env var
    // stays and the command does not start with `cd`.
    expect(isNormalizedCdCommand('ANTHROPIC_MODEL=x cd /tmp')).toBe(false)
  })

  test('rejects other commands', () => {
    expect(isNormalizedCdCommand('ls')).toBe(false)
  })
})

describe('commandHasAnyCd', () => {
  test('finds a cd in a compound command', () => {
    expect(commandHasAnyCd('cd /tmp && ls')).toBe(true)
  })

  test('is false without a cd', () => {
    expect(commandHasAnyCd('ls')).toBe(false)
  })
})

describe('limits', () => {
  test('caps the subcommand security check', () => {
    expect(MAX_SUBCOMMANDS_FOR_SECURITY_CHECK).toBe(50)
  })

  test('caps the suggested compound rules', () => {
    expect(MAX_SUGGESTED_RULES_FOR_COMPOUND).toBe(5)
  })
})
