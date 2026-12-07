import type { z } from 'zod/v4'
import { getDisplayPath } from '../../utils/file.js'
import type { inputSchema } from './NotebookEditTool.js'

export function getToolUseSummary(
  input: Partial<z.infer<ReturnType<typeof inputSchema>>> | undefined,
): string | null {
  if (!input?.notebook_path) {
    return null
  }
  return getDisplayPath(input.notebook_path)
}
