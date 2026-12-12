/**
 * Safe local-service restart script (scripts/safe-restart.ts).
 *
 * Only the selection logic is covered — the kill path is exercised manually.
 * These are the safety properties: never touch this process, its ancestors,
 * its descendants, or a FoolCode CLI session unless explicitly allowed.
 */
import { describe, expect, test } from 'bun:test'

import {
  looksLikeFoolCode,
  normalizeName,
  parseArgs,
  protectedPids,
  selectProcesses,
  type ProcInfo,
} from '../../scripts/safe-restart.ts'

const proc = (
  pid: number,
  ppid: number,
  name: string,
  cmd: string,
): ProcInfo => ({ pid, ppid, name, cmd })

describe('parseArgs', () => {
  test('defaults', () => {
    const options = parseArgs([])
    expect(options.action).toBe('list')
    expect(options.name).toBe('bun')
    expect(options.target).toBe('')
    expect(options.all).toBe(false)
    expect(options.allowCli).toBe(false)
    expect(options.timeout).toBe(8)
    expect(options.run).toEqual([])
  })

  test('parses the action and flags', () => {
    const options = parseArgs([
      'restart',
      '--name',
      'node',
      '--target',
      'phone-bridge',
      '--yes',
      '--allow-cli',
      '--dry-run',
      '--cwd',
      '/tmp/x',
      '--timeout',
      '3',
    ])
    expect(options.action).toBe('restart')
    expect(options.name).toBe('node')
    expect(options.target).toBe('phone-bridge')
    expect(options.yes).toBe(true)
    expect(options.allowCli).toBe(true)
    expect(options.dryRun).toBe(true)
    expect(options.cwd).toBe('/tmp/x')
    expect(options.timeout).toBe(3)
  })

  test('collects the command after --', () => {
    const options = parseArgs([
      'restart',
      '--name',
      'bun',
      '--',
      'bun',
      'run',
      'phone-bridge/server.ts',
    ])
    expect(options.run).toEqual(['bun', 'run', 'phone-bridge/server.ts'])
  })

  test('-y is an alias for --yes', () => {
    expect(parseArgs(['kill', '-y']).yes).toBe(true)
  })
})

describe('normalizeName', () => {
  test('lowercases and strips a .exe suffix', () => {
    expect(normalizeName('BUN.EXE')).toBe('bun')
    expect(normalizeName('bun.exe')).toBe('bun')
    expect(normalizeName('Bun')).toBe('bun')
  })
})

describe('looksLikeFoolCode', () => {
  test('recognizes the bundled and source CLI', () => {
    expect(
      looksLikeFoolCode(proc(1, 0, 'bun', 'bun .../bundled/foolcode.js --print')),
    ).toBe(true)
    expect(
      looksLikeFoolCode(proc(1, 0, 'bun', 'bun src/entrypoints/cli.tsx')),
    ).toBe(true)
  })

  test('ignores other commands', () => {
    expect(looksLikeFoolCode(proc(1, 0, 'bun', 'bun phone-bridge/server.ts'))).toBe(
      false,
    )
    expect(looksLikeFoolCode(proc(1, 0, 'node', 'node app.js'))).toBe(false)
  })
})

describe('protectedPids', () => {
  const me = process.pid
  const procs = [
    proc(me, me + 1, 'bun', 'this'),
    proc(me + 1, me + 2, 'bash', 'parent'),
    proc(me + 2, 1, 'code', 'grandparent'),
    proc(me + 10, me, 'bun', 'child'),
    proc(me + 11, me + 10, 'bun', 'grandchild'),
    proc(me + 100, 1, 'bun', 'unrelated'),
  ]

  test('protects this process, its ancestors and its descendants', () => {
    const protectedSet = protectedPids(procs)
    for (const pid of [me, me + 1, me + 2, me + 10, me + 11]) {
      expect(protectedSet.has(pid)).toBe(true)
    }
  })

  test('leaves unrelated processes alone', () => {
    expect(protectedPids(procs).has(me + 100)).toBe(false)
  })
})

describe('selectProcesses', () => {
  const options = (overrides: Partial<ReturnType<typeof parseArgs>> = {}) => ({
    ...parseArgs([]),
    ...overrides,
  })

  const procs = [
    proc(100, 1, 'bun.exe', 'bun phone-bridge/server.ts'),
    proc(101, 1, 'bun', 'bun vscode-extension/bundled/foolcode.js --print'),
    proc(102, 1, 'node', 'node phone-bridge/server.ts'),
    proc(103, 1, 'bun', 'bun something-else.ts'),
  ]

  test('filters by name case-insensitively, ignoring .exe', () => {
    const selected = selectProcesses(procs, options({ name: 'BUN' }))
    expect(selected.candidates.map(p => p.pid)).toEqual([100, 103])
  })

  test('--name any matches every process name', () => {
    const selected = selectProcesses(procs, options({ name: 'any', allowCli: true }))
    expect(selected.candidates.map(p => p.pid)).toEqual([100, 101, 102, 103])
  })

  test('filters by command-line substring', () => {
    const selected = selectProcesses(
      procs,
      options({ name: 'any', target: 'phone-bridge', allowCli: true }),
    )
    expect(selected.candidates.map(p => p.pid)).toEqual([100, 102])
  })

  test('--exclude removes matches', () => {
    const selected = selectProcesses(
      procs,
      options({ name: 'any', target: 'phone-bridge', exclude: 'node' }),
    )
    expect(selected.candidates.map(p => p.pid)).toEqual([100])
  })

  test('skips FoolCode CLI processes unless allowed', () => {
    const selected = selectProcesses(
      procs,
      options({ name: 'bun', target: 'foolcode' }),
    )
    expect(selected.candidates).toEqual([])
    expect(selected.skipped.map(s => s.reason)).toEqual(['cli'])
  })

  test('--allow-cli includes them', () => {
    const selected = selectProcesses(
      procs,
      options({ name: 'bun', target: 'foolcode', allowCli: true }),
    )
    expect(selected.candidates.map(p => p.pid)).toEqual([101])
  })

  test('skips this process and its relatives', () => {
    const me = process.pid
    const tree = [proc(me, 1, 'bun', 'bun phone-bridge/server.ts')]
    const selected = selectProcesses(tree, options({ target: 'phone-bridge' }))
    expect(selected.candidates).toEqual([])
    expect(selected.skipped[0]?.reason).toBe('protected')
  })
})
