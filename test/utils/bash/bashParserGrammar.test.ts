/**
 * Bash parser grammar coverage (src/utils/bash/bashParser.ts).
 *
 * The parser is a pure-TypeScript port of tree-sitter-bash. These tests pin
 * the node types it emits for the common shell constructs, plus the AST
 * invariants the downstream walkers rely on.
 */
import { describe, expect, test } from 'bun:test'

import { getParserModule, type TsNode } from 'src/utils/bash/bashParser.js'

const parse = (source: string): TsNode | null =>
  getParserModule()!.parse(source, Infinity)

const topTypes = (source: string): string[] =>
  parse(source)?.children.map(child => child.type) ?? []

/** A corpus that must always parse and satisfy the AST invariants. */
const CORPUS = [
  'echo hi',
  'a && b || c',
  'a | b | c',
  'for i in 1 2 3; do echo $i; done',
  'if true; then echo y; else echo n; fi',
  'while true; do break; done',
  'case "$x" in a) echo a;; esac',
  'f() { echo hi; }',
  '(cd /tmp && ls)',
  '{ echo a; echo b; }',
  'cat <<EOF\nhello\nEOF\n',
  'echo $((1 + 2))',
  'echo ${VAR:-default}',
  'echo "a $(b) c"',
  "echo 'raw $x'",
  'cmd > out 2>&1',
  'echo a; echo b',
  '[[ -f x ]]',
  'x=1 y=2 cmd',
  'echo `date`',
  'find . -name "*.ts" -print',
  'npm run build -- --watch',
  'git commit -m "fix: typo"',
]

describe('top-level node types', () => {
  test('simple command', () => {
    expect(topTypes('echo hi')).toEqual(['command'])
  })

  test('list', () => {
    expect(topTypes('a && b || c')).toEqual(['list'])
  })

  test('pipeline', () => {
    expect(topTypes('a | b | c')).toEqual(['pipeline'])
  })

  test('loops and conditionals', () => {
    expect(topTypes('for i in 1 2 3; do echo $i; done')).toEqual([
      'for_statement',
    ])
    expect(topTypes('if true; then echo y; else echo n; fi')).toEqual([
      'if_statement',
    ])
    expect(topTypes('while true; do break; done')).toEqual(['while_statement'])
  })

  test('case, function and grouping', () => {
    expect(topTypes('case "$x" in a) echo a;; esac')).toEqual([
      'case_statement',
    ])
    expect(topTypes('f() { echo hi; }')).toEqual(['function_definition'])
    expect(topTypes('(cd /tmp && ls)')).toEqual(['subshell'])
    expect(topTypes('{ echo a; echo b; }')).toEqual(['compound_statement'])
  })

  test('redirection and heredoc', () => {
    expect(topTypes('cmd > out 2>&1')).toEqual(['redirected_statement'])
    expect(topTypes('cat <<EOF\nhello\nEOF\n')).toEqual([
      'redirected_statement',
    ])
  })

  test('semicolon-separated commands stay siblings', () => {
    expect(topTypes('echo a; echo b')).toEqual(['command', ';', 'command'])
  })

  test('test command', () => {
    expect(topTypes('[[ -f x ]]')).toEqual(['test_command'])
  })
})

describe('AST invariants', () => {
  const walk = (node: TsNode, visit: (node: TsNode) => void): void => {
    visit(node)
    for (const child of node.children) walk(child, visit)
  }

  for (const source of CORPUS) {
    test(`invariants hold for ${JSON.stringify(source.slice(0, 32))}`, () => {
      const ast = parse(source)
      expect(ast).not.toBeNull()
      expect(ast!.type).toBe('program')
      expect(ast!.text).toBe(source)

      walk(ast!, node => {
        // Node ranges are ordered and inside the source.
        expect(node.startIndex).toBeLessThanOrEqual(node.endIndex)
        expect(node.startIndex).toBeGreaterThanOrEqual(0)
        expect(node.endIndex).toBeLessThanOrEqual(source.length)
        // The node text is exactly the source span (ASCII corpus).
        expect(node.text).toBe(source.slice(node.startIndex, node.endIndex))
        // Children never escape their parent.
        for (const child of node.children) {
          expect(child.startIndex).toBeGreaterThanOrEqual(node.startIndex)
          expect(child.endIndex).toBeLessThanOrEqual(node.endIndex)
        }
      })
    })
  }
})

describe('byte offsets', () => {
  test('are UTF-8 byte offsets, not UTF-16 indices', () => {
    // "echo " is 5 bytes, each CJK char is 3 bytes.
    const ast = parse('echo 日本')!
    const argument = ast.children[0]!.children[1]!
    expect(argument.text).toBe('日本')
    expect(argument.startIndex).toBe(5)
    expect(argument.endIndex).toBe(11)
  })
})

describe('quoting', () => {
  test('double quotes are a string node', () => {
    const ast = parse('echo "a b"')!
    const argument = ast.children[0]!.children[1]!
    expect(argument.type).toBe('string')
    expect(argument.children.some(c => c.type === 'string_content')).toBe(true)
  })

  test('single quotes are a raw_string node', () => {
    const ast = parse("echo 'a b'")!
    expect(ast.children[0]!.children[1]!.type).toBe('raw_string')
  })
})

describe('nesting and assignments', () => {
  test('a pipeline inside a subshell', () => {
    const ast = parse('(a | b)')!
    const subshell = ast.children[0]!
    expect(subshell.type).toBe('subshell')
    expect(subshell.children.map(c => c.type)).toEqual(['(', 'pipeline', ')'])
  })

  test('leading variable assignments', () => {
    const ast = parse('x=1 y=2 cmd arg')!
    const command = ast.children[0]!
    expect(command.children.map(c => c.type)).toEqual([
      'variable_assignment',
      'variable_assignment',
      'command_name',
      'word',
    ])
  })

  test('empty input is an empty program', () => {
    expect(parse('')?.children).toEqual([])
    expect(parse('   ')?.children).toEqual([])
  })
})
