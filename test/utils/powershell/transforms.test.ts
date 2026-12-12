/**
 * PowerShell raw-AST transforms (src/utils/powershell/parser.ts).
 *
 * The PowerShell subprocess produces a raw JSON AST; these transforms shape
 * it for the permission layer, so their security-relevant behaviors (name
 * type from the raw name, quote stripping, redirection hoisting) are pinned
 * here.
 */
import { describe, expect, test } from 'bun:test'

import {
  transformCommandAst,
  transformExpressionElement,
  transformStatement,
} from 'src/utils/powershell/parser.js'

const BS = String.fromCharCode(92)

const stringElement = (text: string, value?: string) => ({
  type: 'StringConstantExpressionAst',
  text,
  ...(value !== undefined && { value }),
})

const command = (elements: any[], extra: Record<string, unknown> = {}) =>
  transformCommandAst({
    type: 'CommandAst',
    text: 'raw',
    commandElements: elements,
    ...extra,
  } as never)

describe('transformCommandAst', () => {
  test('uses the resolved value for the command name and args', () => {
    const result = command([
      stringElement('"Get-ChildItem"', 'Get-ChildItem'),
      stringElement('"src"', 'src'),
    ])
    expect(result.name).toBe('Get-ChildItem')
    expect(result.nameType).toBe('cmdlet')
    expect(result.args).toEqual(['src'])
    expect(result.elementType).toBe('CommandAst')
    expect(result.elementTypes).toEqual(['StringConstant', 'StringConstant'])
  })

  test('strips surrounding quotes when only the raw text is available', () => {
    const result = command([stringElement("'Invoke-Expression'")])
    expect(result.name).toBe('Invoke-Expression')
  })

  test('strips a module prefix but keeps nameType from the raw name', () => {
    // SECURITY: a module-qualified name still resolves to the module's code,
    // so it must not be treated as a plain cmdlet for auto-allow.
    const result = command([
      stringElement(
        'x',
        'Microsoft.PowerShell.Utility' + BS + 'Invoke-Expression',
      ),
    ])
    expect(result.name).toBe('Invoke-Expression')
    expect(result.nameType).toBe('application')
  })

  test('a path-shaped command is an application', () => {
    const result = command([
      stringElement('x', 'scripts' + BS + 'Get-Process'),
    ])
    expect(result.name).toBe('Get-Process')
    expect(result.nameType).toBe('application')
  })

  test('non-ASCII command names are treated as applications', () => {
    // SECURITY: .NET folds some Unicode look-alikes onto ASCII cmdlet names;
    // JS comparisons do not, so these are never auto-allowed.
    const result = command([stringElement('x', '\u017Ftart-proce\u017F\u017F')])
    expect(result.nameType).toBe('application')
  })

  test('keeps parameter tokens verbatim and resolves string arguments', () => {
    const result = command([
      stringElement('Copy-Item', 'Copy-Item'),
      { type: 'CommandParameterAst', text: '-Path' },
      stringElement('"a"', 'a'),
    ])
    expect(result.args).toEqual(['-Path', 'a'])
    expect(result.elementTypes).toEqual([
      'StringConstant',
      'Parameter',
      'StringConstant',
    ])
  })

  test('maps nested children through the element mapper', () => {
    const result = command([
      stringElement('Get-X', 'Get-X'),
      {
        type: 'CommandParameterAst',
        text: '-Name:x',
        children: [{ type: 'VariableExpressionAst', text: '$x' }],
      },
    ])
    expect(result.children).toEqual([[{ type: 'Variable', text: '$x' }]])
  })

  test('attaches redirections', () => {
    const result = command([stringElement('ls', 'ls')], {
      redirections: [{ type: 'FileRedirectionAst', locationText: 'out.txt' }],
    })
    expect(result.redirections).toEqual([
      { operator: '>', target: 'out.txt', isMerging: false },
    ])
  })
})

describe('transformExpressionElement', () => {
  test('a parenthesized expression keeps its element type', () => {
    const result = transformExpressionElement({
      type: 'ParenExpressionAst',
      text: '($x)',
    } as never)
    expect(result.elementType).toBe('ParenExpressionAst')
    expect(result.name).toBe('($x)')
    expect(result.nameType).toBe('unknown')
  })

  test('a plain expression is a CommandExpressionAst', () => {
    const result = transformExpressionElement({
      type: 'CommandExpressionAst',
      text: '1',
      expressionType: 'ConstantExpressionAst',
    } as never)
    expect(result.elementType).toBe('CommandExpressionAst')
    expect(result.elementTypes).toEqual(['StringConstant'])
  })
})

describe('transformStatement', () => {
  test('a pipeline becomes one command per element', () => {
    const result = transformStatement({
      type: 'PipelineAst',
      text: 'Get-ChildItem | Select-Object',
      elements: [
        {
          type: 'CommandAst',
          text: 'Get-ChildItem',
          commandElements: [stringElement('Get-ChildItem', 'Get-ChildItem')],
        },
        {
          type: 'CommandAst',
          text: 'Select-Object',
          commandElements: [stringElement('Select-Object', 'Select-Object')],
        },
      ],
    } as never)
    expect(result.statementType).toBe('PipelineAst')
    expect(result.commands.map(c => c.name)).toEqual([
      'Get-ChildItem',
      'Select-Object',
    ])
  })

  test('hoists redirections attached to expression elements', () => {
    // `1 > out.txt` is a CommandExpressionAst with the redirect on the element.
    const result = transformStatement({
      type: 'PipelineAst',
      text: '1 > out.txt',
      elements: [
        {
          type: 'CommandExpressionAst',
          text: '1',
          expressionType: 'ConstantExpressionAst',
          redirections: [
            { type: 'FileRedirectionAst', locationText: 'out.txt' },
          ],
        },
      ],
    } as never)
    expect(result.redirections).toEqual([
      { operator: '>', target: 'out.txt', isMerging: false },
    ])
  })

  test('a non-pipeline statement keeps its full text and redirections', () => {
    // SECURITY: redirects inside control flow must still be visible.
    const result = transformStatement({
      type: 'IfStatementAst',
      text: 'if ($x) { 1 > evil }',
      redirections: [{ type: 'FileRedirectionAst', locationText: 'evil' }],
    } as never)
    expect(result.statementType).toBe('IfStatementAst')
    expect(result.commands).toHaveLength(1)
    expect(result.commands[0]?.text).toBe('if ($x) { 1 > evil }')
    expect(result.redirections).toEqual([
      { operator: '>', target: 'evil', isMerging: false },
    ])
  })

  test('deduplicates redirections found twice', () => {
    const redirect = { type: 'FileRedirectionAst', locationText: 'out.txt' }
    const result = transformStatement({
      type: 'PipelineAst',
      text: 'ls > out.txt',
      elements: [
        {
          type: 'CommandAst',
          text: 'ls',
          commandElements: [stringElement('ls', 'ls')],
          redirections: [redirect],
        },
      ],
      redirections: [redirect],
    } as never)
    expect(result.redirections).toHaveLength(1)
  })
})
