/**
 * Built-in tools for working with files and scripts, on by default:
 *   list_files / read_file / write_file   inside one folder (default ./agent-workspace)
 *   run_script                            runs a file from one folder (default ./agent-scripts), by name
 * Nothing outside those two folders is reachable, and there is no free-form shell.
 */
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { defineTool, type AnyTool } from './tools.ts'

export interface WorkspaceOptions {
  /** Where the agent reads and writes files. Default: ./agent-workspace (created on first write). */
  dir?: string
  /** Where the runnable scripts live. Default: ./agent-scripts. */
  scriptsDir?: string
  /** Set to false for a read-only workspace. */
  allowWrite?: boolean
  /** Longest file the agent may read or write, in characters. */
  maxFileChars?: number
  /** A script that runs longer than this is stopped. */
  scriptTimeoutMs?: number
}

export const LIST_FILES = 'list_files'
export const READ_FILE = 'read_file'
export const WRITE_FILE = 'write_file'
export const RUN_SCRIPT = 'run_script'
export const WORKSPACE_TOOLS = [LIST_FILES, READ_FILE, WRITE_FILE, RUN_SCRIPT]

/** How each script type is started. No shell is involved: the arguments go to the program as they are. */
const RUNNERS: Record<string, (file: string) => [string, string[]]> = {
  '.js': (f) => [process.execPath, [f]],
  '.mjs': (f) => [process.execPath, [f]],
  '.cjs': (f) => [process.execPath, [f]],
  '.ts': (f) => [process.execPath, ['--experimental-strip-types', '--no-warnings', f]],
  '.py': (f) => [process.platform === 'win32' ? 'python' : 'python3', [f]],
  '.sh': (f) => ['bash', [f]],
  '.ps1': (f) => ['powershell', ['-NoProfile', '-NonInteractive', '-File', f]]
}

const MAX_OUTPUT_CHARS = 100_000

export function workspaceTools(options: WorkspaceOptions = {}): AnyTool[] {
  const root = resolve(options.dir ?? 'agent-workspace')
  const scriptsRoot = resolve(options.scriptsDir ?? 'agent-scripts')
  const maxFileChars = options.maxFileChars ?? 100_000
  const timeoutMs = options.scriptTimeoutMs ?? 30_000

  /** Resolves a path the model gave inside the workspace, or throws when it would leave it. */
  const inside = (path: string): string => {
    const full = resolve(root, path)
    if (full !== root && !full.startsWith(root + sep)) throw new Error('That path is outside the workspace.')
    return full
  }

  const listFiles = defineTool({
    name: LIST_FILES,
    description: 'List the files and folders in the workspace (or in a folder of it).',
    schema: z.object({ path: z.string().default('.') }),
    run: async ({ path }) => {
      const entries = await readdir(inside(path), { withFileTypes: true }).catch(missing)
      return entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    }
  })

  const readFileTool = defineTool({
    name: READ_FILE,
    description: 'Read a text file from the workspace.',
    schema: z.object({ path: z.string().min(1) }),
    run: async ({ path }) => {
      const full = inside(path)
      const info = await stat(full).catch(missing)
      if (!info.isFile()) throw new Error('That is not a file.')
      if (info.size > maxFileChars * 4) throw new Error(`That file is too large (limit ${maxFileChars} characters).`)
      const text = await readFile(full, 'utf8')
      return text.length > maxFileChars ? { content: text.slice(0, maxFileChars), truncated: true } : { content: text }
    }
  })

  const writeFileTool = defineTool({
    name: WRITE_FILE,
    description: 'Create or replace a text file in the workspace.',
    schema: z.object({ path: z.string().min(1), content: z.string() }),
    run: async ({ path, content }) => {
      if (content.length > maxFileChars) throw new Error(`That is too long to write (limit ${maxFileChars} characters).`)
      const full = inside(path)
      await mkdir(dirname(full), { recursive: true })
      await writeFile(full, content, 'utf8')
      return { saved: relative(root, full).split(sep).join('/') }
    }
  })

  const runScript = defineTool({
    name: RUN_SCRIPT,
    description:
      'Run one of the prepared scripts by name and get its output. Call it without a name to see which scripts exist. ' +
      'Scripts start in the workspace folder and get your arguments as plain text.',
    schema: z.object({
      name: z.string().optional().describe('File name of the script, e.g. "report.py". Leave out to list them.'),
      args: z.array(z.string().max(2000)).max(20).default([])
    }),
    run: async ({ name, args }) => {
      const available = await readdir(scriptsRoot).then((f) => f.filter((x) => extname(x) in RUNNERS).sort(), () => [] as string[])
      if (!name) return { scripts: available }
      if (!available.includes(name)) return { error: `No script called "${name}".`, scripts: available }
      await mkdir(root, { recursive: true })
      const [program, programArgs] = RUNNERS[extname(name)]!(resolve(scriptsRoot, name))
      return await new Promise((done) => {
        execFile(
          program,
          [...programArgs, ...args],
          { cwd: root, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_CHARS * 4, env: safeEnv(), windowsHide: true },
          (err, stdout, stderr) => {
            const failed = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null
            if (failed?.code === 'ENOENT') return done({ error: `"${program}" is not installed on this machine.` })
            done({
              exitCode: failed ? (typeof failed.code === 'number' ? failed.code : 1) : 0,
              ...(failed?.killed ? { timedOut: true } : {}),
              stdout: cut(stdout),
              ...(stderr ? { stderr: cut(stderr) } : {})
            })
          }
        )
      })
    }
  })

  return [listFiles, readFileTool, ...(options.allowWrite === false ? [] : [writeFileTool]), runScript]
}

const cut = (text: string) => (text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[output cut]` : text)

function missing(): never {
  throw new Error('That file or folder does not exist.')
}

/** Scripts get the basics to run, never the server's secrets (API keys, database URL). */
function safeEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'LANG']
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] !== undefined ? [[k, process.env[k]]] : [])))
}
