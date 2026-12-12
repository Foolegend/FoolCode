/**
 * Glob tool display helpers (src/tools/GlobTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { TOOL_SUMMARY_MAX_LENGTH } from 'src/constants/toolLimits.js'
import { getToolUseSummary, userFacingName } from 'src/tools/GlobTool/UI.js'

describe('userFacingName', () => {
  test('is "Search"', () => {
    expect(userFacingName()).toBe('Search')
  })
})

describe('getToolUseSummary', () => {
  test('is null without a pattern', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the pattern', () => {
    expect(getToolUseSummary({ pattern: '**/*.ts' })).toBe('**/*.ts')
  })

  test('truncates a long pattern', () => {
    const pattern = 'a'.repeat(TOOL_SUMMARY_MAX_LENGTH + 10)
    const summary = getToolUseSummary({ pattern })
    expect(summary).not.toBeNull()
    expect(summary!.length).toBeLessThanOrEqual(TOOL_SUMMARY_MAX_LENGTH)
  })
})
