'use strict'

/**
 * Headless tests for composer attachment helpers (file mentions, image
 * reading, normalization).
 *
 * Run from the repository root:
 *   node vscode-extension/test/attachments.test.js
 */

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  MAX_FILES,
  mediaTypeForPath,
  normalizeFiles,
  buildFileMentions,
  collectPickedAttachments,
  writeDroppedUploads,
  parseUriList,
  resolveUriTargets,
} = require('../src/attachments')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('maps image extensions to media types', () => {
  assert.strictEqual(mediaTypeForPath('a.png'), 'image/png')
  assert.strictEqual(mediaTypeForPath('a.JPG'), 'image/jpeg')
  assert.strictEqual(mediaTypeForPath('a.jpeg'), 'image/jpeg')
  assert.strictEqual(mediaTypeForPath('a.gif'), 'image/gif')
  assert.strictEqual(mediaTypeForPath('a.webp'), 'image/webp')
  assert.strictEqual(mediaTypeForPath('a.pdf'), '')
  assert.strictEqual(mediaTypeForPath(''), '')
})

test('normalizes file entries and dedupes by resolved path', () => {
  const cwd = path.sep === '\\' ? 'C:\\work' : '/work'
  const file = path.join(cwd, 'src', 'a.ts')
  const list = normalizeFiles([
    { path: file },
    { path: file, name: 'dupe.ts' },
    { path: '' },
    null,
    { path: path.join(cwd, 'b.md'), name: 'notes.md' },
  ])
  assert.deepStrictEqual(list, [
    { path: file, name: 'a.ts' },
    { path: path.join(cwd, 'b.md'), name: 'notes.md' },
  ])
})

test('caps the number of file attachments', () => {
  const files = []
  for (let i = 0; i < MAX_FILES + 3; i++) {
    files.push({ path: `/tmp/f${i}.txt`, name: `f${i}.txt` })
  }
  assert.strictEqual(normalizeFiles(files).length, MAX_FILES)
})

test('builds @file mentions relative to the session cwd', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const a = path.join(cwd, 'src', 'a.ts')
  const b = path.join(cwd, 'docs', 'my file.md')
  assert.strictEqual(
    buildFileMentions([{ path: a }, { path: b }], cwd),
    '@src/a.ts @"docs/my file.md"',
  )
})

test('builds absolute mentions outside the cwd and empty on no files', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const outside = path.join(cwd, '..', 'other.txt')
  const expected = `@${outside.split(path.sep).join('/')}`
  assert.strictEqual(buildFileMentions([{ path: outside }], cwd), expected)
  assert.strictEqual(buildFileMentions([], cwd), '')
  assert.strictEqual(buildFileMentions(undefined, cwd), '')
})

test('collects picked files: images as base64, others and folders as paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-attach-'))
  try {
    const textPath = path.join(dir, 'notes.md')
    const imagePath = path.join(dir, 'shot.png')
    fs.writeFileSync(textPath, '# hello\n')
    fs.writeFileSync(imagePath, Buffer.from([1, 2, 3, 4]))
    const subdir = path.join(dir, 'folder')
    fs.mkdirSync(subdir)

    const { items, warnings } = await collectPickedAttachments([
      textPath,
      imagePath,
      subdir,
      textPath,
    ])
    assert.deepStrictEqual(warnings, [])
    assert.strictEqual(items.length, 3)
    assert.deepStrictEqual(items[0], {
      kind: 'file',
      path: textPath,
      name: 'notes.md',
    })
    assert.deepStrictEqual(items[1], {
      kind: 'image',
      mediaType: 'image/png',
      data: Buffer.from([1, 2, 3, 4]).toString('base64'),
      name: 'shot.png',
    })
    assert.deepStrictEqual(items[2], {
      kind: 'file',
      path: subdir,
      name: 'folder',
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('writes dropped OS files to a temp dir with safe unique names', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-drop-test-'))
  try {
    const { paths, warnings } = writeDroppedUploads(
      [
        { name: '../evil/note.txt', data: Buffer.from('hi').toString('base64') },
        { name: 'note.txt', data: Buffer.from('second').toString('base64') },
        { name: 'bad.exe', data: 'not base64 !!' },
        { name: 'huge.bin', data: Buffer.alloc(16).toString('base64') },
      ],
      { dir, maxBytes: 8 },
    )
    assert.strictEqual(warnings.length, 2)
    assert.match(warnings[0], /bad\.exe/)
    assert.match(warnings[1], /huge\.bin/)
    assert.strictEqual(paths.length, 2)
    assert.strictEqual(path.basename(paths[0]), 'note.txt')
    assert.strictEqual(path.basename(paths[1]), 'note-1.txt')
    assert.strictEqual(
      fs.readFileSync(paths[0], 'utf8'),
      'hi',
    )
    assert.strictEqual(fs.readFileSync(paths[1], 'utf8'), 'second')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('skips oversized images and unreadable paths with warnings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foolcode-attach-'))
  try {
    const imagePath = path.join(dir, 'big.png')
    fs.writeFileSync(imagePath, Buffer.alloc(32))
    const { items, warnings } = await collectPickedAttachments(
      [imagePath, path.join(dir, 'missing.txt')],
      { maxImageBytes: 8 },
    )
    assert.strictEqual(items.length, 0)
    assert.strictEqual(warnings.length, 2)
    assert.match(warnings[0], /big\.png/)
    assert.match(warnings[1], /missing\.txt/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('reports a warning when an image cannot be read', async () => {
  const { items, warnings } = await collectPickedAttachments(
    ['/fake/broken.png'],
    {
      stat: async () => ({
        isFile: () => true,
        isDirectory: () => false,
        size: 4,
      }),
      readFile: async () => {
        throw new Error('denied')
      },
    },
  )
  assert.strictEqual(items.length, 0)
  assert.strictEqual(warnings.length, 1)
  assert.match(warnings[0], /broken\.png/)
})

test('parses text/uri-list payloads and skips comments', () => {
  const list = parseUriList('# comment\r\nfile:///a/b.ts\r\n\r\nfile:///c/d.ts\n')
  assert.deepStrictEqual(list, ['file:///a/b.ts', 'file:///c/d.ts'])
  assert.deepStrictEqual(parseUriList(''), [])
})

test('resolves file URIs and absolute paths to local paths', () => {
  const isWindows = process.platform === 'win32'
  assert.deepStrictEqual(resolveUriTargets(['file:///d%3A/work/a.ts']), [
    isWindows ? 'd:/work/a.ts' : '/d:/work/a.ts',
  ])
  assert.deepStrictEqual(resolveUriTargets(['/work/a.ts']), ['/work/a.ts'])
  if (isWindows) {
    assert.deepStrictEqual(resolveUriTargets(['D:\\work\\a.ts']), [
      'D:\\work\\a.ts',
    ])
  }
  assert.deepStrictEqual(resolveUriTargets(['https://example.com/a']), [])
})

let failed = 0
async function run() {
  for (const { name, fn } of tests) {
    try {
      await fn()
      console.log(`ok - ${name}`)
    } catch (error) {
      failed++
      console.error(`not ok - ${name}`)
      console.error(error)
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} test(s) failed`)
    process.exit(1)
  }
  console.log(`\n${tests.length} tests passed`)
}
run()
