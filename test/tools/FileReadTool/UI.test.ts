/**
 * FileRead tool display helpers (src/tools/FileReadTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { getPlansDirectory } from 'src/utils/plans.js'
import { getTaskOutputDir } from 'src/utils/task/diskOutput.js'
import {
  getToolUseSummary,
  userFacingName,
} from 'src/tools/FileReadTool/UI.js'

describe('userFacingName', () => {
  test('is "Read" for a normal file', () => {
    expect(userFacingName({ file_path: 'src/index.ts' })).toBe('Read')
  })

  test('is "Read" without input', () => {
    expect(userFacingName(undefined)).toBe('Read')
  })

  test('is "Reading Plan" inside the plans directory', () => {
    const path = `${getPlansDirectory()}/my-plan.md`
    expect(userFacingName({ file_path: path })).toBe('Reading Plan')
  })

  test('is "Read agent output" for a task output file', () => {
    const path = `${getTaskOutputDir()}/abc123.output`
    expect(userFacingName({ file_path: path })).toBe('Read agent output')
  })
})

describe('getToolUseSummary', () => {
  test('is null without a file path', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the task id for an agent output file', () => {
    const path = `${getTaskOutputDir()}/abc123.output`
    expect(getToolUseSummary({ file_path: path })).toBe('abc123')
  })

  test('shows the display path for a normal file', () => {
    const summary = getToolUseSummary({ file_path: 'src/index.ts' })
    expect(summary).toContain('index.ts')
  })
})
