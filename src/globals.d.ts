/**
 * Build-time globals.
 *
 * The upstream build injects `MACRO` with `bun build --define`; in this
 * checkout [compat/preload.ts](../compat/preload.ts) installs the same object
 * on `globalThis` before any application code runs. TypeScript has no
 * visibility into either, so declare the shape here.
 *
 * Every member is a string — see the preload for the placeholder values.
 * Keep this list in sync with the preload when a new macro is added.
 */
declare const MACRO: {
  VERSION: string
  PACKAGE_URL: string
  NATIVE_PACKAGE_URL: string
  FEEDBACK_CHANNEL: string
  BUILD_TIME: string
  VERSION_CHANGELOG: string
  ISSUES_EXPLAINER: string
}
