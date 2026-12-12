/**
 * Display formatters (src/utils/format.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  formatDuration,
  formatFileSize,
  formatNumber,
  formatRelativeTime,
  formatRelativeTimeAgo,
  formatSecondsShort,
  formatTokens,
} from 'src/utils/format.js'

describe('formatFileSize', () => {
  test('keeps small sizes in bytes', () => {
    expect(formatFileSize(0)).toBe('0 bytes')
    expect(formatFileSize(512)).toBe('512 bytes')
    expect(formatFileSize(1023)).toBe('1023 bytes')
  })

  test('formats kilobytes', () => {
    expect(formatFileSize(1024)).toBe('1KB')
    expect(formatFileSize(1536)).toBe('1.5KB')
  })

  test('formats megabytes and gigabytes', () => {
    expect(formatFileSize(1024 * 1024)).toBe('1MB')
    expect(formatFileSize(1024 * 1024 * 2.5)).toBe('2.5MB')
    expect(formatFileSize(1024 ** 3)).toBe('1GB')
  })
})

describe('formatSecondsShort', () => {
  test('always keeps one decimal', () => {
    expect(formatSecondsShort(0)).toBe('0.0s')
    expect(formatSecondsShort(1234)).toBe('1.2s')
    expect(formatSecondsShort(60_000)).toBe('60.0s')
  })
})

describe('formatDuration', () => {
  test('formats sub-minute durations', () => {
    expect(formatDuration(0)).toBe('0s')
    expect(formatDuration(500)).toBe('0s')
    expect(formatDuration(0.5)).toBe('0.0s')
    expect(formatDuration(1500)).toBe('1s')
  })

  test('formats minutes and seconds', () => {
    expect(formatDuration(90_000)).toBe('1m 30s')
  })

  test('formats hours, minutes and seconds', () => {
    expect(formatDuration(3_661_000)).toBe('1h 1m 1s')
  })

  test('formats days', () => {
    expect(formatDuration(90_000_000)).toBe('1d 1h 0m')
  })

  test('hides trailing zeros on request', () => {
    expect(formatDuration(3_600_000, { hideTrailingZeros: true })).toBe('1h')
    expect(formatDuration(3_660_000, { hideTrailingZeros: true })).toBe('1h 1m')
    expect(formatDuration(60_000, { hideTrailingZeros: true })).toBe('1m')
  })

  test('keeps only the most significant unit on request', () => {
    expect(formatDuration(90_000, { mostSignificantOnly: true })).toBe('1m')
    expect(formatDuration(3_660_000, { mostSignificantOnly: true })).toBe('1h')
    expect(formatDuration(90_000_000, { mostSignificantOnly: true })).toBe('1d')
  })

  test('carries rounding into the next unit', () => {
    expect(formatDuration(59_500)).toBe('59s')
    expect(formatDuration(3_599_500)).toBe('1h 0m 0s')
  })
})

describe('formatNumber / formatTokens', () => {
  test('formats large numbers compactly', () => {
    expect(formatNumber(1321)).toBe('1.3k')
    expect(formatNumber(900)).toBe('900')
    expect(formatNumber(1_000_000)).toBe('1.0m')
  })

  test('drops a trailing .0 for token counts', () => {
    expect(formatTokens(1000)).toBe('1k')
    expect(formatTokens(1321)).toBe('1.3k')
  })
})

describe('formatRelativeTime', () => {
  const now = new Date('2024-01-10T00:00:00Z')

  test('describes past times with the narrow style', () => {
    expect(formatRelativeTime(new Date('2024-01-09T23:59:00Z'), { now })).toBe('1m ago')
    expect(formatRelativeTime(new Date('2024-01-08T00:00:00Z'), { now })).toBe('2d ago')
  })

  test('describes future times', () => {
    expect(formatRelativeTime(new Date('2024-01-10T01:00:00Z'), { now })).toBe('in 1h')
  })

  test('falls back to seconds', () => {
    expect(formatRelativeTime(new Date('2024-01-10T00:00:00Z'), { now })).toBe('0s ago')
  })
})

describe('formatRelativeTimeAgo', () => {
  const now = new Date('2024-01-10T00:00:00Z')

  test('appends "ago" for past dates', () => {
    expect(formatRelativeTimeAgo(new Date('2024-01-09T00:00:00Z'), { now })).toBe(
      '1d ago',
    )
  })

  test('drops "ago" for future dates', () => {
    expect(formatRelativeTimeAgo(new Date('2024-01-11T00:00:00Z'), { now })).toBe(
      'in 1d',
    )
  })
})
