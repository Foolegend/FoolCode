/**
 * Code indexing tool detection (src/utils/codeIndexing.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  detectCodeIndexingFromCommand,
  detectCodeIndexingFromMcpServerName,
  detectCodeIndexingFromMcpTool,
} from 'src/utils/codeIndexing.js'

describe('detectCodeIndexingFromCommand', () => {
  test('detects a known CLI', () => {
    expect(detectCodeIndexingFromCommand('src search "pattern"')).toBe(
      'sourcegraph',
    )
    expect(detectCodeIndexingFromCommand('cody chat')).toBe('cody')
  })

  test('ignores an unrelated command', () => {
    expect(detectCodeIndexingFromCommand('ls -la')).toBeUndefined()
    expect(detectCodeIndexingFromCommand('')).toBeUndefined()
  })

  test('looks through npx and bunx', () => {
    expect(detectCodeIndexingFromCommand('npx src search x')).toBe('sourcegraph')
    expect(detectCodeIndexingFromCommand('bunx cody chat')).toBe('cody')
  })

  test('is case-insensitive', () => {
    expect(detectCodeIndexingFromCommand('SRC search x')).toBe('sourcegraph')
  })
})

describe('detectCodeIndexingFromMcpTool', () => {
  test('detects a known MCP server', () => {
    expect(detectCodeIndexingFromMcpTool('mcp__sourcegraph__search')).toBe(
      'sourcegraph',
    )
    expect(detectCodeIndexingFromMcpTool('mcp__cody__chat')).toBe('cody')
  })

  test('ignores an unknown MCP server', () => {
    expect(detectCodeIndexingFromMcpTool('mcp__filesystem__read')).toBeUndefined()
  })

  test('ignores a non-MCP tool name', () => {
    expect(detectCodeIndexingFromMcpTool('Read')).toBeUndefined()
  })
})

describe('detectCodeIndexingFromMcpServerName', () => {
  test('detects a known server name', () => {
    expect(detectCodeIndexingFromMcpServerName('sourcegraph')).toBe('sourcegraph')
    expect(detectCodeIndexingFromMcpServerName('github-copilot')).toBe(
      'github-copilot',
    )
  })

  test('ignores an unknown server name', () => {
    expect(detectCodeIndexingFromMcpServerName('filesystem')).toBeUndefined()
  })
})
