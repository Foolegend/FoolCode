#!/usr/bin/env bun
/**
 * One-click build for the FoolCode VS Code extension.
 *
 *   bun vscode-extension/scripts/package.ts
 *   bun vscode-extension/scripts/package.ts --install
 *   bun vscode-extension/scripts/package.ts --skip-bundle
 *
 * Steps:
 *   1. `bun install` in the repository root when node_modules is missing
 *   2. run the unit test suite (`bun test`)
 *   3. bundle the FoolCode CLI into vscode-extension/bundled/foolcode.js
 *   4. vendor the ripgrep binaries into vscode-extension/bundled/vendor/ripgrep
 *   5. package the extension as vscode-extension/foolcode-vscode-<version>.vsix
 *   6. optionally install the VSIX into the local VS Code
 *
 * Run it with Bun (it uses process.execPath for the build steps).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const extensionDir = resolve(scriptDir, '..')
const repoRoot = resolve(extensionDir, '..')
const args = process.argv.slice(2)

if (args.includes('-h') || args.includes('--help')) {
  console.log(`Usage: bun vscode-extension/scripts/package.ts [options]

Options:
  --install        Install the VSIX into VS Code after building
  --skip-tests     Skip the unit test suite
  --skip-bundle    Reuse the existing bundled/foolcode.js
  --skip-ripgrep   Reuse the already vendored ripgrep binaries
  --force-ripgrep  Re-download the vendored ripgrep binaries
  --help, -h       Show this help
`)
  process.exit(0)
}

if (!process.versions.bun) {
  console.error('This script must be run with Bun (bun vscode-extension/scripts/package.ts).')
  process.exit(1)
}

const skipTests = args.includes('--skip-tests')
const skipBundle = args.includes('--skip-bundle')
const skipRipgrep = args.includes('--skip-ripgrep')
const forceRipgrep = args.includes('--force-ripgrep')
const install = args.includes('--install')
const started = Date.now()

function run(command: string[], cwd: string): void {
  console.log(`\n$ ${command.join(' ')}`)
  const result = spawnSync(command[0], command.slice(1), {
    cwd,
    stdio: 'inherit',
    env: process.env,
    // Windows .cmd shims need a shell; Bun itself is an .exe.
    shell: process.platform === 'win32' && /\.cmd$/i.test(command[0]),
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function assertFile(path: string, label: string): void {
  if (!existsSync(path) || statSync(path).size === 0) {
    throw new Error(`${label} was not created: ${path}`)
  }
}

function megabytes(path: string): string {
  return (statSync(path).size / 1024 / 1024).toFixed(2)
}

try {
  if (!existsSync(join(repoRoot, 'node_modules'))) {
    console.log('Installing repository dependencies (node_modules is missing)...')
    run([process.execPath, 'install'], repoRoot)
  }

  // Catch regressions before producing a VSIX. The suite is fast (~1s) and
  // needs no external services; --skip-tests is the escape hatch.
  if (skipTests) {
    console.log('Skipping the unit test suite (--skip-tests)')
  } else {
    run([process.execPath, 'test'], repoRoot)
  }

  const bundlePath = join(extensionDir, 'bundled', 'foolcode.js')
  if (skipBundle) {
    assertFile(bundlePath, 'Bundled CLI (remove --skip-bundle to build it)')
    console.log(`Reusing ${bundlePath}`)
  } else {
    mkdirSync(dirname(bundlePath), { recursive: true })
    run(
      [
        process.execPath,
        'build',
        '--target=bun',
        '--outfile',
        bundlePath,
        join(extensionDir, 'src', 'bundle-entry.ts'),
      ],
      repoRoot,
    )
    assertFile(bundlePath, 'Bundled CLI')
  }

  // The bundled CLI resolves ripgrep as
  // bundled/vendor/ripgrep/<arch>-<platform>/rg[.exe] (src/utils/ripgrep.ts),
  // so the VSIX has to carry those binaries or every Grep/Glob call fails
  // with `ENOENT ... uv_spawn ... rg.exe`.
  if (skipRipgrep) {
    console.log('Reusing vendored ripgrep binaries (remove --skip-ripgrep to refresh them)')
  } else {
    run(
      [
        process.execPath,
        join(scriptDir, 'vendor-ripgrep.ts'),
        ...(forceRipgrep ? ['--force'] : []),
      ],
      repoRoot,
    )
  }

  const pkg = JSON.parse(
    readFileSync(join(extensionDir, 'package.json'), 'utf8'),
  ) as { version?: string }
  const version = String(pkg.version || '0.0.0')
  const vsixPath = join(
    extensionDir,
    `foolcode-vscode-${version}.vsix`,
  )
  rmSync(vsixPath, { force: true })

  // Prefer Bun's own package runner; fall back to npx when available.
  const vsceArgs = [
    'package',
    '--no-dependencies',
    '--allow-missing-repository',
    '--out',
    vsixPath,
  ]
  const bunx = spawnSync(
    process.execPath,
    ['x', '--bun', '@vscode/vsce', ...vsceArgs],
    { cwd: extensionDir, stdio: 'inherit', env: process.env },
  )
  if (bunx.status !== 0) {
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
    run([npx, '--yes', '@vscode/vsce', ...vsceArgs], extensionDir)
  }
  assertFile(vsixPath, 'VSIX')

  if (install) {
    const code = process.platform === 'win32' ? 'code.cmd' : 'code'
    run(
      [code, '--install-extension', vsixPath, '--force'],
      repoRoot,
    )
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`\nDone in ${seconds}s`)
  console.log(`  version: ${version}`)
  console.log(`  bundle:  ${bundlePath} (${megabytes(bundlePath)} MB)`)
  console.log(`  vsix:    ${vsixPath} (${megabytes(vsixPath)} MB)`)
  if (install) {
    console.log('\nInstalled into VS Code. Reload the window to activate it.')
  } else {
    console.log(`\nInstall with:\n  code --install-extension "${vsixPath}" --force`)
  }
} catch (error) {
  console.error(
    `\n[package] ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}
