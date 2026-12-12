/**
 * Markdown frontmatter parsing (src/utils/frontmatterParser.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  coerceDescriptionToString,
  parseBooleanFrontmatter,
  parseFrontmatter,
  parsePositiveIntFromFrontmatter,
  parseShellFrontmatter,
  splitPathInFrontmatter,
} from 'src/utils/frontmatterParser.js'

describe('parseFrontmatter', () => {
  test('splits frontmatter from the content', () => {
    const result = parseFrontmatter('---\nname: my-skill\n---\nBody text\n')
    expect(result.frontmatter.name).toBe('my-skill')
    expect(result.content).toBe('Body text\n')
  })

  test('returns the whole document when there is no frontmatter', () => {
    const result = parseFrontmatter('# Title\n\nBody\n')
    expect(result.frontmatter).toEqual({})
    expect(result.content).toBe('# Title\n\nBody\n')
  })

  test('parses lists and booleans', () => {
    const result = parseFrontmatter('---\nallowed-tools:\n  - Bash\n  - Read\n---\n')
    expect(result.frontmatter['allowed-tools']).toEqual(['Bash', 'Read'])
  })

  test('parses a glob pattern with special characters', () => {
    const result = parseFrontmatter('---\npaths: src/*.{ts,tsx}\n---\n')
    expect(result.frontmatter.paths).toBe('src/*.{ts,tsx}')
  })

  test('survives invalid YAML', () => {
    const result = parseFrontmatter('---\n: : :\n---\nbody\n')
    expect(result.content).toBe('body\n')
  })
})

describe('splitPathInFrontmatter', () => {
  test('splits a comma-separated list', () => {
    expect(splitPathInFrontmatter('a, b')).toEqual(['a', 'b'])
  })

  test('does not split inside braces', () => {
    expect(splitPathInFrontmatter('a, src/*.{ts,tsx}')).toEqual([
      'a',
      'src/*.ts',
      'src/*.tsx',
    ])
  })

  test('expands nested brace groups', () => {
    expect(splitPathInFrontmatter('{a,b}/{c,d}')).toEqual([
      'a/c',
      'a/d',
      'b/c',
      'b/d',
    ])
  })

  test('accepts a list', () => {
    expect(splitPathInFrontmatter(['a', 'src/*.{ts,tsx}'])).toEqual([
      'a',
      'src/*.ts',
      'src/*.tsx',
    ])
  })

  test('returns an empty list for an empty input', () => {
    expect(splitPathInFrontmatter('')).toEqual([])
  })
})

describe('parsePositiveIntFromFrontmatter', () => {
  test('parses numbers and numeric strings', () => {
    expect(parsePositiveIntFromFrontmatter(5)).toBe(5)
    expect(parsePositiveIntFromFrontmatter('5')).toBe(5)
  })

  test('rejects zero, negatives and garbage', () => {
    expect(parsePositiveIntFromFrontmatter(0)).toBeUndefined()
    expect(parsePositiveIntFromFrontmatter(-1)).toBeUndefined()
    expect(parsePositiveIntFromFrontmatter('abc')).toBeUndefined()
    expect(parsePositiveIntFromFrontmatter(undefined)).toBeUndefined()
    expect(parsePositiveIntFromFrontmatter(null)).toBeUndefined()
  })
})

describe('coerceDescriptionToString', () => {
  test('trims strings', () => {
    expect(coerceDescriptionToString('  hello  ')).toBe('hello')
  })

  test('coerces primitives', () => {
    expect(coerceDescriptionToString(42)).toBe('42')
    expect(coerceDescriptionToString(true)).toBe('true')
  })

  test('rejects empty and non-scalar values', () => {
    expect(coerceDescriptionToString('')).toBeNull()
    expect(coerceDescriptionToString('   ')).toBeNull()
    expect(coerceDescriptionToString(null)).toBeNull()
    expect(coerceDescriptionToString(undefined)).toBeNull()
    expect(coerceDescriptionToString(['a'])).toBeNull()
    expect(coerceDescriptionToString({ a: 1 })).toBeNull()
  })
})

describe('parseBooleanFrontmatter', () => {
  test('only accepts literal true', () => {
    expect(parseBooleanFrontmatter(true)).toBe(true)
    expect(parseBooleanFrontmatter('true')).toBe(true)
    expect(parseBooleanFrontmatter('TRUE')).toBe(false)
    expect(parseBooleanFrontmatter('1')).toBe(false)
    expect(parseBooleanFrontmatter(false)).toBe(false)
  })
})

describe('parseShellFrontmatter', () => {
  test('accepts the supported shells', () => {
    expect(parseShellFrontmatter('bash', 'x.md')).toBe('bash')
    expect(parseShellFrontmatter('PowerShell', 'x.md')).toBe('powershell')
  })

  test('falls back to undefined for unknown or missing values', () => {
    expect(parseShellFrontmatter(undefined, 'x.md')).toBeUndefined()
    expect(parseShellFrontmatter('', 'x.md')).toBeUndefined()
    expect(parseShellFrontmatter('fish', 'x.md')).toBeUndefined()
  })
})
