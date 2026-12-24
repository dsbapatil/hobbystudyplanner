/**
 * Large tool results don't go into the prompt whole: the model gets the first page
 * and reads the rest on demand with read_tool_result. Compression and the window guard use the same keys:
 *   t3.r1     first tool result of turn 3      t3.user / t3.reply     a long message of turn 3
 */
import type { Part } from '@google/genai'
import { z } from 'zod'
import { defineTool } from './tools.ts'

export const READ_TOOL_RESULT = 'read_tool_result'

export const resultKey = (turn: number, n: number) => `t${turn}.r${n}`
export const messageKey = (turn: number, who: 'user' | 'reply') => `t${turn}.${who}`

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

/** The key inside a stub made by pageResult. */
export function pagedKey(response: unknown): string | undefined {
  const key = (response as { paged?: { key?: unknown } } | undefined)?.paged?.key
  return typeof key === 'string' ? key : undefined
}

const HEAD_CHARS = 500

/** A long text, cut to its beginning plus the key that shows the rest. */
export const shortText = (text: string, key: string, chars = HEAD_CHARS) =>
  text.length <= chars ? text : `${text.slice(0, chars)}\n[shortened, ${text.length} characters in total: ${READ_TOOL_RESULT}(key: "${key}") shows it]`

/** The same part with its content replaced by a pointer. Ids and signatures stay, so the turn remains valid. */
export function pointerPart(part: Part, key: string): Part {
  if (part.functionResponse) {
    return { ...part, functionResponse: { ...part.functionResponse, response: { removed: `Older result removed to save space. ${READ_TOOL_RESULT}(key: "${key}") shows it.` } } }
  }
  return { ...part, text: shortText(part.text ?? '', key) }
}

export function readToolResultTool(pageChars: number, find: (key: string) => Promise<string | null>) {
  return defineTool({
    name: READ_TOOL_RESULT,
    description: 'Read a page of an earlier tool result or message that was shortened or removed from the conversation.',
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
