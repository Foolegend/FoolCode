/**
 * Phone bridge CLI launcher (phone-bridge/cli-session.ts).
 *
 * Covers the pure parts: .env parsing, bun executable resolution, and the
 * CLI invocation/env built from the session options. The process loop itself
 * needs a real CLI and is covered by the manual bridge run.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CliSession,
  readEnvFile,
  resolveBunCommand,
  resolveBunPath,
} from '../../phone-bridge/cli-session.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'fool-bridge-'))

const writeTemp = (dir: string, name: string, content: string) => {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

describe('readEnvFile', () => {
  test('parses simple assignments and skips comments', () => {
    const dir = tempDir()
    const path = writeTemp(
      dir,
      '.env',
      [
        '# leading comment',
        '',
        'FOO=bar',
        'BAZ=qux',
        'EMPTY=',
      ].join('\n'),
    )
    expect(readEnvFile(path)).toEqual({ FOO: 'bar', BAZ: 'qux', EMPTY: '' })
  })

  test('strips an export prefix', () => {
    const dir = tempDir()
    const path = writeTemp(dir, '.env', 'export FOO=bar\n')
    expect(readEnvFile(path)).toEqual({ FOO: 'bar' })
  })

  test('keeps quoted values including spaces', () => {
    const dir = tempDir()
    const path = writeTemp(
      dir,
      '.env',
      'A="hello world"\nB=\'single quoted\'\n',
    )
    expect(readEnvFile(path)).toEqual({
      A: 'hello world',
      B: 'single quoted',
    })
  })

  test('unescapes newlines in double-quoted values', () => {
    const dir = tempDir()
    const path = writeTemp(dir, '.env', 'KEY="line1\\nline2"\n')
    expect(readEnvFile(path).KEY).toBe('line1\nline2')
  })

  test('strips an inline comment from an unquoted value', () => {
    const dir = tempDir()
    const path = writeTemp(dir, '.env', 'FOO=bar # trailing\n')
    expect(readEnvFile(path)).toEqual({ FOO: 'bar' })
  })

  test('skips invalid keys and malformed lines', () => {
    const dir = tempDir()
    const path = writeTemp(dir, '.env', '1BAD=x\nNOEQUALS\nGOOD=y\n')
    expect(readEnvFile(path)).toEqual({ GOOD: 'y' })
  })

  test('is empty for a missing file', () => {
    expect(readEnvFile(join(tempDir(), 'nope.env'))).toEqual({})
  })
})

describe('resolveBunPath', () => {
  const saved = { FOOLCODE_BUN: process.env.FOOLCODE_BUN }

  afterEach(() => {
    if (saved.FOOLCODE_BUN === undefined) delete process.env.FOOLCODE_BUN
    else process.env.FOOLCODE_BUN = saved.FOOLCODE_BUN
  })

  test('keeps an absolute or explicit path', () => {
    expect(resolveBunPath('C:\\tools\\bun.exe')).toBe('C:\\tools\\bun.exe')
    expect(resolveBunPath('/usr/local/bin/bun')).toBe('/usr/local/bin/bun')
    expect(resolveBunPath('./bun')).toBe('./bun')
  })

  test('falls back to FOOLCODE_BUN when the bare name is not on PATH', () => {
    const dir = tempDir()
    const fake = writeTemp(dir, 'bun-fake', '')
    process.env.FOOLCODE_BUN = fake
    // A name that will not be found on PATH.
    expect(resolveBunPath('definitely-not-a-real-bun-binary')).toBe(fake)
  })
})

describe('resolveBunCommand', () => {
  test('runs a non-.cmd executable directly', () => {
    const launch = resolveBunCommand('/usr/bin/bun', ['--version'])
    expect(launch).toEqual({
      file: '/usr/bin/bun',
      args: ['--version'],
      useShell: false,
    })
  })

  test('wraps a Windows .cmd shim through the shell', () => {
    if (process.platform !== 'win32') {
      // The .cmd branch is Windows-only; assert the direct path elsewhere.
      expect(resolveBunCommand('/usr/bin/bun.cmd', ['a b']).useShell).toBe(false)
      return
    }
    const launch = resolveBunCommand('C:\\tools\\bun.cmd', ['--version', 'a b'])
    expect(launch.useShell).toBe(true)
    expect(launch.args).toEqual([])
    expect(launch.file).toContain('bun.cmd')
    // Arguments with spaces are quoted for cmd.exe.
    expect(launch.file).toContain('"a b"')
  })
})

describe('CliSession.buildArgs', () => {
  test('uses the bundle when it exists', () => {
    const dir = tempDir()
    const bundle = writeTemp(dir, 'foolcode.js', '// bundle')
    const session = new CliSession({ cwd: dir, bundlePath: bundle })
    const args = session.buildArgs()
    expect(args[0]).toBe(bundle)
    expect(args).toContain('--print')
    expect(args).toContain('--input-format')
    expect(args).toContain('stream-json')
    expect(args).toContain('--permission-prompt-tool')
    expect(args).toContain('stdio')
  })

  test('falls back to the source entry with a preload', () => {
    const dir = tempDir()
    const entry = writeTemp(dir, 'cli.tsx', '')
    const preload = writeTemp(dir, 'preload.ts', '')
    const session = new CliSession({
      cwd: dir,
      bundlePath: join(dir, 'missing.js'),
      sourceEntry: entry,
      preloadPath: preload,
    })
    const args = session.buildArgs()
    expect(args.slice(0, 3)).toEqual(['--preload', preload, entry])
  })

  test('throws when there is no CLI to run', () => {
    const dir = tempDir()
    const session = new CliSession({ cwd: dir, bundlePath: join(dir, 'nope.js') })
    expect(() => session.buildArgs()).toThrow(/No FoolCode CLI available/)
  })

  test('appends the optional flags', () => {
    const dir = tempDir()
    const bundle = writeTemp(dir, 'foolcode.js', '')
    const session = new CliSession({
      cwd: dir,
      bundlePath: bundle,
      permissionMode: 'plan',
      model: 'claude-opus-4-6',
      resume: 'session-1',
      appendSystemPrompt: 'be brief',
      extraArgs: ['--debug'],
    })
    const args = session.buildArgs()
    expect(args).toContain('--permission-mode')
    expect(args).toContain('plan')
    expect(args).toContain('--model')
    expect(args).toContain('claude-opus-4-6')
    expect(args).toContain('--resume')
    expect(args).toContain('session-1')
    expect(args).toContain('--append-system-prompt')
    expect(args).toContain('be brief')
    expect(args).toContain('--debug')
  })

  test('does not pass --permission-mode for the default', () => {
    const dir = tempDir()
    const bundle = writeTemp(dir, 'foolcode.js', '')
    const session = new CliSession({ cwd: dir, bundlePath: bundle })
    expect(session.buildArgs()).not.toContain('--permission-mode')
  })
})

describe('CliSession.buildEnv', () => {
  test('merges the env file and applies explicit overrides', () => {
    const dir = tempDir()
    const envFile = writeTemp(dir, '.env', 'FROM_FILE=1\nOVERRIDDEN=old\n')
    const session = new CliSession({
      cwd: dir,
      envFile,
      env: { OVERRIDDEN: 'new', EXTRA: 'yes' },
    })
    const env = session.buildEnv()
    expect(env.FROM_FILE).toBe('1')
    expect(env.OVERRIDDEN).toBe('new')
    expect(env.EXTRA).toBe('yes')
  })

  test('a null override removes the variable', () => {
    const dir = tempDir()
    const envFile = writeTemp(dir, '.env', 'GONE=1\n')
    const session = new CliSession({ cwd: dir, envFile, env: { GONE: null } })
    expect(session.buildEnv().GONE).toBeUndefined()
  })

  test('always disables color and enables SDK checkpointing', () => {
    const dir = tempDir()
    const session = new CliSession({ cwd: dir })
    const env = session.buildEnv()
    expect(env.FORCE_COLOR).toBe('0')
    expect(env.NO_COLOR).toBe('1')
    expect(env.FOOL_CODE_ENABLE_SDK_FILE_CHECKPOINTING).toBe('1')
  })
})
