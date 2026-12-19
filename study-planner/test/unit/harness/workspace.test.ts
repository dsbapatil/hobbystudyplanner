import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Content } from '@google/genai'
import { z } from 'zod'
import { createAgent, memoryStore, workspaceTools, type LlmClient, type LlmRequest } from '../../../server/harness'
import { runTool } from '../../../server/harness/tools'

function folders() {
  const base = mkdtempSync(join(tmpdir(), 'harness-ws-'))
  const dir = join(base, 'work')
  const scriptsDir = join(base, 'scripts')
  mkdirSync(scriptsDir)
  return { dir, scriptsDir }
}
const out = (r: Record<string, unknown>) => r.output as Record<string, any>

describe('workspace files', () => {
  it('writes, lists and reads inside the workspace', async () => {
    const tools = workspaceTools(folders())
    expect(out(await runTool(tools, 'write_file', { path: 'notes/a.txt', content: 'hello' }))).toEqual({ saved: 'notes/a.txt' })
    expect(out(await runTool(tools, 'read_file', { path: 'notes/a.txt' }))).toEqual({ content: 'hello' })
    expect((await runTool(tools, 'list_files', { path: 'notes' })).output).toEqual(['a.txt'])
  })

  it('refuses paths that leave the workspace', async () => {
    const tools = workspaceTools(folders())
    for (const path of ['../secret.txt', '/etc/passwd', 'C:\\Windows\\win.ini', 'a/../../x']) {
      expect((await runTool(tools, 'read_file', { path })).error).toMatch(/outside the workspace/)
      expect((await runTool(tools, 'write_file', { path, content: 'x' })).error).toMatch(/outside the workspace/)
    }
  })

  it('has no write tool when read-only, and limits file size', async () => {
    expect(workspaceTools({ ...folders(), allowWrite: false }).map((t) => t.name)).not.toContain('write_file')
    const tools = workspaceTools({ ...folders(), maxFileChars: 10 })
    expect((await runTool(tools, 'write_file', { path: 'a.txt', content: 'x'.repeat(11) })).error).toMatch(/too long/)
  })
})

describe('run_script', () => {
  it('lists scripts, runs one with arguments in the workspace folder and returns its output', async () => {
    const f = folders()
    writeFileSync(join(f.scriptsDir, 'echo.js'), "require('fs').writeFileSync('made.txt','x'); console.log(process.argv.slice(2).join('|')); console.error('warn')")
    writeFileSync(join(f.scriptsDir, 'notes.txt'), 'not a script')
    const tools = workspaceTools(f)
    expect(out(await runTool(tools, 'run_script', {})).scripts).toEqual(['echo.js'])
    const r = out(await runTool(tools, 'run_script', { name: 'echo.js', args: ['a', 'b c; rm -rf /'] }))
    expect(r).toMatchObject({ exitCode: 0, stdout: 'a|b c; rm -rf /\n', stderr: 'warn\n' })
    expect(readFileSync(join(f.dir, 'made.txt'), 'utf8')).toBe('x')
  })

  it('only runs scripts from the scripts folder', async () => {
    const tools = workspaceTools(folders())
    for (const name of ['../x.js', 'nope.js', 'C:\\Windows\\notepad.exe']) {
      expect(out(await runTool(tools, 'run_script', { name })).error).toMatch(/No script called/)
    }
  })

  it('reports a failing script and stops one that runs too long', async () => {
    const f = folders()
    writeFileSync(join(f.scriptsDir, 'fail.js'), "console.log('before'); process.exit(3)")
    writeFileSync(join(f.scriptsDir, 'slow.js'), 'setTimeout(() => {}, 60000)')
    const tools = workspaceTools({ ...f, scriptTimeoutMs: 500 })
    expect(out(await runTool(tools, 'run_script', { name: 'fail.js' }))).toMatchObject({ exitCode: 3, stdout: 'before\n' })
    expect(out(await runTool(tools, 'run_script', { name: 'slow.js' })).timedOut).toBe(true)
  })

  it('does not hand the server secrets to a script', async () => {
    const f = folders()
    process.env.HARNESS_TEST_SECRET = 'shh'
    writeFileSync(join(f.scriptsDir, 'env.js'), 'console.log(process.env.HARNESS_TEST_SECRET ?? "none")')
    expect(out(await runTool(workspaceTools(f), 'run_script', { name: 'env.js' })).stdout).toBe('none\n')
    delete process.env.HARNESS_TEST_SECRET
  })
})

