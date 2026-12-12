/**
 * FileEdit tool display helpers (src/tools/FileEditTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { getPlansDirectory } from 'src/utils/plans.js'
import {
  getToolUseSummary,
  userFacingName,
} from 'src/tools/FileEditTool/UI.js'

describe('userFacingName', () => {
  test('is "Update" for an edit of an existing file', () => {
    expect(
      userFacingName({ file_path: 'src/index.ts', old_string: 'a', new_string: 'b' }),
    ).toBe('Update')
  })

  test('is "Create" when the old string is empty', () => {
    expect(
      userFacingName({ file_path: 'src/new.ts', old_string: '', new_string: 'b' }),
    ).toBe('Create')
  })

  test('is "Update" for hashline edits', () => {
    expect(userFacingName({ file_path: 'src/index.ts', edits: [] })).toBe('Update')
  })

  test('is "Update" without input', () => {
    expect(userFacingName(undefined)).toBe('Update')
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
