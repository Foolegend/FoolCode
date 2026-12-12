/**
 * FileWrite tool display helpers (src/tools/FileWriteTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { getPlansDirectory } from 'src/utils/plans.js'
import {
  getToolUseSummary,
  userFacingName,
} from 'src/tools/FileWriteTool/UI.js'

describe('userFacingName', () => {
  test('is "Write" for a normal file', () => {
    expect(userFacingName({ file_path: 'src/index.ts', content: 'x' })).toBe('Write')
  })

  test('is "Write" without input', () => {
    expect(userFacingName(undefined)).toBe('Write')
  })

  test('is "Updated plan" inside the plans directory', () => {
    const path = `${getPlansDirectory()}/my-plan.md`
    expect(userFacingName({ file_path: path })).toBe('Updated plan')
  })
})

describe('getToolUseSummary', () => {
  test('is null without a file path', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the display path', () => {
    const summary = getToolUseSummary({ file_path: 'src/index.ts' })
    expect(summary).toContain('index.ts')
  })
})
