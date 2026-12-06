// Entry point for the self-contained FoolCode bundle shipped inside the VSIX.
// `compat/preload.ts` must run first: it defines globalThis.MACRO and maps the
// project's FOOL_* environment variables to the CLI's upstream names.
import '../../compat/preload.ts'
import '../../src/entrypoints/cli.tsx'
