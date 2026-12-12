/**
 * File edit helpers (src/tools/FileEditTool/utils.ts).
 */
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  applyEditToFile,
  areFileEditsEquivalent,
  areFileEditsInputsEquivalent,
  findActualString,
  getEditsForPatch,
  normalizeFileEditInput,
  normalizeQuotes,
  preserveQuoteStyle,
  stripTrailingWhitespace,
} from 'src/tools/FileEditTool/utils.js'

const edit = (
  oldString: string,
  newString: string,
  replaceAll = false,
): { old_string: string; new_string: string; replace_all: boolean } => ({
  old_string: oldString,
  new_string: newString,
  replace_all: replaceAll,
})

describe('normalizeQuotes', () => {
  test('turns curly quotes into straight quotes', () => {
    expect(normalizeQuotes('“a” ‘b’')).toBe('"a" \'b\'')
  })

  test('leaves straight quotes alone', () => {
    expect(normalizeQuotes('"a" \'b\'')).toBe('"a" \'b\'')
  })
})

describe('stripTrailingWhitespace', () => {
  test('strips trailing whitespace and keeps the line endings', () => {
    expect(stripTrailingWhitespace('a   \r\nb  \nc\t\r')).toBe('a\r\nb\nc\r')
  })

  test('keeps leading whitespace', () => {
    expect(stripTrailingWhitespace('  indented  ')).toBe('  indented')
  })
})

describe('findActualString', () => {
  test('returns the search string for an exact match', () => {
    expect(findActualString('abc', 'bc')).toBe('bc')
  })

  test('matches through quote normalization and returns the file text', () => {
    expect(findActualString('say “hi” now', 'say "hi" now')).toBe('say “hi” now')
  })

  test('is null when nothing matches', () => {
    expect(findActualString('abc', 'zz')).toBeNull()
  })
})

describe('preserveQuoteStyle', () => {
  test('returns the new string when no normalization happened', () => {
    expect(preserveQuoteStyle('a', 'a', 'new "x"')).toBe('new "x"')
  })

  test('applies curly double quotes', () => {
    expect(preserveQuoteStyle('say "x"', 'say “x”', 'say "y" here')).toBe(
      'say “y” here',
    )
  })

  test('applies curly single quotes and keeps contractions as apostrophes', () => {
    expect(preserveQuoteStyle("it's 'q'", "it's ‘q’", "it's 'r'")).toBe(
      "it’s ‘r’",
    )
  })
})

describe('applyEditToFile', () => {
  test('replaces the first occurrence by default', () => {
    expect(applyEditToFile('a a', 'a', 'b')).toBe('b a')
  })

  test('replaces every occurrence with replaceAll', () => {
    expect(applyEditToFile('a a', 'a', 'b', true)).toBe('b b')
  })

  test('an empty replacement also removes the trailing newline', () => {
    expect(applyEditToFile('line\nnext', 'line', '')).toBe('next')
  })
})

describe('getEditsForPatch', () => {
  test('converts a hunk into old/new strings including context lines', () => {
    const hunks = [
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: [' ctx', '-old', '+new'],
      },
    ]
    expect(getEditsForPatch(hunks as never)).toEqual([edit('ctx\nold', 'ctx\nnew')])
  })
})

describe('areFileEditsEquivalent', () => {
  test('identical edits are equivalent', () => {
    expect(areFileEditsEquivalent([edit('a', 'b')], [edit('a', 'b')], 'a')).toBe(
      true,
    )
  })

  test('different edits producing the same file are equivalent', () => {
    expect(
      areFileEditsEquivalent([edit('a', 'b')], [edit('a', 'b', true)], 'a'),
    ).toBe(true)
  })

  test('different results are not equivalent', () => {
    expect(areFileEditsEquivalent([edit('a', 'b')], [edit('a', 'c')], 'a')).toBe(
      false,
    )
  })
})

describe('areFileEditsInputsEquivalent', () => {
  test('different files are never equivalent', () => {
    expect(
      areFileEditsInputsEquivalent(
        { file_path: 'a.ts', edits: [edit('a', 'b')] },
        { file_path: 'b.ts', edits: [edit('a', 'b')] },
      ),
    ).toBe(false)
  })

  test('identical edit lists are equivalent without touching the disk', () => {
    expect(
      areFileEditsInputsEquivalent(
        { file_path: 'missing.ts', edits: [edit('a', 'b')] },
        { file_path: 'missing.ts', edits: [edit('a', 'b')] },
      ),
    ).toBe(true)
  })
})

describe('normalizeFileEditInput', () => {
  test('strips trailing whitespace from the new string', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fool-edit-'))
    const path = join(dir, 'a.ts')
    writeFileSync(path, 'const x = 1   \nconst y = 2\n')

    const result = normalizeFileEditInput({
      file_path: path,
      edits: [edit('const y', 'const z   ')],
    })
    expect(result.edits[0]?.new_string).toBe('const z')
  })

  test('keeps trailing whitespace for markdown hard breaks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fool-edit-'))
    const path = join(dir, 'a.md')
    writeFileSync(path, 'x  \n')

    const result = normalizeFileEditInput({
      file_path: path,
      edits: [edit('x', 'y  ')],
    })
    expect(result.edits[0]?.new_string).toBe('y  ')
  })

  test('returns the input unchanged when there are no edits', () => {
    const input = { file_path: 'a.ts', edits: [] as ReturnType<typeof edit>[] }
    expect(normalizeFileEditInput(input)).toEqual(input)
  })
})
