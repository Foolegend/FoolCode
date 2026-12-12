#!/usr/bin/env bun
/**
 * Kill or restart a local service by process name.
 *
 * `taskkill /F /IM bun.exe` kills every bun process on the machine — including
 * the FoolCode CLI that runs this very command, which ends the session with
 * "FoolCode process exited (code 1)". `pkill bun` has the same problem.
 *
 * This script does the same job the safe way, with one code path for Windows
 * and Linux:
 *   - it selects processes by name (`--name bun`), optionally narrowed by a
 *     command line substring (`--target phone-bridge`);
 *   - it never touches the current process, its ancestors, their children, or
 *     any FoolCode CLI process — the parent chain of a shell can break (an
 *     intermediate wrapper exits), so the CLI is also recognized by its
 *     command line;
 *   - it can restart the service right after stopping it.
 *
 * Usage:
 *   bun scripts/safe-restart.ts list [--name bun] [--target <text>]
 *   bun scripts/safe-restart.ts kill [--name bun] [--target <text>] [--yes]
 *   bun scripts/safe-restart.ts restart --name bun --target phone-bridge -- bun run phone-bridge/server.ts
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import treeKill from 'tree-kill'

const IS_WIN = process.platform === 'win32'

export type ProcInfo = {
  pid: number
  ppid: number
  name: string
  cmd: string
}

export type Action = 'list' | 'kill' | 'restart'

export type Options = {
  action: Action
  name: string
  target: string
  exclude: string
  all: boolean
  allowCli: boolean
  force: boolean
  yes: boolean
  dryRun: boolean
  cwd: string
  log: string
  timeout: number
  run: string[]
}

// ------------------------------------------------------------------ options

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

export function parseArgs(argv: string[]): Options {
  const options: Options = {
    action: 'list',
    name: 'bun',
    target: '',
    exclude: '',
    all: false,
    allowCli: false,
    force: false,
    yes: false,
    dryRun: false,
    cwd: process.cwd(),
    log: '',
    timeout: 8,
    run: [],
  }

  const rest: string[] = []
  let seenSeparator = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (seenSeparator) {
      rest.push(arg)
      continue
    }
    if (arg === '--') {
      seenSeparator = true
      continue
    }
    const next = () => {
      const value = argv[++i]
      if (value === undefined) fail(`Missing value for ${arg}`)
      return value
    }
    switch (arg) {
      case 'list':
      case 'kill':
      case 'restart':
        options.action = arg
        break
      case '--name':
        options.name = next()
        break
      case '--target':
        options.target = next()
        break
      case '--exclude':
        options.exclude = next()
        break
      case '--all':
        options.all = true
        break
      case '--allow-cli':
        options.allowCli = true
        break
      case '--force':
        options.force = true
        break
      case '--yes':
      case '-y':
        options.yes = true
        break
      case '--dry-run':
        options.dryRun = true
        break
      case '--cwd':
        options.cwd = next()
        break
      case '--log':
        options.log = next()
        break
      case '--timeout':
        options.timeout = Number(next())
        break
      case '--help':
      case '-h':
        printHelp()
        process.exit(0)
        break
      default:
        if (arg.startsWith('-')) fail(`Unknown option: ${arg}`)
        break
    }
  }

  options.run = rest
  return options
}

function printHelp(): void {
  console.log(`Kill or restart a local service by process name.

Usage:
  bun scripts/safe-restart.ts list [options]
  bun scripts/safe-restart.ts kill [options]
  bun scripts/safe-restart.ts restart [options] -- <command...>

Options:
  --name <name>     process name to match (default: bun; "any" matches all)
  --target <text>   only match processes whose command line contains <text>
  --exclude <text>  never match processes whose command line contains <text>
  --all             allow acting without --target
  --allow-cli       also allow stopping FoolCode CLI processes (off by default)
  --force           skip the graceful stop and kill right away
  --yes, -y         do not ask for confirmation
  --dry-run         print what would happen, change nothing
  --cwd <dir>       working directory of the restarted process
  --log <file>      log file of the restarted process
                    (default: <cwd>/.fool/logs/<name>.log)
  --timeout <sec>   seconds to wait for a process to exit (default: 8)

The name is compared without the .exe suffix, so --name bun selects bun.exe on
Windows and bun on Linux. The current process, its ancestors and their
children are never killed, and FoolCode CLI processes are skipped unless
--allow-cli is given, so the session that runs this script keeps working.`)
}

// ------------------------------------------------------------ process table

/**
 * Windows has no /proc, so the process table comes from CIM. CommandLine is
 * needed to narrow by --target and to recognize a FoolCode CLI.
 */
