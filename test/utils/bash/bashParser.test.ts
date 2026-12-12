/**
 * Pure-TypeScript bash parser (src/utils/bash/bashParser.ts).
 *
 * The parser emits tree-sitter-bash compatible nodes, so downstream walkers
 * can rely on the node types and the byte offsets.
 */
import { describe, expect, test } from 'bun:test'

import { getParserModule, SHELL_KEYWORDS } from 'src/utils/bash/bashParser.js'

const parse = (source: string) => {
  const ast = getParserModule()!.parse(source)
  expect(ast).not.toBeNull()
  return ast!
}

describe('bashParser', () => {
  test('parses a program with one command', () => {
    const ast = parse('echo hi')
    expect(ast.type).toBe('program')
    expect(ast.text).toBe('echo hi')
    expect(ast.children).toHaveLength(1)

    const command = ast.children[0]!
    expect(command.type).toBe('command')
    expect(command.children[0]?.type).toBe('command_name')
    expect(command.children[0]?.text).toBe('echo')
  })

  test('reports byte offsets, not string indices', () => {
    const ast = parse('echo ü')
    const command = ast.children[0]!
    // "echo " is 5 bytes, "ü" is 2 bytes in UTF-8
    expect(command.endIndex).toBe(7)
  })

  test('parses a quoted argument into a string node', () => {
    const ast = parse('echo "hello world"')
    const command = ast.children[0]!
    const string = command.children[1]
    expect(string?.type).toBe('string')
    expect(string?.children.some(c => c.type === 'string_content')).toBe(true)
  })

  test('parses a redirect into a redirected_statement', () => {
    const ast = parse('cat a.txt > out.txt')
    const statement = ast.children[0]!
    expect(statement.type).toBe('redirected_statement')
    expect(statement.children.some(c => c.type === 'file_redirect')).toBe(true)
  })

  test('parses a variable assignment', () => {
    const ast = parse('FOO=1 echo hi')
    const command = ast.children[0]!
    expect(command.children[0]?.type).toBe('variable_assignment')
  })

  test('parses a list of commands', () => {
    const ast = parse('a && b')
    expect(ast.children.length).toBeGreaterThanOrEqual(1)
    expect(ast.children.filter(c => c.type === 'list').length).toBeGreaterThan(0)
  })

  test('exposes the shell keywords', () => {
    expect(SHELL_KEYWORDS.has('for')).toBe(true)
    expect(SHELL_KEYWORDS.has('echo')).toBe(false)
  })
})
