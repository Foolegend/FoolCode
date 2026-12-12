/**
 * Shell permission rule matching (src/utils/permissions/shellRuleMatching.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  hasWildcards,
  matchWildcardPattern,
  parsePermissionRule,
  permissionRuleExtractPrefix,
  suggestionForExactCommand,
  suggestionForPrefix,
} from 'src/utils/permissions/shellRuleMatching.js'

describe('permissionRuleExtractPrefix', () => {
  test('extracts the prefix of the legacy :* syntax', () => {
    expect(permissionRuleExtractPrefix('npm:*')).toBe('npm')
    expect(permissionRuleExtractPrefix('git commit:*')).toBe('git commit')
  })

  test('returns null without the legacy syntax', () => {
    expect(permissionRuleExtractPrefix('npm')).toBeNull()
    expect(permissionRuleExtractPrefix('npm:*:x')).toBeNull()
  })
})

describe('hasWildcards', () => {
  test('detects an unescaped asterisk', () => {
    expect(hasWildcards('git *')).toBe(true)
    expect(hasWildcards('* run *')).toBe(true)
  })

  test('ignores an escaped asterisk', () => {
    expect(hasWildcards('echo \\*')).toBe(false)
    expect(hasWildcards('echo \\\\*')).toBe(true)
  })

  test('the legacy :* syntax is not a wildcard', () => {
    expect(hasWildcards('npm:*')).toBe(false)
  })
})

describe('matchWildcardPattern', () => {
  test('matches a wildcard in the middle', () => {
    expect(matchWildcardPattern('npm run *', 'npm run build')).toBe(true)
    expect(matchWildcardPattern('npm run *', 'npm test')).toBe(false)
  })

  test('matches the whole string, not a prefix', () => {
    expect(matchWildcardPattern('npm run build', 'npm run build')).toBe(true)
    expect(matchWildcardPattern('npm run build', 'npm run build && rm -rf /')).toBe(
      false,
    )
  })

  test('a trailing " *" also matches the bare command', () => {
    expect(matchWildcardPattern('git *', 'git')).toBe(true)
    expect(matchWildcardPattern('git *', 'git add')).toBe(true)
  })

  test('a trailing wildcard with other wildcards stays strict', () => {
    expect(matchWildcardPattern('* run *', 'npm run')).toBe(false)
    expect(matchWildcardPattern('* run *', 'npm run build')).toBe(true)
  })

  test('an escaped asterisk matches a literal asterisk', () => {
    expect(matchWildcardPattern('echo \\*', 'echo *')).toBe(true)
    expect(matchWildcardPattern('echo \\*', 'echo hi')).toBe(false)
  })

  test('regex metacharacters in the pattern are literal', () => {
    expect(matchWildcardPattern('echo a.b', 'echo a.b')).toBe(true)
    expect(matchWildcardPattern('echo a.b', 'echo axb')).toBe(false)
  })

  test('can match case-insensitively', () => {
    expect(matchWildcardPattern('NPM *', 'npm run build')).toBe(false)
    expect(matchWildcardPattern('NPM *', 'npm run build', true)).toBe(true)
  })
})

describe('parsePermissionRule', () => {
  test('parses the legacy prefix syntax', () => {
    expect(parsePermissionRule('npm:*')).toEqual({ type: 'prefix', prefix: 'npm' })
  })

  test('parses a wildcard rule', () => {
    expect(parsePermissionRule('npm run *')).toEqual({
      type: 'wildcard',
      pattern: 'npm run *',
    })
  })

  test('parses an exact rule', () => {
    expect(parsePermissionRule('npm run build')).toEqual({
      type: 'exact',
      command: 'npm run build',
    })
  })
})

describe('permission suggestions', () => {
  test('suggests an exact rule', () => {
    expect(suggestionForExactCommand('Bash', 'npm run build')).toEqual([
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm run build' }],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ])
  })

  test('suggests a prefix rule', () => {
    expect(suggestionForPrefix('Bash', 'npm')).toEqual([
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm:*' }],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ])
  })
})