const say = (text: string): Content => ({ role: 'model', parts: [{ text }] })
function setup(replies: Content[]) {
  const requests: LlmRequest[] = []
  const llm: LlmClient = { async generate(req) { requests.push(structuredClone(req)); return replies.shift()! } }
  const store = memoryStore()
  return { requests, store, agent: createAgent({ llm, store, instructions: 'test', workspace: folders() }) }
}

describe('agent: built-in workspace', () => {
  it('offers the file and script tools without any setup, and they can be switched off', async () => {
    const { agent, requests } = setup([say('ok')])
    await agent.send({ message: 'hi', profileId: 1 })
    expect(requests[0]!.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_files', 'read_file', 'write_file', 'run_script']))
    const off: LlmRequest[] = []
    const plain = createAgent({ llm: { async generate(r) { off.push(r); return say('ok') } }, store: memoryStore(), instructions: 'x', workspace: false })
    await plain.send({ message: 'hi', profileId: 1 })
    expect(off[0]!.tools).toHaveLength(2) // update_state, read_tool_result
  })
})

describe('agent: attachments', () => {
  it('sends the file to the model once and keeps only its name in the history', async () => {
    const { agent, requests, store } = setup([say('a cat'), say('still a cat')])
    const first = await agent.send({ message: 'what is this?', profileId: 1, attachments: [{ mimeType: 'image/png', data: 'AAAA', name: 'cat.png' }] })
    expect(requests[0]!.contents.at(-1)!.parts!.at(-1)).toEqual({ inlineData: { mimeType: 'image/png', data: 'AAAA' } })
    await agent.send({ message: 'again?', profileId: 1, sessionId: first.sessionId })
    const replay = JSON.stringify(requests[1]!.contents)
    expect(replay).not.toContain('AAAA')
    expect(replay).toContain('[attached: cat.png]')
    expect(JSON.stringify((await store.load(first.sessionId, 1))!.turns)).not.toContain('AAAA')
  })

  it('refuses files that are too large', async () => {
    const { agent } = setup([say('x')])
    await expect(agent.send({ message: 'x', profileId: 1, attachments: [{ mimeType: 'application/pdf', data: 'A'.repeat(15_000_000) }] })).rejects.toThrow(/too large/)
  })
})

describe('agent: structured output', () => {
  const schema = z.object({ subject: z.string(), minutes: z.number() })

  it('returns validated data next to the normal text, in one extra call without tools', async () => {
    const { agent, requests } = setup([say('Do maths for 30 minutes.'), say('{"subject":"maths","minutes":30}')])
    const r = await agent.send({ message: 'what now?', profileId: 1, schema })
    expect(r.text).toBe('Do maths for 30 minutes.')
    expect(r.data).toEqual({ subject: 'maths', minutes: 30 })
    expect(requests).toHaveLength(2)
    expect(requests[1]!.tools).toEqual([])
    expect(requests[1]!.responseSchema).toMatchObject({ type: 'object', required: ['subject', 'minutes'] })
  })

  it('asks once more when the JSON does not fit, then reports why there is no data', async () => {
    const fixed = setup([say('ok'), say('{"subject":"maths"}'), say('{"subject":"maths","minutes":30}')])
    expect((await fixed.agent.send({ message: 'x', profileId: 1, schema })).data).toEqual({ subject: 'maths', minutes: 30 })
    expect(JSON.stringify(fixed.requests[2]!.contents.at(-1))).toContain('not accepted')

    const broken = setup([say('ok'), say('nope'), say('still nope')])
    const r = await broken.agent.send({ message: 'x', profileId: 1, schema })
    expect(r.data).toBeUndefined()
    expect(r.dataError).toMatch(/valid JSON/)
    expect(r.text).toBe('ok')
    expect((await broken.store.load(r.sessionId, 1))!.turns).toHaveLength(1) // the conversation is saved anyway
  })

  it('accepts a plain JSON Schema, for clients that send one over the API', async () => {
    const { agent, requests } = setup([say('ok'), say('{"ok":true}')])
    const r = await agent.send({ message: 'x', profileId: 1, schema: { type: 'object', properties: { ok: { type: 'boolean' } } } })
    expect(r.data).toEqual({ ok: true })
    expect(requests[1]!.responseSchema).toMatchObject({ type: 'object' })
  })
})
