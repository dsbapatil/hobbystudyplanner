import { z } from 'zod'
import { getSkill, SKILL_IDS } from '../skills'
import { defineTool, fail, ok } from './define'

export const loadSkill = defineTool({
  name: 'load_skill',
  kind: 'read',
  description: 'Load the playbook (guidance) of a skill listed under "# Skills" in the system prompt. Call before acting on a request that matches a skill; max 2 per turn.',
  schema: z.object({ id: z.enum(SKILL_IDS).describe('Skill id from the Skills list') }),
  run: ({ id }) => {
    const skill = getSkill(id)
    if (!skill) return fail('unknown_skill', `No skill named ${id}`, { available: [...SKILL_IDS] })
    return ok({ id: skill.id, title: skill.title, guidance: skill.guidance })
  }
})
