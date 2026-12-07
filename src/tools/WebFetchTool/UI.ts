import { TOOL_SUMMARY_MAX_LENGTH } from '../../constants/toolLimits.js'
import { truncate } from '../../utils/format.js'

export function getToolUseSummary(
  input: Partial<{ url: string; prompt: string }> | undefined,
): string | null {
  if (!input?.url) {
    return null
  }
  return truncate(input.url, TOOL_SUMMARY_MAX_LENGTH)
}
