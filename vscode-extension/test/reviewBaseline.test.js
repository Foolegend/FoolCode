'use strict'

/**
 * Headless tests for the changed-files review baseline.
 *
 * Run from the repository root:
 *   node vscode-extension/test/reviewBaseline.test.js
 */

const assert = require('node:assert')

const {
  baselineKey,
  resolveBaseline,
  resolveBaselineSource,
  BaselineSources,
  clearAcceptedHunksFor,
  acceptedSignaturesFor,
} = require('../src/reviewBaseline')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('an accepted baseline wins over the session checkpoint', () => {
  const base = resolveBaseline({
    accepted: 'accepted content',
    snapshot: { found: true, existed: true, content: 'checkpoint content' },
  })
  assert.deepStrictEqual(base, {
    existed: true,
    content: 'accepted content',
  })
})

test('the session checkpoint is the baseline while a file is pending', () => {
  const base = resolveBaseline({
    snapshot: { found: true, existed: true, content: 'checkpoint content' },
  })
  assert.deepStrictEqual(base, {
    existed: true,
    content: 'checkpoint content',
  })
})

test('a file that did not exist at the baseline reports existed: false', () => {
  const base = resolveBaseline({
    snapshot: { found: true, existed: false, content: '' },
  })
  assert.deepStrictEqual(base, { existed: false, content: '' })
})

test('no baseline is reported when neither source is known', () => {
  assert.strictEqual(resolveBaseline({}), undefined)
  assert.strictEqual(resolveBaseline(), undefined)
  assert.strictEqual(
    resolveBaseline({ snapshot: { found: false } }),
    undefined,
  )
})

test('an empty accepted content is still a baseline', () => {
  const base = resolveBaseline({
    accepted: '',
    snapshot: { found: true, existed: true, content: 'checkpoint content' },
  })
  assert.deepStrictEqual(base, { existed: true, content: '' })
})

test('baselineKey folds case on Windows only', () => {
  const windows = process.platform === 'win32'
  assert.strictEqual(
    baselineKey('C:\\Repo\\File.ts') === 'c:\\repo\\file.ts',
    windows,
  )
  assert.strictEqual(
    baselineKey('/Repo/File.ts') === '/Repo/File.ts',
    !windows,
  )
})

test('clearAcceptedHunksFor drops only the given file', () => {
  const accepted = new Set([
    'C:\\repo\\a.ts:aaaa',
    'C:\\repo\\b.ts:bbbb',
    'C:\\repo\\a.ts:cccc',
  ])
  clearAcceptedHunksFor(accepted, 'C:\\repo\\a.ts')
  assert.deepStrictEqual(
    [...accepted].sort(),
    ['C:\\repo\\b.ts:bbbb'],
  )
})

test('clearAcceptedHunksFor matches paths case-insensitively on Windows', () => {
  const accepted = new Set(['C:\\repo\\a.ts:aaaa'])
  clearAcceptedHunksFor(accepted, 'c:\\REPO\\a.ts')
  assert.strictEqual(
    accepted.size,
    process.platform === 'win32' ? 0 : 1,
  )
})

test('clearAcceptedHunksFor ignores keys without a separator', () => {
  const accepted = new Set(['no-separator'])
  clearAcceptedHunksFor(accepted, 'C:\\repo\\a.ts')
  assert.deepStrictEqual([...accepted], ['no-separator'])
})

test('acceptedSignaturesFor returns the signatures of one file', () => {
  const accepted = new Set([
    'C:\\repo\\a.ts:aaaa',
    'C:\\repo\\b.ts:bbbb',
    'C:\\repo\\a.ts:cccc',
  ])
  const signatures = acceptedSignaturesFor(accepted, 'C:\\repo\\a.ts')
  assert.deepStrictEqual([...signatures].sort(), ['aaaa', 'cccc'])
})

test('acceptedSignaturesFor matches paths case-insensitively on Windows', () => {
  const accepted = new Set(['C:\\repo\\a.ts:aaaa'])
  const signatures = acceptedSignaturesFor(accepted, 'c:\\REPO\\a.ts')
  assert.strictEqual(signatures.size, process.platform === 'win32' ? 1 : 0)
})

test('a baseline source may be a plain string', () => {
  assert.deepStrictEqual(resolveBaselineSource('content'), {
    hasBaseline: true,
    content: 'content',
  })
})

test('a baseline source may be a function returning the baseline', () => {
  const source = resolveBaselineSource(() => 'live content')
  assert.deepStrictEqual(source, {
    hasBaseline: true,
    content: 'live content',
  })
})

test('a baseline source is re-read on every call', () => {
  let content = 'first'
  const source = () => content
  assert.strictEqual(resolveBaselineSource(source).content, 'first')
  content = 'second'
  assert.strictEqual(resolveBaselineSource(source).content, 'second')
})

test('an empty baseline is still a baseline', () => {
  assert.deepStrictEqual(resolveBaselineSource(''), {
    hasBaseline: true,
    content: '',
  })
  assert.deepStrictEqual(resolveBaselineSource(() => ''), {
    hasBaseline: true,
    content: '',
  })
})

test('a missing baseline is reported as absent', () => {
  assert.deepStrictEqual(resolveBaselineSource(undefined), {
    hasBaseline: false,
    content: undefined,
  })
  assert.deepStrictEqual(resolveBaselineSource(() => undefined), {
    hasBaseline: false,
    content: undefined,
  })
})

test('BaselineSources finds the diffs opened for a file', () => {
  const sources = new BaselineSources()
  sources.set('uri-a', { uri: 'uri-a', filePath: 'C:\\repo\\a.ts' })
  sources.set('uri-b', { uri: 'uri-b', filePath: 'C:\\repo\\b.ts' })
  const found = sources.forFile('C:\\repo\\a.ts')
  assert.strictEqual(found.length, 1)
  assert.strictEqual(found[0].uri, 'uri-a')
})

test('BaselineSources matches paths case-insensitively on Windows', () => {
  const sources = new BaselineSources()
  sources.set('uri-a', { uri: 'uri-a', filePath: 'C:\\repo\\a.ts' })
  const found = sources.forFile('c:\\REPO\\a.ts')
  assert.strictEqual(found.length, process.platform === 'win32' ? 1 : 0)
})

test('BaselineSources keeps every diff of a file', () => {
  const sources = new BaselineSources()
  sources.set('uri-a', { uri: 'uri-a', filePath: 'C:\\repo\\a.ts' })
  sources.set('uri-b', { uri: 'uri-b', filePath: 'C:\\repo\\a.ts' })
  assert.strictEqual(sources.forFile('C:\\repo\\a.ts').length, 2)
})

test('BaselineSources drops a closed diff', () => {
  const sources = new BaselineSources()
  sources.set('uri-a', { uri: 'uri-a', filePath: 'C:\\repo\\a.ts' })
  sources.delete('uri-a')
  assert.strictEqual(sources.forFile('C:\\repo\\a.ts').length, 0)
  assert.strictEqual(sources.get('uri-a'), undefined)
})

let failed = 0
for (const { name, fn } of tests) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok - ${name}`)
    console.error(error.stack)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`)
process.exit(failed === 0 ? 0 : 1)
