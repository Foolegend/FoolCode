/**
 * Sed command validation (src/tools/BashTool/sedValidation.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  extractSedExpressions,
  hasFileArgs,
  isLinePrintingCommand,
  isPrintCommand,
  sedCommandIsAllowedByAllowlist,
} from 'src/tools/BashTool/sedValidation.js'

describe('isPrintCommand', () => {
  test('accepts the print forms', () => {
    expect(isPrintCommand('p')).toBe(true)
    expect(isPrintCommand('1p')).toBe(true)
    expect(isPrintCommand('1,5p')).toBe(true)
    expect(isPrintCommand('10,200p')).toBe(true)
  })

  test('rejects everything else', () => {
    expect(isPrintCommand('')).toBe(false)
    expect(isPrintCommand('1d')).toBe(false)
    expect(isPrintCommand('w')).toBe(false)
    expect(isPrintCommand('W file')).toBe(false)
    expect(isPrintCommand('e')).toBe(false)
    expect(isPrintCommand('1p 2p')).toBe(false)
  })
})

describe('extractSedExpressions', () => {
  test('extracts the expression', () => {
    expect(extractSedExpressions('sed -n "1,5p" file.txt')).toEqual(['1,5p'])
    expect(extractSedExpressions('sed -i "s/a/b/" file.txt')).toEqual(['s/a/b/'])
  })

  test('is empty for a non-sed command', () => {
    expect(extractSedExpressions('echo hi')).toEqual([])
  })
})

describe('hasFileArgs', () => {
  test('detects a file argument', () => {
    expect(hasFileArgs('sed -n "1p" file.txt')).toBe(true)
  })

  test('is false without a file argument', () => {
    expect(hasFileArgs('sed -n "1p"')).toBe(false)
    expect(hasFileArgs('echo hi')).toBe(false)
  })
})

describe('isLinePrintingCommand', () => {
  test('accepts sed -n with a print expression', () => {
    const command = 'sed -n "1,5p" file.txt'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      true,
    )
  })

  test('accepts semicolon-separated print commands', () => {
    const command = 'sed -n "1p;2p"'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      true,
    )
  })

  test('accepts the extended-regexp flags', () => {
    const command = 'sed -nE "1,5p" f.txt'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      true,
    )
  })

  test('rejects a non-print expression', () => {
    const command = 'sed -n "1d" file.txt'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      false,
    )
  })

  test('requires the -n flag', () => {
    const command = 'sed "1,5p" file.txt'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      false,
    )
  })

  test('rejects an unknown flag', () => {
    const command = 'sed -n -i "1,5p" file.txt'
    expect(isLinePrintingCommand(command, extractSedExpressions(command))).toBe(
      false,
    )
  })
})

describe('sedCommandIsAllowedByAllowlist', () => {
  test('allows a read-only print command', () => {
    expect(sedCommandIsAllowedByAllowlist('sed -n "1,5p" file.txt')).toBe(true)
  })

  test('rejects an in-place edit by default', () => {
    expect(sedCommandIsAllowedByAllowlist('sed -i "s/a/b/" file.txt')).toBe(false)
  })

  test('allows an in-place edit when file writes are permitted', () => {
    expect(
      sedCommandIsAllowedByAllowlist('sed -i "s/a/b/" file.txt', {
        allowFileWrites: true,
      }),
    ).toBe(true)
  })

  test('rejects a delete command', () => {
    expect(sedCommandIsAllowedByAllowlist('sed "5d" f.txt')).toBe(false)
  })

  test('rejects a non-sed command', () => {
    expect(sedCommandIsAllowedByAllowlist('echo hi')).toBe(false)
  })
})
