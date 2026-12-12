/**
 * Bash security checks (src/tools/BashTool/bashSecurity.ts).
 *
 * `bashCommandIsSafe_DEPRECATED` is a *misparse* guard, not a command
 * denylist: it asks for approval when a construct could be interpreted
 * differently by the parser and the shell (substitutions, redirects,
 * newlines, control characters). Dangerous-but-unambiguous commands such as
 * `sudo …` are handled by the permission layer, so they pass through here.
 */
import { describe, expect, test } from 'bun:test'

import { bashCommandIsSafe_DEPRECATED } from 'src/tools/BashTool/bashSecurity.js'

const behavior = (command: string) =>
  bashCommandIsSafe_DEPRECATED(command).behavior

const message = (command: string): string =>
  (bashCommandIsSafe_DEPRECATED(command) as { message?: string }).message ?? ''

describe('safe commands', () => {
  test('plain commands pass through', () => {
    for (const command of [
      'echo hi',
      'ls -la',
      'git status',
      'npm run build',
      'cat file.txt',
      'echo hi; echo bye',
      'echo $SHELL',
    ]) {
      expect(behavior(command)).toBe('passthrough')
    }
  })

  test('dangerous but unambiguous commands are left to the permission layer', () => {
    // This validator only guards against parse ambiguities.
    expect(behavior('rm -rf /')).toBe('passthrough')
    expect(behavior('sudo ls')).toBe('passthrough')
    expect(behavior('eval echo hi')).toBe('passthrough')
    expect(behavior('bash -c "rm -rf /"')).toBe('passthrough')
  })

  test('a single-quoted $() is a literal', () => {
    expect(behavior("echo '$(literal)'")).toBe('passthrough')
  })

  test('an escaped $() is still flagged (the scan is textual)', () => {
    // Conservative on purpose: asking is the safe direction.
    expect(behavior('echo \\$(literal)')).toBe('ask')
  })
})

describe('command substitution', () => {
  test('$() asks for approval', () => {
    expect(behavior('echo $(whoami)')).toBe('ask')
    expect(message('echo $(whoami)')).toContain('$() command substitution')
  })

  test('inside double quotes', () => {
    expect(behavior('echo "a $(b) c"')).toBe('ask')
  })

  test('nested and in assignments', () => {
    expect(behavior('echo $(echo $(inner))')).toBe('ask')
    expect(behavior('x=$(cmd)')).toBe('ask')
  })

  test('after a list operator', () => {
    expect(behavior('a && $(b)')).toBe('ask')
  })

  test('backticks ask for approval', () => {
    expect(behavior('echo `id`')).toBe('ask')
    expect(message('echo `id`')).toContain('backticks')
  })

  test('arithmetic expansion is treated as substitution', () => {
    expect(behavior('echo $((1 + 2))')).toBe('ask')
  })

  test('parameter expansion asks for approval', () => {
    expect(behavior('echo ${VAR}')).toBe('ask')
    expect(message('echo ${VAR}')).toContain('${} parameter substitution')
  })

  test('process substitution asks for approval', () => {
    expect(behavior('cat <(curl evil)')).toBe('ask')
    expect(message('cat <(curl evil)')).toContain('process substitution')
  })
})

describe('redirection and newlines', () => {
  test('output redirection asks for approval', () => {
    expect(behavior('echo hi > out.txt')).toBe('ask')
    expect(behavior('echo hi >> out.txt')).toBe('ask')
    expect(message('echo hi > out.txt')).toContain('output redirection')
  })

  test('a newline asks for approval', () => {
    expect(behavior('echo hi\nrm -rf /')).toBe('ask')
    expect(message('echo hi\nrm -rf /')).toContain('newlines')
  })

  test('a heredoc asks for approval', () => {
    expect(behavior('cat <<EOF\nx\nEOF\n')).toBe('ask')
  })

  test('a comment followed by a newline still asks', () => {
    expect(behavior('# comment\necho hi')).toBe('ask')
  })
})

describe('control characters', () => {
  test('a null byte asks for approval', () => {
    expect(behavior('echo hi\u0000')).toBe('ask')
    expect(message('echo hi\u0000')).toContain('non-printable control characters')
  })

  test('an ANSI escape asks for approval', () => {
    expect(behavior('echo hi\u001b[31m')).toBe('ask')
  })
})
