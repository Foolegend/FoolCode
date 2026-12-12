/**
 * Permission rule engine (src/utils/permissions/permissions.ts).
 *
 * The rules come from the permission context, so the engine can be exercised
 * without touching the settings files.
 */
import { describe, expect, test } from 'bun:test'
import { z } from 'zod/v4'

import { getEmptyToolPermissionContext } from 'src/Tool.js'
import type { Tool, ToolPermissionContext, ToolUseContext } from 'src/Tool.js'
import {
  checkRuleBasedPermissions,
  createPermissionRequestMessage,
  getAllowRules,
  getAskRuleForTool,
  getAskRules,
  getDenyRuleForTool,
  getDenyRules,
  getRuleByContentsForToolName,
  permissionRuleSourceDisplayString,
} from 'src/utils/permissions/permissions.js'

const permissionContext = (
  rules: Partial<ToolPermissionContext> = {},
): ToolPermissionContext => ({
  ...getEmptyToolPermissionContext(),
  ...rules,
})

const useContext = (context: ToolPermissionContext) =>
  ({
    getAppState: () => ({ toolPermissionContext: context }),
  }) as unknown as ToolUseContext

const tool = (
  name: string,
  checkPermissions: Tool['checkPermissions'] = async () =>
    ({
      behavior: 'passthrough',
    }) as Awaited<ReturnType<Tool['checkPermissions']>>,
): Tool =>
  ({
    name,
    inputSchema: z.object({ command: z.string() }),
    checkPermissions,
  }) as unknown as Tool

describe('getAllowRules / getDenyRules / getAskRules', () => {
  const context = permissionContext({
    alwaysAllowRules: { userSettings: ['Bash(npm run test)'] },
    alwaysDenyRules: { userSettings: ['Bash(rm:*)'], projectSettings: ['Read'] },
    alwaysAskRules: { userSettings: ['Bash(git push:*)'] },
  })

  test('collects the allow rules with their source', () => {
    const rules = getAllowRules(context)
    expect(rules).toHaveLength(1)
    expect(rules[0]?.ruleBehavior).toBe('allow')
    expect(rules[0]?.source).toBe('userSettings')
    expect(rules[0]?.ruleValue).toEqual({
      toolName: 'Bash',
      ruleContent: 'npm run test',
    })
  })

  test('collects the deny rules from every source', () => {
    const rules = getDenyRules(context)
    expect(rules).toHaveLength(2)
    expect(rules.map(r => r.source)).toEqual(['userSettings', 'projectSettings'])
  })

  test('collects the ask rules', () => {
    const rules = getAskRules(context)
    expect(rules).toHaveLength(1)
    expect(rules[0]?.ruleBehavior).toBe('ask')
  })

  test('an empty context has no rules', () => {
    const empty = permissionContext()
    expect(getAllowRules(empty)).toEqual([])
    expect(getDenyRules(empty)).toEqual([])
    expect(getAskRules(empty)).toEqual([])
  })
})

describe('getRuleByContentsForToolName', () => {
  const context = permissionContext({
    alwaysAllowRules: {
      userSettings: ['Bash(npm run test)', 'Bash(bun test)'],
      projectSettings: ['Bash(npm run test)'],
    },
  })

  test('maps the rule content to the rule', () => {
    const rules = getRuleByContentsForToolName(context, 'Bash', 'allow')
    expect(rules.get('bun test')?.source).toBe('userSettings')
  })

  test('keeps the last rule for a content', () => {
    const rules = getRuleByContentsForToolName(context, 'Bash', 'allow')
    expect(rules.get('npm run test')?.source).toBe('projectSettings')
  })

  test('ignores rules for another tool', () => {
    const rules = getRuleByContentsForToolName(context, 'Read', 'allow')
    expect(rules.size).toBe(0)
  })

  test('ignores rules with another behavior', () => {
    const rules = getRuleByContentsForToolName(context, 'Bash', 'deny')
    expect(rules.size).toBe(0)
  })
})

describe('getDenyRuleForTool / getAskRuleForTool', () => {
  test('matches a rule that covers the whole tool', () => {
    const context = permissionContext({ alwaysDenyRules: { userSettings: ['Bash'] } })
    expect(getDenyRuleForTool(context, tool('Bash'))?.ruleValue.toolName).toBe(
      'Bash',
    )
  })

  test('does not match a rule with content', () => {
    const context = permissionContext({
      alwaysDenyRules: { userSettings: ['Bash(rm:*)'] },
    })
    expect(getDenyRuleForTool(context, tool('Bash'))).toBeNull()
  })

  test('matches the ask rules', () => {
    const context = permissionContext({ alwaysAskRules: { userSettings: ['Read'] } })
    expect(getAskRuleForTool(context, tool('Read'))?.ruleBehavior).toBe('ask')
  })
})

describe('checkRuleBasedPermissions', () => {
  test('denies a tool that has a deny rule', async () => {
    const context = permissionContext({ alwaysDenyRules: { userSettings: ['Bash'] } })
    const result = await checkRuleBasedPermissions(
      tool('Bash'),
      { command: 'ls' },
      useContext(context),
    )
    expect(result?.behavior).toBe('deny')
  })

  test('asks for a tool that has an ask rule', async () => {
    const context = permissionContext({ alwaysAskRules: { userSettings: ['Bash'] } })
    const result = await checkRuleBasedPermissions(
      tool('Bash'),
      { command: 'ls' },
      useContext(context),
    )
    expect(result?.behavior).toBe('ask')
  })

  test('returns null when no rule objects', async () => {
    const result = await checkRuleBasedPermissions(
      tool('Bash'),
      { command: 'ls' },
      useContext(permissionContext()),
    )
    expect(result).toBeNull()
  })

  test('passes through the tool implementation result', async () => {
    const result = await checkRuleBasedPermissions(
      tool('Bash', async () => ({
        behavior: 'deny',
        message: 'nope',
        decisionReason: { type: 'other', reason: 'blocked' },
      })),
      { command: 'ls' },
      useContext(permissionContext()),
    )
    expect(result?.behavior).toBe('deny')
  })

  test('returns the tool ask result', async () => {
    const result = await checkRuleBasedPermissions(
      tool('Bash', async () => ({
        behavior: 'ask',
        message: 'ask',
        decisionReason: {
          type: 'rule',
          rule: {
            source: 'userSettings',
            ruleBehavior: 'ask',
            ruleValue: { toolName: 'Bash', ruleContent: 'npm publish' },
          },
        },
      })),
      { command: 'npm publish' },
      useContext(permissionContext()),
    )
    expect(result?.behavior).toBe('ask')
  })
})

describe('createPermissionRequestMessage', () => {
  test('names the tool', () => {
    expect(createPermissionRequestMessage('Bash')).toContain('Bash')
  })

  test('explains a hook decision', () => {
    const message = createPermissionRequestMessage('Bash', {
      type: 'hook',
      hookName: 'pre-tool',
      reason: 'blocked by policy',
    } as never)
    expect(message).toContain('pre-tool')
  })
})

describe('permissionRuleSourceDisplayString', () => {
  test('names the source', () => {
    expect(permissionRuleSourceDisplayString('userSettings')).toBe('user settings')
    expect(permissionRuleSourceDisplayString('cliArg')).toBe('CLI argument')
  })
})
