import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runLevi } from '../../server/agent/levi'
import { buildSystemPrompt, DEFAULT_PROMPT_TEMPLATE, PROMPT_VERSION } from '../../server/agent/prompts/system'
import { adminPinMatches, makeAdminToken, verifyAdminToken } from '../../server/utils/admin-auth'
import { isAdminTable } from '../../server/utils/admin-tables'
import { promptTextSchema } from '../../server/utils/levi-prompt'
import { makeSessionToken } from '../../server/utils/session'
import { mockLlm, textTurn } from './agent/mock-llm'
import { snap } from './helpers'

const secret = 'test-secret'

describe('admin login', () => {
  it('matches only the configured pin, and nothing when no pin is set', () => {
    expect(adminPinMatches('0123', '0123', secret)).toBe(true)
    expect(adminPinMatches('123', '0123', secret)).toBe(false)
    expect(adminPinMatches('', '', secret)).toBe(false)
    expect(adminPinMatches('1', '1', '')).toBe(false)
  })

  it('accepts a token until it expires', () => {
    const token = makeAdminToken(2000, '1234', secret)
    expect(verifyAdminToken(token, '1234', secret, 1999)).toBe(true)
    expect(verifyAdminToken(token, '1234', secret, 2000)).toBe(false)
  })

  it('rejects another pin or secret, a changed expiry, no pin, and student tokens', () => {
    const token = makeAdminToken(2000, '1234', secret)
    expect(verifyAdminToken(token, '9999', secret, 1)).toBe(false)
    expect(verifyAdminToken(token, '1234', 'other', 1)).toBe(false)
    expect(verifyAdminToken(token.replace('2000', '3000'), '1234', secret, 1)).toBe(false)
    expect(verifyAdminToken(makeAdminToken(2000, '', secret), '', secret, 1)).toBe(false)
    expect(verifyAdminToken(makeSessionToken(2000, secret), '1234', secret, 1)).toBe(false)
    for (const bad of [undefined, null, '', 'x.y']) expect(verifyAdminToken(bad, '1234', secret, 1)).toBe(false)
  })

  it('every admin route except login and logout checks the admin session', () => {
    const dir = fileURLToPath(new URL('../../server/api/admin', import.meta.url))
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    const open = files.filter((f) => !readFileSync(`${dir}/${f}`, 'utf8').includes('export default defineAdminHandler('))
    expect(files.length).toBeGreaterThan(5)
    expect(open.sort()).toEqual(['login.post.ts', 'logout.post.ts'])
  })
})

describe('admin tables', () => {
  it('reads only the two logs', () => {
    expect(isAdminTable('app_errors')).toBe(true)
    for (const bad of ['student_profile', 'app_config', 'agent_turns', 'app_errors; DROP TABLE exams', 'constructor', '']) expect(isAdminTable(bad)).toBe(false)
  })
})

describe('editable Levi prompt', () => {
  it('accepts the default and needs each block exactly once', () => {
    expect(promptTextSchema.safeParse(DEFAULT_PROMPT_TEMPLATE).success).toBe(true)
    expect(promptTextSchema.safeParse(DEFAULT_PROMPT_TEMPLATE.replace('{{SKILLS}}', '')).success).toBe(false)
    expect(promptTextSchema.safeParse(`${DEFAULT_PROMPT_TEMPLATE}{{SKILLS}}`).success).toBe(false)
    expect(promptTextSchema.safeParse('{{SKILLS}}').success).toBe(false)
  })

  it('a prompt saved before the facts moved to the agenda skill still works', () => {
    const old = `${DEFAULT_PROMPT_TEMPLATE}\n{{ONTOLOGY}}`
    expect(promptTextSchema.safeParse(old).success).toBe(true)
    expect(buildSystemPrompt(old)).not.toContain('{{')
  })

  it('fills in the blocks', () => {
    expect(buildSystemPrompt()).not.toContain('{{')
    const custom = buildSystemPrompt('Costs $& {{SKILLS}}')
    expect(custom).toContain('Costs $& # Skills')
    expect(custom).not.toContain('# Role and tone')
  })

  it('Levi gets the custom prompt, and the version says so', async () => {
    const { client, requests } = mockLlm([textTurn('Hi!')])
    const profile = { name: 'Sam', schoolYear: '3 havo', locale: 'en' as const, subjects: ['Maths'], notes: '' }
    const r = await runLevi({ message: 'hi', snapshot: snap(), profile, client, customPrompt: 'CUSTOM {{SKILLS}}' })
    expect(requests[0]!.system).toContain('CUSTOM # Skills')
    expect(requests[0]!.system).not.toContain('# Role and tone')
    expect(r.promptVersion).toBe(`${PROMPT_VERSION}+custom+harness`)
    expect(r.promptVersion!.length).toBeLessThanOrEqual(32) // agent_issues.prompt_version
  })
})
