/**
 * Cron parsing and scheduling (src/utils/cron.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  computeNextCronRun,
  cronToHuman,
  parseCronExpression,
} from 'src/utils/cron.js'

describe('parseCronExpression', () => {
  test('expands a wildcard', () => {
    const fields = parseCronExpression('* * * * *')
    expect(fields?.minute).toHaveLength(60)
    expect(fields?.hour).toHaveLength(24)
    expect(fields?.dayOfMonth).toHaveLength(31)
    expect(fields?.month).toHaveLength(12)
    expect(fields?.dayOfWeek).toHaveLength(7)
  })

  test('parses a fixed time', () => {
    const fields = parseCronExpression('0 9 * * *')
    expect(fields?.minute).toEqual([0])
    expect(fields?.hour).toEqual([9])
  })

  test('parses a step', () => {
    expect(parseCronExpression('*/15 * * * *')?.minute).toEqual([0, 15, 30, 45])
    expect(parseCronExpression('0 */6 * * *')?.hour).toEqual([0, 6, 12, 18])
  })

  test('parses a range', () => {
    expect(parseCronExpression('0 9-17 * * *')?.hour).toEqual([
      9, 10, 11, 12, 13, 14, 15, 16, 17,
    ])
  })

  test('parses a list', () => {
    expect(parseCronExpression('0,30 * * * *')?.minute).toEqual([0, 30])
  })

  test('accepts 7 as Sunday', () => {
    expect(parseCronExpression('0 9 * * 7')?.dayOfWeek).toEqual([0])
    expect(parseCronExpression('0 9 * * 5-7')?.dayOfWeek).toEqual([0, 5, 6])
  })

  test('rejects a malformed expression', () => {
    expect(parseCronExpression('0 9 * *')).toBeNull()
    expect(parseCronExpression('0 9 * * * *')).toBeNull()
    expect(parseCronExpression('abc * * * *')).toBeNull()
  })

  test('rejects out-of-range values', () => {
    expect(parseCronExpression('60 * * * *')).toBeNull()
    expect(parseCronExpression('0 24 * * *')).toBeNull()
    expect(parseCronExpression('0 9 * * 8')).toBeNull()
    expect(parseCronExpression('0 9 32 * *')).toBeNull()
  })

  test('rejects an inverted range', () => {
    expect(parseCronExpression('0 17-9 * * *')).toBeNull()
  })
})

describe('computeNextCronRun', () => {
  test('finds the next matching minute', () => {
    const fields = parseCronExpression('* * * * *')!
    const next = computeNextCronRun(fields, new Date(2024, 0, 15, 9, 30, 20))
    expect(next).not.toBeNull()
    expect(next!.getMinutes()).toBe(31)
    expect(next!.getHours()).toBe(9)
  })

  test('is strictly after the given date', () => {
    const fields = parseCronExpression('0 * * * *')!
    const next = computeNextCronRun(fields, new Date(2024, 0, 15, 9, 0, 0))
    expect(next!.getTime()).toBeGreaterThan(new Date(2024, 0, 15, 9, 0, 0).getTime())
    expect(next!.getMinutes()).toBe(0)
    expect(next!.getHours()).toBe(10)
  })

  test('skips to the next day when the hour does not match', () => {
    const fields = parseCronExpression('0 3 * * *')!
    const next = computeNextCronRun(fields, new Date(2024, 0, 15, 9, 0, 0))
    expect(next!.getDate()).toBe(16)
    expect(next!.getHours()).toBe(3)
    expect(next!.getMinutes()).toBe(0)
  })

  test('honours the day of week', () => {
    // 2024-01-15 is a Monday; the next Friday is the 19th.
    const fields = parseCronExpression('0 12 * * 5')!
    const next = computeNextCronRun(fields, new Date(2024, 0, 15, 9, 0, 0))
    expect(next!.getDate()).toBe(19)
    expect(next!.getDay()).toBe(5)
  })

  test('matches a month', () => {
    const fields = parseCronExpression('0 0 1 3 *')!
    const next = computeNextCronRun(fields, new Date(2024, 0, 15, 9, 0, 0))
    expect(next!.getMonth()).toBe(2)
    expect(next!.getDate()).toBe(1)
  })
})

describe('cronToHuman', () => {
  test('describes every-N-minutes', () => {
    expect(cronToHuman('*/5 * * * *')).toBe('Every 5 minutes')
    expect(cronToHuman('*/1 * * * *')).toBe('Every minute')
  })

  test('describes every hour', () => {
    expect(cronToHuman('0 * * * *')).toBe('Every hour')
    expect(cronToHuman('30 * * * *')).toBe('Every hour at :30')
  })

  test('describes every N hours', () => {
    expect(cronToHuman('0 */6 * * *')).toBe('Every 6 hours')
  })

  test('describes a daily time', () => {
    expect(cronToHuman('0 9 * * *')).toBe('Every day at 9:00 AM')
  })

  test('describes a weekly time', () => {
    expect(cronToHuman('30 9 * * 1')).toBe('Every Monday at 9:30 AM')
  })

  test('describes weekdays', () => {
    expect(cronToHuman('0 9 * * 1-5')).toBe('Weekdays at 9:00 AM')
  })

  test('returns the raw expression when it cannot describe it', () => {
    expect(cronToHuman('0 9 1 * *')).toBe('0 9 1 * *')
    expect(cronToHuman('not a cron')).toBe('not a cron')
  })
})
