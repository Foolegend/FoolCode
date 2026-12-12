/**
 * Settings schemas (src/utils/settings/types.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  AllowedMcpServerEntrySchema,
  DeniedMcpServerEntrySchema,
  isMcpServerCommandEntry,
  isMcpServerNameEntry,
  isMcpServerUrlEntry,
  PermissionsSchema,
  SettingsSchema,
} from 'src/utils/settings/types.js'

describe('SettingsSchema', () => {
  test('accepts an empty object', () => {
    expect(SettingsSchema().safeParse({}).success).toBe(true)
  })

  test('accepts a model name', () => {
    expect(
      SettingsSchema().safeParse({ model: 'claude-opus-4-6' }).success,
    ).toBe(true)
  })

  test('rejects a model of the wrong type', () => {
    expect(SettingsSchema().safeParse({ model: 42 }).success).toBe(false)
  })

  test('accepts valid permission rules', () => {
    const result = SettingsSchema().safeParse({
      permissions: { allow: ['Bash(git status)', 'Read'] },
    })
    expect(result.success).toBe(true)
  })

  test('rejects an invalid permission rule', () => {
    const result = SettingsSchema().safeParse({
      permissions: { allow: ['Bash(git'] },
    })
    expect(result.success).toBe(false)
  })

  test('keeps unknown keys', () => {
    const result = SettingsSchema().safeParse({ somethingElse: 1 })
    expect(result.success).toBe(true)
  })
})

describe('PermissionsSchema', () => {
  test('accepts the three rule lists', () => {
    const result = PermissionsSchema().safeParse({
      allow: ['Bash'],
      deny: ['Read(.env)'],
      ask: ['Bash(git push:*)'],
    })
    expect(result.success).toBe(true)
  })

  test('accepts a default mode', () => {
    expect(
      PermissionsSchema().safeParse({ defaultMode: 'acceptEdits' }).success,
    ).toBe(true)
  })

  test('rejects an unknown default mode', () => {
    expect(PermissionsSchema().safeParse({ defaultMode: 'nope' }).success).toBe(
      false,
    )
  })
})

describe('MCP server entry schemas', () => {
  test('accepts a server name', () => {
    expect(
      AllowedMcpServerEntrySchema().safeParse({ serverName: 'my_server-1' })
        .success,
    ).toBe(true)
  })

  test('rejects a server name with invalid characters', () => {
    expect(
      AllowedMcpServerEntrySchema().safeParse({ serverName: 'my server' }).success,
    ).toBe(false)
  })

  test('rejects an empty server command', () => {
    expect(
      AllowedMcpServerEntrySchema().safeParse({ serverCommand: [] }).success,
    ).toBe(false)
  })

  test('accepts a server command', () => {
    expect(
      AllowedMcpServerEntrySchema().safeParse({
        serverCommand: ['node', 'server.js'],
      }).success,
    ).toBe(true)
  })

  test('the denied schema works the same way', () => {
    expect(DeniedMcpServerEntrySchema().safeParse({ serverName: 'ok' }).success).toBe(
      true,
    )
    expect(
      DeniedMcpServerEntrySchema().safeParse({ serverName: 'not ok' }).success,
    ).toBe(false)
  })
})

describe('MCP server entry type guards', () => {
  test('detects a name entry', () => {
    expect(isMcpServerNameEntry({ serverName: 'a' })).toBe(true)
    expect(isMcpServerNameEntry({ serverUrl: 'https://x' })).toBe(false)
  })

  test('detects a command entry', () => {
    expect(isMcpServerCommandEntry({ serverCommand: ['node'] })).toBe(true)
    expect(isMcpServerCommandEntry({ serverName: 'a' })).toBe(false)
  })

  test('detects a url entry', () => {
    expect(isMcpServerUrlEntry({ serverUrl: 'https://x' })).toBe(true)
    expect(isMcpServerUrlEntry({ serverName: 'a' })).toBe(false)
  })
})
