import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { truncate } from '../../utils/format.js'

export function userFacingName(): string {
  return 'Search'
}

export function getToolUseSummary(
  input: Partial<{ pattern: string; path: string }> | undefined,
): string | null {
  if (!input?.pattern) {
    return null
  }
  return truncate(input.pattern, TOOL_SUMMARY_MAX_LENGTH)
}
