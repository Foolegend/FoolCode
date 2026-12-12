/**
 * Text assets imported through Bun's loader.
 *
 * `import text from './x.md' with { type: 'text' }` yields the raw file
 * contents as a string (without the attribute Bun's default .md loader would
 * convert Markdown to HTML).
 */
declare module '*.md' {
  const text: string
  export default text
}
