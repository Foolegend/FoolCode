/**
 * Bash command analysis for the permission system (src/utils/bash/ast.ts).
 *
 * `parseForSecurityFromAst` turns a command into a flat list of simple
 * commands; `checkSemantics` rejects the ones that tokenize fine but are
 * dangerous by name or argument content.
 */
import { describe, expect, test } from 'bun:test'

import {
  checkSemantics,
  type SemanticCheckResult,
  type SimpleCommand,
  parseForSecurity,
  parseForSecurityFromAst,
} from 'src/utils/bash/ast.js'
import { getParserModule } from 'src/utils/bash/bashParser.js'
import type { TsNode } from 'src/utils/bash/bashParser.js'

const analyze = (command: string) => {
  const ast = getParserModule()!.parse(command) as TsNode
  return parseForSecurityFromAst(command, ast)
}

const simple = (argv: string[]): SimpleCommand => ({
  argv,
  envVars: [],
  redirects: [],
  text: argv.join(' '),
})

/** `strict: false` does not narrow on a boolean discriminant, so narrow with `in`. */
const rejectionReason = (result: SemanticCheckResult): string => {
  expect(result.ok).toBe(false)
  if ('reason' in result) return result.reason
  throw new Error('expected the command to be rejected')
}

describe('parseForSecurityFromAst', () => {
  test('extracts a simple command', () => {
    const result = analyze('echo hi')
    expect(result.kind).toBe('simple')
    if (result.kind !== 'simple') return
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0]?.argv).toEqual(['echo', 'hi'])
    expect(result.commands[0]?.text).toBe('echo hi')
  })

  test('resolves quotes in the arguments', () => {
    const result = analyze('git commit -m "hello world"')
    if (result.kind !== 'simple') throw new Error('expected simple')
    expect(result.commands[0]?.argv).toEqual(['git', 'commit', '-m', 'hello world'])
  })

  test('collects leading environment assignments', () => {
    const result = analyze('FOO=1 npm run build')
    if (result.kind !== 'simple') throw new Error('expected simple')
    expect(result.commands[0]?.envVars).toEqual([{ name: 'FOO', value: '1' }])
    expect(result.commands[0]?.argv).toEqual(['npm', 'run', 'build'])
  })

  test('splits a pipeline into several commands', () => {
    const result = analyze('cat a.txt | grep x')
    if (result.kind !== 'simple') throw new Error('expected simple')
    expect(result.commands.map(c => c.argv)).toEqual([
      ['cat', 'a.txt'],
      ['grep', 'x'],
    ])
  })

  test('collects redirects', () => {
    const result = analyze('cat a.txt > out.txt')
    if (result.kind !== 'simple') throw new Error('expected simple')
    expect(result.commands[0]?.redirects.length).toBeGreaterThan(0)
    expect(result.commands[0]?.redirects[0]?.op).toBe('>')
  })

  test('refuses command substitution', () => {
    const result = analyze('echo $(whoami)')
    expect(result.kind).toBe('too-complex')
    if (result.kind !== 'too-complex') return
    expect(result.reason).toContain('command_substitution')
  })

  test('refuses control characters', () => {
    const result = analyze('echo hi\u0007')
    expect(result.kind).toBe('too-complex')
    if (result.kind !== 'too-complex') return
    expect(result.reason).toContain('control characters')
  })

  test('refuses unicode whitespace', () => {
    const result = analyze('echo\u00a0hi')
    expect(result.kind).toBe('too-complex')
    if (result.kind !== 'too-complex') return
    expect(result.reason).toContain('Unicode whitespace')
  })

  test('an empty command is trivially simple', async () => {
    const result = await parseForSecurity('')
    expect(result).toEqual({ kind: 'simple', commands: [] })
  })
})

describe('checkSemantics', () => {
  test('accepts ordinary commands', () => {
    expect(checkSemantics([simple(['echo', 'hi'])])).toEqual({ ok: true })
    expect(checkSemantics([simple(['rm', '-rf', '/'])])).toEqual({ ok: true })
  })

  test('rejects eval', () => {
    const result = checkSemantics([simple(['eval', 'echo hi'])])
    expect(result.ok).toBe(false)
  })

  test('rejects an empty command name', () => {
    const result = checkSemantics([simple([''])])
    expect(rejectionReason(result)).toContain('Empty command name')
  })

  test('rejects a fragment that starts with a flag', () => {
    const result = checkSemantics([simple(['-x'])])
    expect(rejectionReason(result)).toContain('incomplete fragment')
  })

  test('rejects a shell keyword used as a command name', () => {
    const result = checkSemantics([simple(['for'])])
    expect(rejectionReason(result)).toContain('Shell keyword')
  })

  describe('wrapper commands', () => {
    test('unwraps timeout and nohup', () => {
      expect(checkSemantics([simple(['timeout', '5', 'echo', 'ok'])])).toEqual({
        ok: true,
      })
      expect(checkSemantics([simple(['timeout', '-k', '5', '10', 'echo', 'ok'])])).toEqual({
        ok: true,
      })
      expect(checkSemantics([simple(['nohup', 'echo', 'ok'])])).toEqual({ ok: true })
    })

    test('checks the command wrapped by nohup', () => {
      const result = checkSemantics([simple(['nohup', 'eval', 'x'])])
      expect(result.ok).toBe(false)
    })

    test('fails closed on an unknown timeout flag', () => {
      const result = checkSemantics([simple(['timeout', '--bogus', '5', 'echo', 'ok'])])
      expect(rejectionReason(result)).toContain('timeout with --bogus flag')
    })

    test('fails closed on a timeout duration it cannot parse', () => {
      const result = checkSemantics([simple(['timeout', '.5', 'echo', 'ok'])])
      expect(rejectionReason(result)).toContain('cannot be statically analyzed')
    })

    test('unwraps env and nice', () => {
      expect(checkSemantics([simple(['env', 'FOO=1', 'echo', 'hi'])])).toEqual({
        ok: true,
      })
      expect(checkSemantics([simple(['nice', '-n', '5', 'echo', 'hi'])])).toEqual({
        ok: true,
      })
    })

    test('fails closed on env -S', () => {
      const result = checkSemantics([simple(['env', '-S', 'echo hi'])])
      expect(rejectionReason(result)).toContain('env with -S flag')
    })

    test('fails closed on a nice argument with expansion', () => {
      const result = checkSemantics([simple(['nice', '$((0-5))', 'echo', 'hi'])])
      expect(rejectionReason(result)).toContain('contains expansion')
    })

    test('fails closed on an unknown stdbuf flag', () => {
      expect(checkSemantics([simple(['stdbuf', '-o0', 'echo', 'hi'])])).toEqual({
        ok: true,
      })
      const result = checkSemantics([simple(['stdbuf', '--output', '0', 'echo', 'hi'])])
      expect(result.ok).toBe(false)
    })
  })

  describe('array subscripts', () => {
    test('rejects a subscript in a printf -v operand', () => {
      const result = checkSemantics([simple(['printf', '-v', 'a[$(id)]'])])
      expect(rejectionReason(result)).toContain('array subscript')
    })

    test('rejects a subscript in a read operand', () => {
      const result = checkSemantics([simple(['read', 'a[$(id)]'])])
      expect(rejectionReason(result)).toContain('array subscript')
    })
  })
})
