/**
 * Large tool results don't go into the prompt whole: the model gets the first page
 * and reads the rest on demand with read_tool_result.
 */
import { z } from 'zod'
import { defineTool } from './tools'

export const READ_TOOL_RESULT = 'read_tool_result'

/** Returns a stub for the model, or null when the result is small enough to send as-is. */
export function pageResult(key: string, json: string, pageChars: number): Record<string, unknown> | null {
  if (json.length <= pageChars) return null
  return {
    paged: {
      key,
      pages: Math.ceil(json.length / pageChars),
      page1: json.slice(0, pageChars),
      note: `Result is too long to show at once. Call ${READ_TOOL_RESULT} with this key and a page number to read more, only if you need it.`
    }
  }
}

export function readToolResultTool(pageChars: number, find: (key: string) => Promise<string | null>) {
  return defineTool({
    name: READ_TOOL_RESULT,
    description: 'Read a page of an earlier tool result that was shortened or removed from the conversation.',
    schema: z.object({ key: z.string(), page: z.number().int().min(1).default(1) }),
    run: async ({ key, page }) => {
      const json = await find(key)
      if (json === null) return { error: `No stored result with key "${key}"` }
      const pages = Math.max(1, Math.ceil(json.length / pageChars))
      if (page > pages) return { error: `That result has ${pages} page(s)` }
      return { page, pages, content: json.slice((page - 1) * pageChars, page * pageChars) }
    }
  })
}
