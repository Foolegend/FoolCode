/**
 * Notebook helpers (src/utils/notebook.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  mapNotebookCellsToToolResult,
  parseCellId,
} from 'src/utils/notebook.js'

type Cell = Parameters<typeof mapNotebookCellsToToolResult>[0][number]

const codeCell = (overrides: Partial<Cell> = {}): Cell =>
  ({
    cellType: 'code',
    source: 'print(1)',
    cell_id: 'cell-0',
    ...overrides,
  }) as Cell

describe('parseCellId', () => {
  test('parses a generated cell id', () => {
    expect(parseCellId('cell-12')).toBe(12)
  })

  test('returns undefined for other ids', () => {
    expect(parseCellId('cell-')).toBeUndefined()
    expect(parseCellId('not-a-cell')).toBeUndefined()
    expect(parseCellId('cell-abc')).toBeUndefined()
  })
})

describe('mapNotebookCellsToToolResult', () => {
  test('wraps the cell source in a text block', () => {
    const result = mapNotebookCellsToToolResult([codeCell()], 'tool-1')
    expect(result.tool_use_id).toBe('tool-1')
    expect(result.type).toBe('tool_result')
    const content = result.content as { type: string; text?: string }[]
    expect(content[0]?.type).toBe('text')
    expect(content[0]?.text).toContain('print(1)')
    expect(content[0]?.text).toContain('cell-0')
  })

  test('mentions the cell type for markdown cells', () => {
    const result = mapNotebookCellsToToolResult(
      [codeCell({ cellType: 'markdown', source: '# Title' })],
      'tool-1',
    )
    const content = result.content as { text?: string }[]
    expect(content[0]?.text).toContain('<cell_type>markdown</cell_type>')
  })

  test('mentions the language for non-python code cells', () => {
    const result = mapNotebookCellsToToolResult(
      [codeCell({ language: 'typescript' })],
      'tool-1',
    )
    const content = result.content as { text?: string }[]
    expect(content[0]?.text).toContain('<language>typescript</language>')
  })

  test('merges adjacent text blocks', () => {
    const result = mapNotebookCellsToToolResult(
      [
        codeCell({ cell_id: 'cell-0', outputs: [{ output_type: 'stream', text: 'out' }] }),
        codeCell({ cell_id: 'cell-1', outputs: [{ output_type: 'stream', text: 'out' }] }),
      ],
      'tool-1',
    )
    const content = result.content as { type: string; text?: string }[]
    expect(content).toHaveLength(1)
    expect(content[0]?.text).toContain('out')
  })

  test('keeps image outputs as separate blocks', () => {
    const result = mapNotebookCellsToToolResult(
      [
        codeCell({
          outputs: [
            {
              output_type: 'execute_result',
              text: 'out',
              image: { image_data: 'AAA', media_type: 'image/png' },
            },
          ],
        }),
      ],
      'tool-1',
    )
    const content = result.content as { type: string }[]
    expect(content.some(block => block.type === 'image')).toBe(true)
  })
})
