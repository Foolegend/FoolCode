/**
 * Permission rule string format (src/utils/permissions/permissionRuleParser.ts).
 *
 * Rules are persisted as "Tool(content)", so escaping and legacy tool-name
 * mapping must round-trip.
 */
import { describe, expect, test } from 'bun:test'

import {
  escapeRuleContent,
  getLegacyToolNames,
  normalizeLegacyToolName,
  permissionRuleValueFromString,
  permissionRuleValueToString,
  unescapeRuleContent,
} from 'src/utils/permissions/permissionRuleParser.js'

describe('permissionRuleValueFromString', () => {
  test('parses a bare tool name', () => {
    expect(permissionRuleValueFromString('Bash')).toEqual({ toolName: 'Bash' })
  })

  test('parses a tool name with content', () => {
    expect(permissionRuleValueFromString('Bash(npm install)')).toEqual({
      toolName: 'Bash',
      ruleContent: 'npm install',
    })
  })

  test('unescapes parentheses inside the content', () => {
    expect(
      permissionRuleValueFromString('Bash(python -c "print\\(1\\)")'),
    ).toEqual({ toolName: 'Bash', ruleContent: 'python -c "print(1)"' })
  })

  test('treats an empty content as a tool-wide rule', () => {
    expect(permissionRuleValueFromString('Bash()')).toEqual({ toolName: 'Bash' })
  })

  test('treats a wildcard content as a tool-wide rule', () => {
    expect(permissionRuleValueFromString('Bash(*)')).toEqual({ toolName: 'Bash' })
  })

  test('treats malformed rules as a tool name', () => {
    expect(permissionRuleValueFromString('Bash(git status')).toEqual({
      toolName: 'Bash(git status',
    })
    expect(permissionRuleValueFromString('(foo)')).toEqual({ toolName: '(foo)' })
    expect(permissionRuleValueFromString('Bash(x) trailing')).toEqual({
      toolName: 'Bash(x) trailing',
    })
  })

  test('maps legacy tool names to their canonical name', () => {
    expect(permissionRuleValueFromString('Task').toolName).toBe('Agent')
    expect(permissionRuleValueFromString('KillShell').toolName).toBe('TaskStop')
    expect(normalizeLegacyToolName('AgentOutputTool')).toBe('TaskOutput')
    expect(normalizeLegacyToolName('BashOutputTool')).toBe('TaskOutput')
    expect(normalizeLegacyToolName('Bash')).toBe('Bash')
  })

  test('lists the legacy names of a canonical tool', () => {
    expect(getLegacyToolNames('TaskOutput')).toEqual(
      expect.arrayContaining(['AgentOutputTool', 'BashOutputTool']),
    )
    expect(getLegacyToolNames('Bash')).toEqual([])
  })
})

describe('escapeRuleContent / unescapeRuleContent', () => {
  test('escapes parentheses', () => {
    expect(escapeRuleContent('psycopg2.connect()')).toBe(
      'psycopg2.connect\\(\\)',
    )
  })

  test('escapes backslashes before parentheses', () => {
    expect(escapeRuleContent('a\\b')).toBe('a\\\\b')
  })

  test('round-trips', () => {
    const content = 'python -c "print(1)" && echo \\'
    expect(unescapeRuleContent(escapeRuleContent(content))).toBe(content)
  })
})

describe('permissionRuleValueToString', () => {
  test('renders a bare tool name', () => {
    expect(permissionRuleValueToString({ toolName: 'Bash' })).toBe('Bash')
  })

  test('renders content with escaped parentheses', () => {
    expect(
      permissionRuleValueToString({
        toolName: 'Bash',
        ruleContent: 'python -c "print(1)"',
      }),
    ).toBe('Bash(python -c "print\\(1\\)")')
  })

  test('round-trips through the parser', () => {
    const rule = { toolName: 'Bash', ruleContent: 'npm run build' }
    expect(permissionRuleValueFromString(permissionRuleValueToString(rule))).toEqual(rule)
  })
})
