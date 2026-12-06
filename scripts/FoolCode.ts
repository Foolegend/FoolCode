#!/usr/bin/env bun
/**
 * FoolCode 启动器。
 *
 * 由同目录的 FoolCode.cmd（Windows cmd / PowerShell）和 FoolCode（Git Bash /
 * WSL）调用。也可以直接运行：bun scripts/FoolCode.ts [--mode <模式>] [-- CLI 参数...]
 *
 * 启动模式决定附加到 CLI 的参数，例如 plan 模式会加上
 * --permission-mode plan。模式来源优先级（高到低）：
 *
 *   1. 命令行 --mode <mode>
 *   2. 环境变量 FOOLCODE_MODE
 *   3. <repo>/scripts/foolcode.config.json 的 "mode"
 *   4. ~/.fool/foolcode.config.json 的 "mode"
 *   5. 内置默认 interactive
 *
 * 启动时把工作目录切到仓库根目录。模型配置可以放在仓库根目录的 .env
 * （FOOL_ANTHROPIC_*，Bun 只从当前工作目录加载），也可以放在
 * ~/.fool/settings.json 的 "env" 块（ANTHROPIC_*）。
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')

type Mode = {
  description: string
  args: string[]
}

const MODES: Record<string, Mode> = {
  interactive: { description: '交互式会话（默认）', args: [] },
  plan: {
    description: '只读规划模式，不修改文件',
    args: ['--permission-mode', 'plan'],
  },
  acceptEdits: {
    description: '自动接受文件编辑',
    args: ['--permission-mode', 'acceptEdits'],
  },
  bypass: {
    description: '跳过所有权限检查（危险，仅在可信沙箱/隔离环境使用）',
    args: ['--permission-mode', 'bypassPermissions'],
  },
  bare: {
    description: '最小化启动，跳过 hooks/LSP/插件同步',
    args: ['--bare'],
  },
  print: {
    description: '非交互单次查询（配合提示词使用）',
    args: ['--print'],
  },
}

function printModes(): void {
  console.log('')
  console.log('FoolCode 启动模式:')
  for (const [name, mode] of Object.entries(MODES)) {
    console.log(`    ${name.padEnd(12)} ${mode.description}`)
  }
  console.log('')
  console.log('用法:')
  console.log('    FoolCode                    使用默认模式启动')
  console.log('    FoolCode <参数...>          转发参数给 CLI（默认模式）')
  console.log('    FoolCode --mode <模式>      本次使用指定模式')
  console.log('    FoolCode --modes            列出所有模式')
  console.log('    FoolCode --show-config      查看模型配置（settings.json / .env，token 脱敏）')
  console.log('')
  console.log('设置默认模式（优先级从高到低）:')
  console.log('    1. 命令行 --mode <模式>')
  console.log('    2. 环境变量 FOOLCODE_MODE')
  console.log('    3. <仓库>/scripts/foolcode.config.json')
  console.log('    4. ~/.fool/foolcode.config.json')
  console.log('')
  console.log('配置文件格式: { "mode": "plan" }')
  console.log('模板见 scripts/foolcode.config.example.json')
  console.log('')
}

function fail(message: string): never {
  console.error(`[错误] ${message}`)
  process.exit(1)
}

type ModelConfig = {
  source: string
  baseUrl?: string
  model?: string
  sonnet?: string
  opus?: string
  haiku?: string
  autoCompact?: string
  token?: string
}

function parseDotEnv(envPath: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2) {
      const first = value[0]
      const last = value[value.length - 1]
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1)
      }
    }
    map.set(key, value)
  }
  return map
}

function hasModelConfig(config: ModelConfig): boolean {
  return Boolean(config.baseUrl || config.model || config.token)
}

function readDotEnvModels(): ModelConfig | undefined {
  const envPath = join(repoRoot, '.env')
  if (!existsSync(envPath)) return undefined
  const map = parseDotEnv(envPath)
  if (map.size === 0) return undefined
  const config: ModelConfig = {
    source: envPath,
    baseUrl: map.get('FOOL_ANTHROPIC_BASE_URL'),
    model: map.get('FOOL_ANTHROPIC_MODEL'),
    sonnet: map.get('FOOL_ANTHROPIC_DEFAULT_SONNET_MODEL'),
    opus: map.get('FOOL_ANTHROPIC_DEFAULT_OPUS_MODEL'),
    haiku: map.get('FOOL_ANTHROPIC_DEFAULT_HAIKU_MODEL'),
    autoCompact: map.get('FOOL_CODE_AUTO_COMPACT_WINDOW'),
    token:
      map.get('FOOL_ANTHROPIC_AUTH_TOKEN') ??
      map.get('FOOL_ANTHROPIC_API_KEY'),
  }
  return hasModelConfig(config) ? config : undefined
}

function readSettingsModels(): ModelConfig | undefined {
  const configHome = process.env.FOOL_CONFIG_DIR || join(homedir(), '.fool')
  const settingsPath = join(configHome, 'settings.json')
  if (!existsSync(settingsPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      env?: Record<string, unknown>
    }
    const env = parsed.env ?? {}
    const get = (key: string): string | undefined => {
      const value = env[key]
      return typeof value === 'string' ? value : undefined
    }
    const config: ModelConfig = {
      source: settingsPath,
      baseUrl: get('ANTHROPIC_BASE_URL'),
      model: get('ANTHROPIC_MODEL'),
      sonnet: get('ANTHROPIC_DEFAULT_SONNET_MODEL'),
      opus: get('ANTHROPIC_DEFAULT_OPUS_MODEL'),
      haiku: get('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
      autoCompact: get('FOOL_CODE_AUTO_COMPACT_WINDOW'),
      token: get('ANTHROPIC_AUTH_TOKEN') ?? get('ANTHROPIC_API_KEY'),
    }
    return hasModelConfig(config) ? config : undefined
  } catch {
    return undefined
  }
}

function printModelConfig(config: ModelConfig): void {
  console.log(`  模型配置 (${config.source}):`)
  const rows: Array<[string, string | undefined]> = [
    ['BASE_URL', config.baseUrl],
    ['MODEL', config.model],
    ['DEFAULT_SONNET_MODEL', config.sonnet],
    ['DEFAULT_OPUS_MODEL', config.opus],
    ['DEFAULT_HAIKU_MODEL', config.haiku],
    ['AUTO_COMPACT_WINDOW', config.autoCompact],
  ]
  for (const [label, value] of rows) {
    if (value) console.log(`    ${label.padEnd(30)} ${value}`)
  }
  console.log(
    `    ${'AUTH_TOKEN'.padEnd(30)} ${
      config.token ? `已设置 (长度 ${config.token.length})` : '未设置'
    }`,
  )
}

/** 打印 settings.json / .env 中的模型配置（token 只显示是否设置和长度）。 */
function showConfig(): void {
  const configs = [readSettingsModels(), readDotEnvModels()].filter(
    (config): config is ModelConfig => config !== undefined,
  )
  if (configs.length === 0) {
    console.log('  未找到模型配置。')
    console.log('  推荐：~/.fool/settings.json 的 "env" 块（ANTHROPIC_*）')
    console.log(`  或：  ${join(repoRoot, '.env')}（FOOL_ANTHROPIC_*）`)
    return
  }
  for (const config of configs) {
    printModelConfig(config)
    console.log('')
  }
  if (configs.length > 1) {
    console.log(
      '  同时存在时：未设置 FOOL_CODE_PROVIDER_MANAGED_BY_HOST 时 settings.json 优先。',
    )
  }
}