function listWindowsProcesses(): ProcInfo[] {
  const script =
    'Get-CimInstance Win32_Process | ' +
    'Select-Object ProcessId,ParentProcessId,Name,CommandLine | ' +
    'ConvertTo-Json -Compress'
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error) fail(`Failed to list processes: ${result.error.message}`)
  const text = (result.stdout || '').trim()
  if (!text) return []
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('Failed to parse the process list from PowerShell')
  }
  if (!Array.isArray(parsed)) parsed = [parsed]
  return parsed
    .filter(entry => entry && entry.ProcessId)
    .map(entry => ({
      pid: Number(entry.ProcessId),
      ppid: Number(entry.ParentProcessId) || 0,
      name: String(entry.Name || ''),
      cmd: String(entry.CommandLine || ''),
    }))
}

/**
 * Linux reads /proc directly: no ps, no shell, no spawn.
 */
function listPosixProcesses(): ProcInfo[] {
  const procs: ProcInfo[] = []
  let entries: string[]
  try {
    entries = fs.readdirSync('/proc')
  } catch {
    fail('Failed to read /proc')
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      // "pid (comm) state ppid ..." — comm may contain spaces and brackets.
      const open = stat.indexOf('(')
      const close = stat.lastIndexOf(')')
      if (open < 0 || close < 0) continue
      const name = stat.slice(open + 1, close)
      const ppid = Number(stat.slice(close + 2).trim().split(/\s+/)[1]) || 0
      const cmd = fs
        .readFileSync(`/proc/${pid}/cmdline`, 'utf8')
        .replace(/\0/g, ' ')
        .trim()
      procs.push({ pid, ppid, name, cmd })
    } catch {
      // The process exited while we were reading it.
    }
  }
  return procs
}

function listProcesses(): ProcInfo[] {
  return IS_WIN ? listWindowsProcesses() : listPosixProcesses()
}

/** Compare names without the .exe suffix so --name bun works on both. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\.exe$/, '')
}

/**
 * Processes that must never be killed: this script, everything it descends
 * from (the CLI that invoked it, its shell, the editor) and everything it
 * spawned. Killing any of them ends the session that asked for the restart.
 */
export function protectedPids(procs: ProcInfo[]): Set<number> {
  const byPid = new Map<number, ProcInfo>()
  const children = new Map<number, number[]>()
  for (const proc of procs) {
    byPid.set(proc.pid, proc)
    const list = children.get(proc.ppid)
    if (list) list.push(proc.pid)
    else children.set(proc.ppid, [proc.pid])
  }

  const protectedSet = new Set<number>([process.pid])

  let current = byPid.get(process.pid)
  while (current) {
    protectedSet.add(current.pid)
    current = byPid.get(current.ppid)
  }

  const stack = [process.pid]
  while (stack.length > 0) {
    const pid = stack.pop() as number
    for (const child of children.get(pid) || []) {
      if (protectedSet.has(child)) continue
      protectedSet.add(child)
      stack.push(child)
    }
  }

  return protectedSet
}

/**
 * A FoolCode CLI process (`foolcode.js` from the extension bundle, or the
 * source entry point). Stopping one ends the session that owns it, so these
 * are skipped unless the user explicitly asks for it.
 */
export function looksLikeFoolCode(proc: ProcInfo): boolean {
  const cmd = proc.cmd.toLowerCase()
  return cmd.includes('foolcode.js') || cmd.includes('entrypoints/cli.tsx')
}

// ---------------------------------------------------------------- selection

type Skipped = {
  proc: ProcInfo
  reason: string
}

export type Selection = {
  candidates: ProcInfo[]
  skipped: Skipped[]
}

export function selectProcesses(
  procs: ProcInfo[],
  options: Options,
): Selection {
  const protectedSet = protectedPids(procs)
  const target = options.target.toLowerCase()
  const exclude = options.exclude.toLowerCase()
  const nameFilter = normalizeName(options.name)

  const candidates: ProcInfo[] = []
  const skipped: Skipped[] = []

  for (const proc of procs) {
    if (
      options.name.toLowerCase() !== 'any' &&
      normalizeName(proc.name) !== nameFilter
    ) {
      continue
    }
    if (target && !proc.cmd.toLowerCase().includes(target)) continue
    if (exclude && proc.cmd.toLowerCase().includes(exclude)) continue
    if (protectedSet.has(proc.pid)) {
      skipped.push({ proc, reason: 'protected' })
      continue
    }
    if (!options.allowCli && looksLikeFoolCode(proc)) {
      skipped.push({ proc, reason: 'cli' })
      continue
    }
    candidates.push(proc)
  }

  return { candidates, skipped }
}

