/**
 * NotebookEdit tool display helpers (src/tools/NotebookEditTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { getToolUseSummary } from 'src/tools/NotebookEditTool/UI.js'

describe('getToolUseSummary', () => {
  test('is null without a notebook path', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the notebook path', () => {
    const summary = getToolUseSummary({ notebook_path: 'nb.ipynb' })
    expect(summary).toContain('nb.ipynb')
  })
})
