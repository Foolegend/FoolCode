/**
 * PowerShell AST transforms (src/utils/powershell/parser.ts).
 *
 * The parser shells out to PowerShell for the AST; these tests cover the
 * pure mapping functions that turn the raw .NET AST names into the shapes
 * the permission layer consumes.
 */
import { describe, expect, test } from 'bun:test'

import {
  classifyCommandName,
  getAllCommandNames,
  mapElementType,
  mapStatementType,
  stripModulePrefix,
  transformRedirection,
} from 'src/utils/powershell/parser.js'

describe('mapStatementType', () => {
  test('maps the known statement types', () => {
    const cases: Array<[string, string]> = [
      ['PipelineAst', 'PipelineAst'],
      ['PipelineChainAst', 'PipelineChainAst'],
      ['AssignmentStatementAst', 'AssignmentStatementAst'],
      ['IfStatementAst', 'IfStatementAst'],
      ['ForStatementAst', 'ForStatementAst'],
      ['ForEachStatementAst', 'ForEachStatementAst'],
      ['WhileStatementAst', 'WhileStatementAst'],
      ['DoWhileStatementAst', 'DoWhileStatementAst'],
      ['DoUntilStatementAst', 'DoUntilStatementAst'],
      ['SwitchStatementAst', 'SwitchStatementAst'],
      ['TryStatementAst', 'TryStatementAst'],
      ['TrapStatementAst', 'TrapStatementAst'],
      ['FunctionDefinitionAst', 'FunctionDefinitionAst'],
      ['DataStatementAst', 'DataStatementAst'],
    ]
    for (const [raw, mapped] of cases) {
      expect(mapStatementType(raw) as string).toBe(mapped)
    }
  })

  test('falls back to UnknownStatementAst', () => {
    expect(mapStatementType('WhateverAst')).toBe('UnknownStatementAst')
  })
})

describe('mapElementType', () => {
  test('maps the element kinds', () => {
    expect(mapElementType('ScriptBlockExpressionAst')).toBe('ScriptBlock')
    expect(mapElementType('SubExpressionAst')).toBe('SubExpression')
    expect(mapElementType('ExpandableStringExpressionAst')).toBe('ExpandableString')
    expect(mapElementType('MemberExpressionAst')).toBe('MemberInvocation')
    expect(mapElementType('VariableExpressionAst')).toBe('Variable')
    expect(mapElementType('CommandParameterAst')).toBe('Parameter')
  })

  test('array expressions are treated as subexpressions', () => {
    // @() evaluates arbitrary pipelines, just like $().
    expect(mapElementType('ArrayExpressionAst')).toBe('SubExpression')
    expect(mapElementType('ParenExpressionAst')).toBe('SubExpression')
  })

  test('numeric literals are treated like string constants', () => {
    expect(mapElementType('ConstantExpressionAst')).toBe('StringConstant')
    expect(mapElementType('StringConstantExpressionAst')).toBe('StringConstant')
  })

  test('a CommandExpressionAst delegates to the wrapped expression', () => {
    expect(mapElementType('CommandExpressionAst', 'VariableExpressionAst')).toBe(
      'Variable',
    )
    expect(mapElementType('CommandExpressionAst', 'ScriptBlockExpressionAst')).toBe(
      'ScriptBlock',
    )
  })

  test('unknown types map to Other', () => {
    expect(mapElementType('SomethingElseAst')).toBe('Other')
    expect(mapElementType('CommandExpressionAst')).toBe('Other')
  })
})

describe('classifyCommandName', () => {
  test('cmdlets have a Verb-Noun shape', () => {
    expect(classifyCommandName('Get-ChildItem')).toBe('cmdlet')
    expect(classifyCommandName('Invoke-Expression')).toBe('cmdlet')
  })

  test('names with a path separator are applications', () => {
    expect(classifyCommandName('.\\script.ps1')).toBe('application')
    expect(classifyCommandName('C:\\tools\\x.exe')).toBe('application')
    expect(classifyCommandName('dir/tool')).toBe('application')
  })

  test('everything else is unknown', () => {
    expect(classifyCommandName('foo')).toBe('unknown')
    expect(classifyCommandName('notacmdlet')).toBe('unknown')
  })
})

describe('stripModulePrefix', () => {
  test('strips a module prefix', () => {
    expect(
      stripModulePrefix('Microsoft.PowerShell.Utility\\Invoke-Expression'),
    ).toBe('Invoke-Expression')
  })

  test('keeps file paths intact', () => {
    expect(stripModulePrefix('C:\\tools\\x.exe')).toBe('C:\\tools\\x.exe')
    expect(stripModulePrefix('\\\\server\\share\\x.exe')).toBe(
      '\\\\server\\share\\x.exe',
    )
    expect(stripModulePrefix('.\\script.ps1')).toBe('.\\script.ps1')
    expect(stripModulePrefix('..\\script.ps1')).toBe('..\\script.ps1')
  })

  test('leaves a bare name alone', () => {
    expect(stripModulePrefix('Get-ChildItem')).toBe('Get-ChildItem')
  })
})

describe('transformRedirection', () => {
  test('a merging redirection becomes 2>&1', () => {
    expect(transformRedirection({ type: 'MergingRedirectionAst' } as never)).toEqual({
      operator: '2>&1',
      target: '',
      isMerging: true,
    })
  })

  test('maps the stream and append flags', () => {
    expect(
      transformRedirection({
        type: 'FileRedirectionAst',
        locationText: 'out.txt',
      } as never),
    ).toEqual({ operator: '>', target: 'out.txt', isMerging: false })

    expect(
      transformRedirection({
        type: 'FileRedirectionAst',
        locationText: 'out.txt',
        append: true,
      } as never),
    ).toEqual({ operator: '>>', target: 'out.txt', isMerging: false })

    expect(
      transformRedirection({
        type: 'FileRedirectionAst',
        fromStream: 'Error',
        locationText: 'err.txt',
      } as never),
    ).toEqual({ operator: '2>', target: 'err.txt', isMerging: false })

    expect(
      transformRedirection({
        type: 'FileRedirectionAst',
        fromStream: 'All',
        append: true,
        locationText: 'all.txt',
      } as never),
    ).toEqual({ operator: '*>>', target: 'all.txt', isMerging: false })
  })
})

describe('getAllCommandNames', () => {
  test('collects the names from statements and nested commands, lowercased', () => {
    const parsed = {
      statements: [
        {
          commands: [{ name: 'Get-ChildItem' }, { name: 'Select-Object' }],
          nestedCommands: [{ name: 'Remove-Item' }],
        },
        { commands: [{ name: 'Write-Output' }] },
      ],
    }
    expect(getAllCommandNames(parsed as never)).toEqual([
      'get-childitem',
      'select-object',
      'remove-item',
      'write-output',
    ])
  })

  test('is empty without statements', () => {
    expect(getAllCommandNames({ statements: [] } as never)).toEqual([])
  })
})
