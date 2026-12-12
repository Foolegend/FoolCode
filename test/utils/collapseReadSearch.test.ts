/**
 * Read/search collapsing (src/utils/collapseReadSearch.ts).
 */
import { describe, expect, test } from 'bun:test'

import type { Tool, Tools } from 'src/Tool.js'
import { REPL_TOOL_NAME } from 'src/tools/REPLTool/constants.js'
import {
  getSearchOrReadFromContent,
  getToolSearchOrReadInfo,
} from 'src/utils/collapseReadSearch.js'

/** A tool that reports itself as a search/read command. */
const searchTool = (
  name: string,
  result: { isSearch?: boolean; isRead?: boolean; isList?: boolean },
): Tool =>
  ({
    name,
    isSearchOrReadCommand: () => result,
  }) as unknown as Tool

const tools: Tools = [
  searchTool('Grep', { isSearch: true }),
  searchTool('Read', { isRead: true }),
  searchTool('Glob', { isList: true }),
]

describe('getToolSearchOrReadInfo', () => {
  test('a search tool is collapsible and counts as a search', () => {
    const info = getToolSearchOrReadInfo('Grep', { pattern: 'x' }, tools)
    expect(info.isCollapsible).toBe(true)
    expect(info.isSearch).toBe(true)
    expect(info.isRead).toBeFalsy()
  })

  test('a read tool counts as a read', () => {
    const info = getToolSearchOrReadInfo('Read', { file_path: 'a.ts' }, tools)
    expect(info.isRead).toBe(true)
    expect(info.isSearch).toBeFalsy()
  })

  test('a list tool counts as a list', () => {
    const info = getToolSearchOrReadInfo('Glob', { pattern: '*.ts' }, tools)
    expect(info.isList).toBe(true)
    expect(info.isCollapsible).toBe(true)
  })

  test('an unknown tool is not collapsible', () => {
    const info = getToolSearchOrReadInfo('NotATool', {}, tools)
    expect(info.isCollapsible).toBe(false)
    expect(info.isSearch).toBe(false)
    expect(info.isRead).toBe(false)
    expect(info.isList).toBe(false)
  })

  test('the REPL wrapper is collapsible but absorbed silently', () => {
    const info = getToolSearchOrReadInfo(REPL_TOOL_NAME, {}, tools)
    expect(info.isCollapsible).toBe(true)
    expect(info.isREPL).toBe(true)
    expect(info.isAbsorbedSilently).toBe(true)
    // absorbed operations do not count towards the group
    expect(info.isSearch).toBe(false)
    expect(info.isRead).toBe(false)
  })

  test('a plain write is not collapsible', () => {
    const info = getToolSearchOrReadInfo(
      'Write',
      { file_path: 'src/index.ts', content: 'x' },
      tools,
    )
    expect(info.isCollapsible).toBe(false)
    expect(info.isMemoryWrite).toBe(false)
  })
})

describe('getSearchOrReadFromContent', () => {
  test('reads a tool_use content block', () => {
    const result = getSearchOrReadFromContent(
      { type: 'tool_use', name: 'Grep', input: { pattern: 'x' } },
      tools,
    )
    expect(result?.isSearch).toBe(true)
    expect(result?.isRead).toBeFalsy()
  })

  test('is null for a non-tool block', () => {
    expect(getSearchOrReadFromContent({ type: 'text' }, tools)).toBeNull()
  })

  test('is null for a tool that is not collapsible', () => {
    expect(
      getSearchOrReadFromContent(
        { type: 'tool_use', name: 'NotATool', input: {} },
        tools,
      ),
    ).toBeNull()
  })
})
