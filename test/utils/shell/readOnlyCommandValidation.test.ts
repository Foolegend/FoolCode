/**
 * Read-only command flag validation (src/utils/shell/readOnlyCommandValidation.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  containsVulnerableUncPath,
  type ExternalCommandConfig,
  validateFlagArgument,
  validateFlags,
} from 'src/utils/shell/readOnlyCommandValidation.js'
import { getPlatform } from 'src/utils/platform.js'

const config: ExternalCommandConfig = {
  safeFlags: {
    '--color': 'none',
    '--context': 'number',
    '--include': 'string',
    '-A': 'number',
    '-n': 'none',
  },
}

describe('validateFlagArgument', () => {
  test('validates numbers', () => {
    expect(validateFlagArgument('3', 'number')).toBe(true)
    expect(validateFlagArgument('x', 'number')).toBe(false)
    expect(validateFlagArgument('', 'number')).toBe(false)
  })

  test('accepts any string', () => {
    expect(validateFlagArgument('anything', 'string')).toBe(true)
    expect(validateFlagArgument('', 'string')).toBe(true)
  })

  test('validates a single character', () => {
    expect(validateFlagArgument('x', 'char')).toBe(true)
    expect(validateFlagArgument('xy', 'char')).toBe(false)
  })

  test('validates literal placeholders', () => {
    expect(validateFlagArgument('{}', '{}')).toBe(true)
    expect(validateFlagArgument('x', '{}')).toBe(false)
    expect(validateFlagArgument('EOF', 'EOF')).toBe(true)
    expect(validateFlagArgument('eof', 'EOF')).toBe(false)
  })

  test('rejects a flag that takes no argument', () => {
    expect(validateFlagArgument('x', 'none')).toBe(false)
  })
})

describe('validateFlags', () => {
  test('accepts a known flag', () => {
    expect(validateFlags(['--color'], 0, config)).toBe(true)
  })

  test('rejects an unknown flag', () => {
    expect(validateFlags(['--write'], 0, config)).toBe(false)
  })

  test('rejects a flag whose argument has the wrong type', () => {
    expect(validateFlags(['--context', '3'], 0, config)).toBe(true)
    expect(validateFlags(['--context', 'abc'], 0, config)).toBe(false)
  })

  test('accepts an inline value', () => {
    expect(validateFlags(['--context=3'], 0, config)).toBe(true)
    expect(validateFlags(['--context=abc'], 0, config)).toBe(false)
  })

  test('stops at -- for tools that respect it', () => {
    expect(validateFlags(['--', '--write'], 0, config)).toBe(true)
  })

  test('keeps validating after -- for tools that ignore it', () => {
    expect(
      validateFlags(['--', '--write'], 0, {
        ...config,
        respectsDoubleDash: false,
      }),
    ).toBe(false)
  })

  test('rejects a bundle that contains an argument-taking flag', () => {
    expect(validateFlags(['-nA'], 0, config)).toBe(false)
  })

  test('accepts a bundle of argument-less flags', () => {
    expect(validateFlags(['-nn'], 0, config)).toBe(true)
  })

  test('rejects a bundle with an unknown flag', () => {
    expect(validateFlags(['-nz'], 0, config)).toBe(false)
  })

  test('accepts a grep-style flag with an attached number', () => {
    expect(validateFlags(['-A20'], 0, config, { commandName: 'grep' })).toBe(true)
    expect(validateFlags(['-Axx'], 0, config, { commandName: 'grep' })).toBe(false)
  })

  test('accepts a git numeric shorthand', () => {
    expect(validateFlags(['-5'], 0, config, { commandName: 'git' })).toBe(true)
  })

  test('allows a positional argument but keeps validating the flags after it', () => {
    expect(validateFlags(['file.txt'], 0, config)).toBe(true)
    expect(validateFlags(['file.txt', '--write'], 0, config)).toBe(false)
  })
})

describe('containsVulnerableUncPath', () => {
  test.skipIf(getPlatform() !== 'windows')('detects UNC paths', () => {
    expect(containsVulnerableUncPath('\\\\server\\share')).toBe(true)
    expect(containsVulnerableUncPath('//server/share')).toBe(true)
    expect(containsVulnerableUncPath('\\\\server@SSL\\share')).toBe(true)
    expect(containsVulnerableUncPath('\\\\server\\DavWWWRoot\\path')).toBe(true)
    expect(containsVulnerableUncPath('\\\\192.168.1.1\\share')).toBe(true)
  })

  test.skipIf(getPlatform() !== 'windows')('ignores ordinary paths and URLs', () => {
    expect(containsVulnerableUncPath('C:\\Users\\me\\file.txt')).toBe(false)
    expect(containsVulnerableUncPath('https://example.com/path')).toBe(false)
    expect(containsVulnerableUncPath('/usr/local/bin')).toBe(false)
  })

  test.skipIf(getPlatform() === 'windows')('is always false off Windows', () => {
    expect(containsVulnerableUncPath('\\\\server\\share')).toBe(false)
  })
})
