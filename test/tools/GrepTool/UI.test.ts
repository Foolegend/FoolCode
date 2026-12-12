/**
 * Grep tool display helpers (src/tools/GrepTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { TOOL_SUMMARY_MAX_LENGTH } from 'src/constants/toolLimits.js'
import { getToolUseSummary } from 'src/tools/GrepTool/UI.js'

describe('getToolUseSummary', () => {
  test('is null without a pattern', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the pattern', () => {
    expect(getToolUseSummary({ pattern: 'TODO' })).toBe('TODO')
  })

  test('truncates a long pattern', () => {
    const pattern = 'a'.repeat(TOOL_SUMMARY_MAX_LENGTH + 10)
    const summary = getToolUseSummary({ pattern })
    expect(summary!.length).toBeLessThanOrEqual(TOOL_SUMMARY_MAX_LENGTH)
  })
})
