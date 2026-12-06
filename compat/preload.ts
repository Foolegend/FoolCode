/**
 * Preload for running the source snapshot directly with Bun.
 *
 * Defines the build-time `MACRO` object that the bundler normally injects
 * (see `bun build --define MACRO.VERSION=...` in the upstream build).
 *
 * Real values for the private feedback/changelog channels are unknown; the
 * placeholders keep paths that read them from crashing.
 */

/**
 * Project-local environment mapping.
 *
 * The CLI only understands the upstream variable names (`ANTHROPIC_*`,
 * `FOOL_CODE_*`), so a project `.env` that namespaces its keys with
 * `FOOL_` would otherwise be ignored. Translate them here, before any
 * application code runs.
 *
 * Only the `ANTHROPIC_*` family needs translating: the project `.env` uses
 * `FOOL_ANTHROPIC_*` to avoid colliding with a shell or a global Fool Code
 * install. The `FOOL_CODE_*` family is already the CLI's own vocabulary
 * (`FOOL_CODE_PROVIDER_MANAGED_BY_HOST`, `FOOL_CODE_AUTO_COMPACT_WINDOW`),
 * so Bun loads those keys straight into `process.env` and no mapping is
 * required.
 *
 * Assignment is unconditional: the project `.env` is the source of truth for
 * this checkout, so it must win over stale `ANTHROPIC_*` values inherited
 * from a parent process. Values from `~/.fool/settings.json` are filtered
 * out separately via `FOOL_CODE_PROVIDER_MANAGED_BY_HOST`.
 *
 * Shell overrides still work: Bun lets an exported `FOOL_*` variable take
 * precedence over the same key in `.env`.
 */
const PROJECT_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
] as const;

for (const key of PROJECT_ENV_KEYS) {
  const value = process.env[`FOOL_${key}`];
  if (value !== undefined) process.env[key] = value;
}

// The official `anthropic.claude-code` VS Code extension exports these when it
// launches a terminal; the snapshot reads the FOOL_CODE_* names. Bridge them
// without overriding an explicitly exported FOOL_CODE_* value.
for (const key of ['SSE_PORT', 'AUTO_CONNECT_IDE'] as const) {
  const upstream = process.env[`CLAUDE_CODE_${key}`];
  if (upstream !== undefined && process.env[`FOOL_CODE_${key}`] === undefined) {
    process.env[`FOOL_CODE_${key}`] = upstream;
  }
}

const VERSION = process.env.FOOL_CODE_VERSION ?? '1.0';

;(globalThis as any).MACRO = {
  VERSION,
  PACKAGE_URL: 'https://www.npmjs.com/package/@anthropic-ai/claude-code',
  NATIVE_PACKAGE_URL: 'https://www.npmjs.com/package/@anthropic-ai/claude-code',
  FEEDBACK_CHANNEL: 'https://github.com/anthropics/claude-code/issues',
  BUILD_TIME: new Date().toISOString(),
  VERSION_CHANGELOG: '',
  ISSUES_EXPLAINER: 'https://github.com/anthropics/claude-code/issues',
};