function readConfigMode(path: string): string | undefined {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { mode?: unknown }
    return typeof parsed.mode === 'string' && parsed.mode.trim() ? parsed.mode.trim() : undefined
  } catch {
    console.error(`[警告] 配置文件解析失败，已忽略: ${path}`)
    return undefined
  }
}

function resolveMode(requested: string | undefined): { mode: string; source: string } {
  if (requested) return { mode: requested, source: '命令行 --mode' }

  const fromEnv = process.env.FOOLCODE_MODE?.trim()
  if (fromEnv) return { mode: fromEnv, source: '环境变量 FOOLCODE_MODE' }

  const configCandidates = [
    join(repoRoot, 'scripts', 'foolcode.config.json'),
    join(homedir(), '.fool', 'foolcode.config.json'),
  ]
  for (const cfgPath of configCandidates) {
    const fromFile = readConfigMode(cfgPath)
    if (fromFile) return { mode: fromFile, source: `配置 ${cfgPath}` }
  }

  return { mode: 'interactive', source: '内置默认' }
}

// --- 解析启动器参数 ----------------------------------------------------------
let requestedMode: string | undefined
let showModes = false
let showCfg = false
const cliArgs: string[] = []

const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!
  if (arg === '--modes') {
    showModes = true
    continue
  }
  if (arg === '--show-config') {
    showCfg = true
    continue
  }
  if (arg === '--mode') {
    const value = argv[i + 1]
    if (value === undefined) fail('--mode 需要一个模式名。用 FoolCode --modes 查看可用模式。')
    requestedMode = value
    i++
    continue
  }
  if (arg === '--') {
    cliArgs.push(...argv.slice(i + 1))
    break
  }
  cliArgs.push(arg)
}