// ------------------------------------------------------------------ killing

function isAlive(pid: number): boolean {
  if (IS_WIN) {
    const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], {
      encoding: 'utf8',
    })
    if (result.error) return false
    return new RegExp(`\\b${pid}\\b`).test(result.stdout || '')
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Stop a process and everything it spawned.
 *
 * tree-kill is the cross-platform piece: on Windows it runs
 * `taskkill /pid <pid> /T /F`, on Linux it walks the process tree itself and
 * signals every descendant. A service usually has children (the CLI it
 * drives) that must not survive it.
 */
async function stopProcess(proc: ProcInfo, options: Options): Promise<void> {
  if (!IS_WIN && !options.force) {
    await new Promise<void>(resolve => {
      treeKill(proc.pid, 'SIGTERM', () => resolve())
    })
    const deadline = Date.now() + options.timeout * 1000
    while (Date.now() < deadline) {
      if (!isAlive(proc.pid)) return
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }

  await new Promise<void>(resolve => {
    treeKill(proc.pid, 'SIGKILL', () => resolve())
  })
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (!isAlive(proc.pid)) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  console.error(`  pid ${proc.pid} is still alive after SIGKILL`)
}

// ------------------------------------------------------------------ restart

/**
 * Locate an executable on PATH the way cmd.exe does, so `bun` resolves to
 * `bun.cmd` (the npm shim) instead of the raw binary.
 */
function findExecutableOnWindows(command: string): string | undefined {
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map(extension => extension.toLowerCase())
  const hasExtension = /\.[^\\/]+$/.test(command)
  const names = hasExtension
    ? [command]
    : extensions.map(extension => `${command}${extension}`)
  const isPath = path.isAbsolute(command) || /[\\/]/.test(command)

  if (isPath) {
    for (const name of names) {
      if (fs.existsSync(name)) return name
    }
    return undefined
  }

  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return undefined
}

function quoteForCmd(value: string): string {
  const text = String(value)
  if (!/[\s"&|<>^]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * Decide how to launch the command.
 *
 * npm installs Bun on Windows as a `bun.cmd` shim, which cannot be executed
 * directly and which rejects arguments containing cmd metacharacters. When the
 * command is that shim we use the Bun binary this script itself runs under;
 * any other shim goes through cmd.exe with every argument quoted.
 */
function resolveLaunch(run: string[]): {
  file: string
  args: string[]
  verbatim: boolean
} {
  const [command, ...args] = run
  if (!IS_WIN) return { file: command, args, verbatim: false }

  const resolved = findExecutableOnWindows(command)
  if (!resolved || !/\.(cmd|bat)$/i.test(resolved)) {
    return { file: command, args, verbatim: false }
  }
  if (/(^|[\\/])bun(\.cmd)?$/i.test(resolved)) {
    return { file: process.execPath, args, verbatim: false }
  }
  const line = [resolved, ...args].map(quoteForCmd).join(' ')
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', line], verbatim: true }
}

function defaultLogFile(cwd: string, run: string[]): string {
  // Prefer a file argument (`bun run server.ts` -> server.log) over the
  // command name (`bun` -> bun.log).
  const fileish = run
    .slice(1)
    .find(value => !value.startsWith('-') && /\.[a-z0-9]+$/i.test(value))
  const base = path.basename(fileish || run[0] || 'service')
  const slug = base.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-')
  return path.join(cwd, '.fool', 'logs', `${slug || 'service'}.log`)
}

function spawnDetached(
  run: string[],
  cwd: string,
  logFile: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const fd = fs.openSync(logFile, 'a')
    fs.writeSync(fd, `\n=== ${new Date().toISOString()} ${run.join(' ')} ===\n`)
    const launch = resolveLaunch(run)
    const child = spawn(launch.file, launch.args, {
      cwd,
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      stdio: ['ignore', fd, fd],
      env: process.env,
    })
    // The child owns a copy of the log handle; the parent must not keep it
    // open, otherwise the script holds the file until it exits.
    const closeFd = () => {
      try {
        fs.closeSync(fd)
      } catch {
        // already closed
      }
    }
    child.once('spawn', () => {
      // Detach from the parent's lifetime: the service must outlive this
      // script instead of dying with the shell that ran it.
      child.unref()
      closeFd()
      resolve(child.pid as number)
    })
    child.once('error', error => {
      closeFd()
      reject(error)
    })
  })
}

// ------------------------------------------------------------------- output

function truncate(value: string, max: number): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length > max ? `${single.slice(0, max - 1)}…` : single
}

function printTable(rows: ProcInfo[], skipped: Skipped[]): void {
  if (rows.length === 0 && skipped.length === 0) {
    console.log('No matching process.')
    return
  }
  const all = [...skipped.map(entry => entry.proc), ...rows]
  const pidWidth = Math.max(5, ...all.map(proc => proc.pid.toString().length))
  const ppidWidth = Math.max(5, ...all.map(proc => proc.ppid.toString().length))
  const nameWidth = Math.max(4, ...all.map(proc => proc.name.length))
  const header = `${'PID'.padEnd(pidWidth)} ${'PPID'.padEnd(ppidWidth)} ${'NAME'.padEnd(
    nameWidth,
  )} STATE      COMMAND`
  console.log(header)
  console.log('-'.repeat(Math.min(120, header.length + 40)))
  for (const { proc, reason } of skipped) {
    console.log(
      `${String(proc.pid).padEnd(pidWidth)} ${String(proc.ppid).padEnd(
        ppidWidth,
      )} ${proc.name.padEnd(nameWidth)} ${reason.padEnd(9)} ${truncate(proc.cmd, 88)}`,
    )
  }
  for (const proc of rows) {
    console.log(
      `${String(proc.pid).padEnd(pidWidth)} ${String(proc.ppid).padEnd(
        ppidWidth,
      )} ${proc.name.padEnd(nameWidth)} ${'candidate'.padEnd(9)} ${truncate(
        proc.cmd,
        88,
      )}`,
    )
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  const answer = await new Promise<string>(resolve =>
    rl.question(`${question} [y/N] `, resolve),
  )
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

// --------------------------------------------------------------------- main

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))

  if (options.action === 'restart' && options.run.length === 0) {
    fail('restart needs the command to run after `--`, e.g. `... -- bun run x.ts`')
  }
  if (
    (options.action === 'kill' || options.action === 'restart') &&
    !options.target &&
    !options.all
  ) {
    fail(
      'Refusing to act on every matching process. Pass --target <text> or --all.',
    )
  }

  const { candidates, skipped } = selectProcesses(listProcesses(), options)

  if (options.action === 'list') {
    printTable(candidates, skipped)
    if (skipped.length > 0) {
      console.log(
        `\n${skipped.length} process(es) kept alive (protected = self/ancestors, cli = FoolCode CLI).`,
      )
    }
    return
  }

  if (candidates.length === 0) {
    if (skipped.length > 0) printTable(candidates, skipped)
    if (options.action === 'kill') {
      console.log('No matching process to stop.')
      return
    }
    console.log('Nothing to stop, starting the service.')
  } else {
    printTable(candidates, skipped)

    const dangerous = candidates.filter(looksLikeFoolCode)
    if (dangerous.length > 0) {
      console.log(
        '\nWarning: the selection contains a FoolCode CLI process; stopping it ends that session.',
      )
    }

    if (options.dryRun) {
      console.log(`\n[dry-run] would stop ${candidates.length} process(es).`)
      return
    }

    if (!options.yes) {
      const ok = await confirm(
        `Stop ${candidates.length} process(es) (${candidates
          .map(proc => proc.pid)
          .join(', ')})?`,
      )
      if (!ok) {
        console.log('Cancelled.')
        return
      }
    }

    for (const proc of candidates) {
      process.stdout.write(`stopping pid ${proc.pid} ... `)
      await stopProcess(proc, options)
      console.log('done')
    }
  }

  if (options.action === 'kill') return

  if (options.dryRun) {
    console.log(`[dry-run] would start: ${options.run.join(' ')}`)
    return
  }

  const logFile = options.log
    ? path.resolve(options.cwd, options.log)
    : defaultLogFile(options.cwd, options.run)
  let pid = 0
  try {
    pid = await spawnDetached(options.run, options.cwd, logFile)
  } catch (error) {
    console.error(
      `Failed to start ${options.run.join(' ')}: ${(error as Error).message}`,
    )
    process.exit(1)
  }
  console.log(`started pid ${pid}: ${options.run.join(' ')}`)
  console.log(`log: ${logFile}`)
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error)
    process.exit(1)
  })
}
