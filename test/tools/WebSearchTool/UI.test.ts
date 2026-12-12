/**
 * WebSearch tool display helpers (src/tools/WebSearchTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { TOOL_SUMMARY_MAX_LENGTH } from 'src/constants/toolLimits.js'
import { getToolUseSummary } from 'src/tools/WebSearchTool/UI.js'

describe('getToolUseSummary', () => {
  test('is null without a query', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the query', () => {
    expect(getToolUseSummary({ query: 'bun test' })).toBe('bun test')
  })

  test('truncates a long query', () => {
    const query = 'a'.repeat(TOOL_SUMMARY_MAX_LENGTH + 10)
    const summary = getToolUseSummary({ query })
    expect(summary!.length).toBeLessThanOrEqual(TOOL_SUMMARY_MAX_LENGTH)
  })
})
