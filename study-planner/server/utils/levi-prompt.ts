import { z } from 'zod'
import { PROMPT_BLOCKS, PROMPT_VERSION } from '../agent/prompts/system'
import { errorText, logError } from './error-log'

// The admin's version of Levi's system prompt, in app_config. No row = the default from code.

const KEY = 'levi_system_prompt'

export interface CustomPrompt {
  text: string
  /** PROMPT_VERSION of the default when this was saved. */
  basedOn: string
  updatedAt: string
}

export const promptTextSchema = z
  .string()
  .trim()
  .min(200)
  .max(60_000)
  .refine((text) => Object.keys(PROMPT_BLOCKS).every((name) => text.split(name).length === 2), { message: 'prompt_blocks' })

export async function loadCustomPrompt(): Promise<CustomPrompt | null> {
  const rows = await useDb()`SELECT value FROM app_config WHERE key = ${KEY}`
  return (rows[0]?.value as CustomPrompt | undefined) ?? null
}

/** For the chat: if the setting can't be read, Levi uses the default prompt. */
export async function customPromptText(): Promise<string | undefined> {
  try {
    return (await loadCustomPrompt())?.text || undefined
  } catch (err) {
    await logError({ source: 'levi_prompt', code: 'prompt_not_loaded', message: errorText(err) })
    return undefined
  }
}

export async function saveCustomPrompt(text: string): Promise<CustomPrompt> {
  const value: CustomPrompt = { text, basedOn: PROMPT_VERSION, updatedAt: new Date().toISOString() }
  await useDb()`INSERT INTO app_config (key, value) VALUES (${KEY}, ${JSON.stringify(value)}::jsonb)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  return value
}

export async function removeCustomPrompt(): Promise<void> {
  await useDb()`DELETE FROM app_config WHERE key = ${KEY}`
}
