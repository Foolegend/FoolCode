/**
 * PowerShell read-only command validation (src/tools/PowerShellTool/readOnlyValidation.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  isCwdChangingCmdlet,
  isSafeOutputCommand,
  resolveToCanonical,
} from 'src/tools/PowerShellTool/readOnlyValidation.js'
import { getPlatform } from 'src/utils/platform.js'

describe('resolveToCanonical', () => {
  test('lowercases the name', () => {
    expect(resolveToCanonical('Get-ChildItem')).toBe('get-childitem')
  })

  test('resolves the common aliases', () => {
    expect(resolveToCanonical('gci')).toBe('get-childitem')
    expect(resolveToCanonical('dir')).toBe('get-childitem')
    expect(resolveToCanonical('ls')).toBe('get-childitem')
    expect(resolveToCanonical('cat')).toBe('get-content')
    expect(resolveToCanonical('cd')).toBe('set-location')
    expect(resolveToCanonical('pwd')).toBe('get-location')
  })

  test('keeps an unknown name as-is', () => {
    expect(resolveToCanonical('Some-Cmdlet')).toBe('some-cmdlet')
  })

  test('does not strip the extension from a path', () => {
    expect(resolveToCanonical('C:\\Tools\\thing.exe')).toBe('c:\\tools\\thing.exe')
  })
})

describe('isCwdChangingCmdlet', () => {
  test('detects the location cmdlets and their aliases', () => {
    expect(isCwdChangingCmdlet('Set-Location')).toBe(true)
    expect(isCwdChangingCmdlet('cd')).toBe(true)
    expect(isCwdChangingCmdlet('Push-Location')).toBe(true)
    expect(isCwdChangingCmdlet('Pop-Location')).toBe(true)
  })

  test('detects the drive cmdlets', () => {
    expect(isCwdChangingCmdlet('New-PSDrive')).toBe(true)
  })

  // `ndr` is only an alias for New-PSDrive on Windows; off Windows it is an
  // ordinary command and must not change path resolution.
  test.skipIf(getPlatform() !== 'windows')('detects the ndr alias on Windows', () => {
    expect(isCwdChangingCmdlet('ndr')).toBe(true)
  })

  test.skipIf(getPlatform() === 'windows')('ignores the ndr alias off Windows', () => {
    expect(isCwdChangingCmdlet('ndr')).toBe(false)
  })

  test('does not flag read-only cmdlets', () => {
    expect(isCwdChangingCmdlet('Get-ChildItem')).toBe(false)
    expect(isCwdChangingCmdlet('Get-Location')).toBe(false)
  })
})

describe('isSafeOutputCommand', () => {
  test('allows out-null', () => {
    expect(isSafeOutputCommand('Out-Null')).toBe(true)
    expect(isSafeOutputCommand('out-null')).toBe(true)
  })

  test('does not allow the transformers that can leak arguments', () => {
    // These moved to the allowlist because they can evaluate script blocks.
    expect(isSafeOutputCommand('Select-Object')).toBe(false)
    expect(isSafeOutputCommand('Format-Table')).toBe(false)
    expect(isSafeOutputCommand('Out-String')).toBe(false)
    expect(isSafeOutputCommand('Where-Object')).toBe(false)
  })

  test('does not allow ordinary cmdlets', () => {
    expect(isSafeOutputCommand('Get-ChildItem')).toBe(false)
  })
})
