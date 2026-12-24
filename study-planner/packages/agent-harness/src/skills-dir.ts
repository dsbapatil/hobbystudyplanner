/** Loads skills from disk: one folder per skill with a SKILL.md (name and description in front matter) and optional references/. */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Skill } from './skills.ts'

export async function skillsFromDir(dir: string): Promise<Skill[]> {
  const folders = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  const skills: Skill[] = []
  for (const folder of folders) {
    const text = await readFile(join(dir, folder, 'SKILL.md'), 'utf8').catch(() => null)
    if (text === null) continue
    const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
    const field = (name: string) => new RegExp(`^${name}:\\s*(.+?)\\s*$`, 'm').exec(match?.[1] ?? '')?.[1]?.replace(/^(['"])(.*)\1$/, '$2')
    const summary = field('description')
    const body = match?.[2]?.trim()
    if (!summary || !body) throw new Error(`${folder}/SKILL.md needs front matter with a description, and instructions below it.`)
    const refs = (await readdir(join(dir, folder, 'references'), { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => e.name).sort()
    skills.push({
      id: field('name') ?? folder,
      summary,
      guidance: [body],
      ...(refs.length ? { files: Object.fromEntries(refs.map((f) => [f, () => readFile(join(dir, folder, 'references', f), 'utf8')])) } : {})
    })
  }
  return skills
}
