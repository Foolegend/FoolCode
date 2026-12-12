/**
 * Width-aware truncation and wrapping (src/utils/truncate.ts).
 *
 * Widths are terminal columns, so CJK and emoji count as two columns.
 */
import { describe, expect, test } from 'bun:test'

import { stringWidth } from 'src/ink/stringWidth.js'
import {
  truncate,
  truncatePathMiddle,
  truncateStartToWidth,
  truncateToWidth,
  truncateToWidthNoEllipsis,
  wrapText,
} from 'src/utils/truncate.js'

describe('truncateToWidth', () => {
  test('leaves short strings alone', () => {
    expect(truncateToWidth('abc', 10)).toBe('abc')
    expect(truncateToWidth('abc', 3)).toBe('abc')
  })

  test('cuts at the width budget and appends an ellipsis', () => {
    expect(truncateToWidth('abcdef', 4)).toBe('abc…')
    expect(stringWidth(truncateToWidth('abcdef', 4))).toBeLessThanOrEqual(4)
  })

  test('degrades to a bare ellipsis for tiny widths', () => {
    expect(truncateToWidth('abcdef', 1)).toBe('…')
    expect(truncateToWidth('abcdef', 0)).toBe('…')
  })

  test('measures CJK as two columns', () => {
    const result = truncateToWidth('日本語テキスト', 5)
    expect(stringWidth(result)).toBeLessThanOrEqual(5)
    expect(result.endsWith('…')).toBe(true)
  })

  test('never splits a surrogate pair', () => {
    const result = truncateToWidth('👍👍👍', 3)
    expect(result).toBe('👍…')
  })
})

describe('truncateStartToWidth', () => {
  test('keeps the tail of the string', () => {
    expect(truncateStartToWidth('abcdef', 4)).toBe('…def')
  })

  test('leaves short strings alone', () => {
    expect(truncateStartToWidth('abc', 10)).toBe('abc')
  })
})

describe('truncateToWidthNoEllipsis', () => {
  test('cuts without an ellipsis', () => {
    expect(truncateToWidthNoEllipsis('abcdef', 4)).toBe('abcd')
  })

  test('returns an empty string for a non-positive width', () => {
    expect(truncateToWidthNoEllipsis('abcdef', 0)).toBe('')
  })
})

describe('truncate', () => {
  test('leaves short strings alone', () => {
    expect(truncate('abc', 10)).toBe('abc')
  })

  test('truncates with an ellipsis', () => {
    expect(truncate('abcdef', 4)).toBe('abc…')
  })

  test('singleLine cuts at the first newline', () => {
    expect(truncate('first\nsecond', 20, true)).toBe('first…')
  })

  test('singleLine keeps a fitting first line as-is', () => {
    expect(truncate('first\nsecond', 20, false)).toBe('first\nsecond')
  })
})

describe('truncatePathMiddle', () => {
  test('keeps the directory prefix and the file name', () => {
    const path = 'src/components/deeply/nested/folder/MyComponent.tsx'
    const result = truncatePathMiddle(path, 30)
    expect(stringWidth(result)).toBeLessThanOrEqual(30)
    expect(result).toContain('…')
    expect(result.endsWith('/MyComponent.tsx')).toBe(true)
  })

  test('leaves a short path alone', () => {
    expect(truncatePathMiddle('src/index.ts', 30)).toBe('src/index.ts')
  })

  test('truncates from the start when the file name alone is too long', () => {
    const result = truncatePathMiddle('a/verylongfilename.tsx', 10)
    expect(stringWidth(result)).toBeLessThanOrEqual(10)
  })
})

describe('wrapText', () => {
  test('wraps on word-free grapheme boundaries', () => {
    expect(wrapText('abcdef', 2)).toEqual(['ab', 'cd', 'ef'])
  })

  test('returns a single line when it fits', () => {
    expect(wrapText('abc', 10)).toEqual(['abc'])
  })

  test('returns nothing for an empty string', () => {
    expect(wrapText('', 10)).toEqual([])
  })
})
