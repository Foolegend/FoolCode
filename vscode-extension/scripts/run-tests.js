#!/usr/bin/env node
'use strict'

/**
 * Runs the extension's self-contained tests (plain node scripts, node:assert).
 *
 * The integration tests need a local mock API or mock image server and are
 * listed at the end instead of being run here:
 *   - session / bundle / ideCli  → `bun run vscode-extension/test/mock-write.ts`
 *   - imageInput                 → `bun run vscode-extension/test/mock-image.ts`
 *
 * Run from the repository root or with `bun run --cwd vscode-extension test`.
 */

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const testDir = path.join(__dirname, '..', 'test')

const INTEGRATION = {
  'session.test.js': 'bun run vscode-extension/test/mock-write.ts',
  'bundle.test.js': 'bun run vscode-extension/test/mock-write.ts',
  'ideCli.test.js': 'bun run vscode-extension/test/mock-write.ts',
  'imageInput.test.js': 'bun run vscode-extension/test/mock-image.ts',
}

const files = fs
  .readdirSync(testDir)
  .filter(name => name.endsWith('.test.js') && !(name in INTEGRATION))
  .sort()

let failed = 0
for (const file of files) {
  console.log(`\n=== ${file}`)
  const result = spawnSync(process.execPath, [path.join(testDir, file)], {
    stdio: 'inherit',
  })
  if (result.status !== 0) failed++
}

if (files.length === 0) {
  console.error(`No test files found in ${testDir}`)
  process.exit(1)
}

console.log(
  `\n${files.length - failed}/${files.length} self-contained test files passed.`,
)
if (failed > 0) process.exit(1)

console.log('\nIntegration tests (start the mock server first):')
for (const [file, command] of Object.entries(INTEGRATION)) {
  console.log(`  ${command}\n  node vscode-extension/test/${file}`)
}