if (showModes) {
  printModes()
  process.exit(0)
}

if (showCfg) {
  showConfig()
  process.exit(0)
}

// --- 解析模式 ----------------------------------------------------------------
const { mode, source } = resolveMode(requestedMode)
const modeDef = MODES[mode]
if (!modeDef) {
  fail(
    `未知模式 '${mode}'（来自: ${source}）。\n` +
      `        可用模式: ${Object.keys(MODES).join(', ')}\n` +
      `        用 FoolCode --modes 查看详情。`,
  )
}

if (mode === 'print' && cliArgs.length === 0) {
  fail('print 模式需要提示词，例如: FoolCode --mode print "帮我看看这个 bug"')
}

// --- 依赖检查 ----------------------------------------------------------------
const depProbe = join(repoRoot, 'node_modules', '@anthropic-ai', 'sdk', 'package.json')
if (!existsSync(depProbe)) {
  console.log('  未检测到依赖，正在执行 bun install ...')
  const install = spawn(process.execPath, ['install'], {
    cwd: repoRoot,
    stdio: 'inherit',
  })
  const code = await new Promise<number>(resolveDone => {
    install.on('exit', c => resolveDone(c ?? 1))
    install.on('error', () => resolveDone(1))
  })
  if (code !== 0) {
    console.error(`[错误] bun install 失败 (exit ${code})`)
    process.exit(code)
  }
}

// --- 启动 CLI ----------------------------------------------------------------
// cwd 设为仓库根目录，确保 Bun 加载仓库的 .env（base URL / token）。
const cliEntry = join(repoRoot, 'src', 'entrypoints', 'cli.tsx')
const preload = join(repoRoot, 'compat', 'preload.ts')

console.log('')
console.log('FoolCode')
console.log(`  模式: ${mode} (${source})`)
if (modeDef.args.length > 0) {
  console.log(`  参数: ${modeDef.args.join(' ')}`)
}
console.log('')

const child = spawn(
  process.execPath,
  ['run', '--preload', preload, cliEntry, ...modeDef.args, ...cliArgs],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  },
)

const exitCode = await new Promise<number>(resolveDone => {
  child.on('exit', (code, signal) => resolveDone(code ?? (signal ? 1 : 0)))
  child.on('error', err => {
    console.error(`[错误] 启动 CLI 失败: ${err.message}`)
    resolveDone(1)
  })
})

process.exit(exitCode)
