/** Skills are playbooks the model loads when a request calls for them. Loaded skills stay active in the session. */
import { z } from 'zod'
import type { SessionState } from './memory'
import { defineTool } from './tools'

export interface Skill {
  id: string
  /** One line: what it is for. Always visible to the model. */
  summary: string
  /** The instructions. Only visible while the skill is active. */
  guidance: string[]
}

export const LOAD_SKILL = 'load_skill'

export function activateSkill(state: SessionState, id: string, maxActive: number) {
  state.activeSkills = [...state.activeSkills.filter((s) => s !== id), id].slice(-maxActive)
}

export function loadSkillTool(skills: Skill[], state: SessionState, maxActive: number) {
  return defineTool({
    name: LOAD_SKILL,
    description: `Load a skill (a playbook) by id. Its instructions stay with you for the rest of the chat; at most ${maxActive} are active, the oldest makes room.`,
    schema: z.object({ id: z.enum(skills.map((s) => s.id) as [string, ...string[]]) }),
    run: ({ id }) => {
      activateSkill(state, id, maxActive)
      return { loaded: id, guidance: skills.find((s) => s.id === id)!.guidance }
    }
  })
}

export function renderSkills(skills: readonly Skill[], state: SessionState, showCatalog: boolean): string[] {
  const sections: string[] = []
  if (showCatalog && skills.length) sections.push(`[SKILLS]\n${skills.map((s) => `- ${s.id}: ${s.summary}`).join('\n')}`)
  const active = skills.filter((s) => state.activeSkills.includes(s.id))
  if (active.length) sections.push(`[ACTIVE SKILLS]\n${active.map((s) => `## ${s.id}\n${s.guidance.map((g) => `- ${g}`).join('\n')}`).join('\n\n')}`)
  return sections
}
