/**
 * Bash security helpers (src/tools/BashTool/bashSecurity.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  hasSafeHeredocSubstitution,
  stripSafeHeredocSubstitutions,
} from 'src/tools/BashTool/bashSecurity.js'

describe('stripSafeHeredocSubstitutions', () => {
  test('strips a quoted heredoc substitution', () => {
    const command = "echo $(cat <<'EOF'\nhello\nEOF\n)"
    expect(stripSafeHeredocSubstitutions(command)).toBe('echo ')
  })

  test('strips several substitutions', () => {
    const command =
      "echo $(cat <<'A'\n1\nA\n) $(cat <<'B'\n2\nB\n)"
    expect(stripSafeHeredocSubstitutions(command)).toBe('echo  ')
  })

  test('ignores an unquoted delimiter', () => {
    const command = 'echo $(cat <<EOF\nhello\nEOF\n)'
    expect(stripSafeHeredocSubstitutions(command)).toBeNull()
  })

  test('ignores a heredoc that is not inside a substitution', () => {
    const command = "cat <<'EOF'\nhello\nEOF\n"
    expect(stripSafeHeredocSubstitutions(command)).toBeNull()
  })

  test('ignores a command without a heredoc', () => {
    expect(stripSafeHeredocSubstitutions('echo hi')).toBeNull()
  })
})

describe('hasSafeHeredocSubstitution', () => {
  test('is true for a well-formed heredoc substitution', () => {
    expect(hasSafeHeredocSubstitution("echo $(cat <<'EOF'\nhello\nEOF\n)")).toBe(
      true,
    )
  })

  test('is false otherwise', () => {
    expect(hasSafeHeredocSubstitution('echo hi')).toBe(false)
    expect(
      hasSafeHeredocSubstitution("cat <<'EOF'\nhello\nEOF\n"),
    ).toBe(false)
  })
})
