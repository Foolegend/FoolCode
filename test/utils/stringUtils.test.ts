/**
 * String helpers (src/utils/stringUtils.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  capitalize,
  countCharInString,
  EndTruncatingAccumulator,
  escapeRegExp,
  firstLineOf,
  normalizeFullWidthDigits,
  normalizeFullWidthSpace,
  plural,
  safeJoinLines,
  truncateToLines,
} from 'src/utils/stringUtils.js'

describe('escapeRegExp', () => {
  test('escapes regex metacharacters', () => {
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c')
    expect(new RegExp(escapeRegExp('a.b')).test('a.b')).toBe(true)
    expect(new RegExp(escapeRegExp('a.b')).test('axb')).toBe(false)
  })
})

describe('capitalize', () => {
  test('uppercases the first character only', () => {
    expect(capitalize('fooBar')).toBe('FooBar')
    expect(capitalize('hello world')).toBe('Hello world')
    expect(capitalize('')).toBe('')
  })
})

describe('plural', () => {
  test('uses the singular for one', () => {
    expect(plural(1, 'file')).toBe('file')
  })

  test('uses the plural otherwise', () => {
    expect(plural(0, 'file')).toBe('files')
    expect(plural(3, 'file')).toBe('files')
  })

  test('accepts an irregular plural', () => {
    expect(plural(2, 'entry', 'entries')).toBe('entries')
    expect(plural(1, 'entry', 'entries')).toBe('entry')
  })
})

describe('firstLineOf', () => {
  test('returns the text before the first newline', () => {
    expect(firstLineOf('#!/bin/sh\necho hi')).toBe('#!/bin/sh')
  })

  test('returns the whole string when there is no newline', () => {
    expect(firstLineOf('echo hi')).toBe('echo hi')
  })
})

describe('countCharInString', () => {
  test('counts occurrences', () => {
    expect(countCharInString('a,b,c', ',')).toBe(2)
    expect(countCharInString('abc', ',')).toBe(0)
  })

  test('honors the start offset', () => {
    expect(countCharInString('a,b,c', ',', 2)).toBe(1)
  })
})

describe('full-width normalization', () => {
  test('normalizes digits', () => {
    expect(normalizeFullWidthDigits('１２３')).toBe('123')
  })

  test('normalizes spaces', () => {
    expect(normalizeFullWidthSpace('a　b')).toBe('a b')
  })
})

describe('safeJoinLines', () => {
  test('joins with the delimiter', () => {
    expect(safeJoinLines(['a', 'b', 'c'])).toBe('a,b,c')
    expect(safeJoinLines(['a', 'b'], '\n')).toBe('a\nb')
  })

  test('truncates when the result exceeds the limit', () => {
    const result = safeJoinLines(['aaaa', 'bbbb'], ',', 8)
    expect(result).toStartWith('aaaa')
    expect(result).toContain('...[truncated]')
  })

  test('keeps the part of the oversized line that fits', () => {
    expect(safeJoinLines(['abcdefghijklmnopqrs'], ',', 18)).toBe(
      'abcd...[truncated]',
    )
  })

  test('emits only the marker when nothing fits', () => {
    expect(safeJoinLines(['abcdefghij'], ',', 6)).toBe('...[truncated]')
  })
})

describe('EndTruncatingAccumulator', () => {
  test('accumulates without truncating', () => {
    const acc = new EndTruncatingAccumulator(100)
    acc.append('abc')
    acc.append('def')
    expect(acc.toString()).toBe('abcdef')
    expect(acc.truncated).toBe(false)
    expect(acc.length).toBe(6)
  })

  test('truncates the tail and reports it', () => {
    const acc = new EndTruncatingAccumulator(5)
    acc.append('abcdefghij')
    expect(acc.length).toBe(5)
    expect(acc.truncated).toBe(true)
    expect(acc.toString()).toStartWith('abcde')
    expect(acc.toString()).toContain('output truncated')
  })

  test('ignores further data once truncated', () => {
    const acc = new EndTruncatingAccumulator(3)
    acc.append('abcdef')
    acc.append('more')
    expect(acc.length).toBe(3)
    expect(acc.totalBytes).toBe(10)
  })

  test('clear resets the accumulator', () => {
    const acc = new EndTruncatingAccumulator(3)
    acc.append('abcdef')
    acc.clear()
    expect(acc.length).toBe(0)
    expect(acc.truncated).toBe(false)
    expect(acc.totalBytes).toBe(0)
  })

  test('accepts buffers', () => {
    const acc = new EndTruncatingAccumulator(100)
    acc.append(Buffer.from('abc'))
    expect(acc.toString()).toBe('abc')
  })
})

describe('truncateToLines', () => {
  test('keeps the text when it fits', () => {
    expect(truncateToLines('a\nb', 5)).toBe('a\nb')
  })

  test('cuts and appends an ellipsis', () => {
    expect(truncateToLines('a\nb\nc', 2)).toBe('a\nb…')
  })
})
