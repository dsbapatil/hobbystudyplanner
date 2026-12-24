/** Skills are playbooks the model loads when a request calls for them. Loaded skills stay active in the session. */
import { z } from 'zod'
import type { SessionState } from './memory.ts'
import { defineTool, type AnyTool } from './tools.ts'

export interface Skill {
  id: string
  /** One line: what it is for. Always visible to the model. */
  summary: string
  /** The instructions. Only visible while the skill is active. */
  guidance: readonly string[]
  /** Longer reference texts by file name. The model sees the names and reads one with read_skill_file when it needs it. */
  files?: Record<string, string | (() => string | Promise<string>)>
  /** Tools that are only offered while the skill is active. They change the prompt prefix, so loading the skill costs one cache miss. */
  tools?: AnyTool[]
}

export const LOAD_SKILL = 'load_skill'
export const READ_SKILL_FILE = 'read_skill_file'

/** Newest last. When there are too many, the oldest one makes room. */
export function activateSkill(state: SessionState, id: string, maxActive: number) {
  state.activeSkills = [...state.activeSkills.filter((s) => s !== id), id].slice(-maxActive)
}

export const activeSkills = (skills: readonly Skill[], state: SessionState) => skills.filter((s) => state.activeSkills.includes(s.id))

export function skillTools(skills: readonly Skill[], state: SessionState, maxActive: number): AnyTool[] {
  if (!skills.length) return []
  const ids = z.enum(skills.map((s) => s.id) as [string, ...string[]])
  const load = defineTool({
    name: LOAD_SKILL,
    description: `Load a skill (a playbook) by id. Its instructions stay with you for the rest of the chat; at most ${maxActive} are active, the oldest makes room.`,
    schema: z.object({ id: ids }),
    run: ({ id }) => {
      activateSkill(state, id, maxActive)
      // The guidance itself goes into the system instruction from the next call on (see renderSkills).
      return { loaded: id, note: 'Its instructions are now part of your system instructions. Continue with the request.' }
    }
  })
  if (!skills.some((s) => s.files && Object.keys(s.files).length)) return [load]
  const readFile = defineTool({
    name: READ_SKILL_FILE,
    description: 'Read a reference file of an active skill.',
    schema: z.object({ skill: ids, file: z.string().min(1) }),
    run: async ({ skill, file }) => {
      const found = activeSkills(skills, state).find((s) => s.id === skill)
      if (!found) throw new Error(`Load the skill "${skill}" first.`)
      const files = found.files ?? {}
      if (!Object.hasOwn(files, file)) throw new Error(`No file "${file}". Available: ${Object.keys(files).join(', ') || '(none)'}`)
      const content = files[file]!
      return { file, content: typeof content === 'string' ? content : await content() }
    }
  })
  return [load, readFile]
}

/** Skill sections of the system instruction: the catalog (fixed) first, then the active skills' guidance. */
export function renderSkills(skills: readonly Skill[], state: SessionState, showCatalog: boolean): string[] {
  const sections: string[] = []
  if (showCatalog && skills.length) sections.push(`[SKILLS]\n${skills.map((s) => `- ${s.id}: ${s.summary}`).join('\n')}`)
  const active = activeSkills(skills, state)
  if (active.length) {
    sections.push(`[ACTIVE SKILLS]\n${active.map((s) => {
      const files = Object.keys(s.files ?? {})
      return `## ${s.id}\n${s.guidance.map((g) => `- ${g}`).join('\n')}${files.length ? `\nReference files, part of this skill (${READ_SKILL_FILE}): ${files.join(', ')}` : ''}`
    }).join('\n\n')}`)
  }
  return sections
}
