import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { truncate } from '../../utils/format.js'

export function getToolUseSummary(
  input: Partial<{ query: string }> | undefined,
): string | null {
  if (!input?.query) {
    return null
  }
  return truncate(input.query, TOOL_SUMMARY_MAX_LENGTH)
}
