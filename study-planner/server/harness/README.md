# Harness

A small, generic agent loop for Gemini. It knows nothing about studying: Levi (`server/agent/levi.ts`) is just one configuration of it.

```
your app ── createAgent({ llm, store, instructions, tools, skills }) ──▶ agent.send({ message, ... })
                                                                           │
   loop (max `maxSteps`):  build prompt → llm.generate → run tool calls → repeat until the model answers in text
                                                                           │
                           save the turn (+ state) to the store ◀──────────┘   [structured answer: one extra call]
```

## Files

| File | Job |
|---|---|
| `agent.ts` | `createAgent` and the loop. Attachments and structured output are handled here. |
| `llm.ts` | `LlmClient` = one function `generate(request)`. `geminiClient` implements it (rate limits, timeout). Swap it for another model or a mock. |
| `tools.ts` | `defineTool({ name, description, schema (zod), run })`. The schema becomes the model's function declaration and validates arguments. Errors go back to the model, never crash the loop. |
| `workspace.ts` | Built-in `list_files`, `read_file`, `write_file`, `run_script`. |
| `store.ts` | `AgentStore`: `memoryStore()` (tests) and `neonStore(sql)` (Postgres). Sessions, turns, debug logs. |
| `memory.ts` | `SessionState` (memory, plan, summary, active skills) and the built-in `update_state` tool. |
| `compression.ts` | Old tool results become pointers, then old turns fold into a summary. The last `keepTurns` are never touched. |
| `paging.ts` | Long tool results are paged; the model reads more with `read_tool_result`. |
| `skills.ts` | Short guidance the model loads on demand with `load_skill`, so the main prompt stays small. |

## What the model sees on every call

1. **System prompt** = `instructions`. Static, so it can be cached.
2. **History**: stored turns, compressed when needed.
3. **`<runtime>` block**, rebuilt every call and never stored: your `context`, skill catalog, summary, plan, memory.
4. **The user message** (and any attachments).

## Use

```ts
const agent = createAgent({
  llm: geminiClient({ apiKey }),
  store: neonStore(sql),
  instructions: 'You are ...',
  tools: [myTool],
})
const r = await agent.send({ message, profileId, sessionId })   // r.text, r.sessionId, r.toolCalls
```

### Attachments
`send({ message, attachments: [{ mimeType, data /* base64 */, name }] })`. The model sees the file in this turn only; the history keeps the note `[attached: name]`, so the database does not fill with base64. Limit about 10 MB per message.

### Structured output
`send({ message, schema })` with a zod schema or a plain JSON Schema object. Tools run as usual and the text answer is saved. Then one extra call (no tools) returns the answer as JSON, which is validated (zod only) and retried once if wrong. You get `r.data`, or `r.dataError` if it still failed; the conversation is saved either way.

### Files and scripts (on by default)
- Files: `./agent-workspace`, nothing outside it is reachable. `write_file` can be switched off.
- Scripts: files in `./agent-scripts` (`.js .mjs .cjs .ts .py .sh .ps1`), run **by name** with plain-text arguments, in the workspace folder. No shell, so arguments cannot inject commands. 30 s timeout, output capped, and the script does not receive the server's environment variables (no API keys or database URL).
- Change the folders or limits with `workspace: { dir, scriptsDir, allowWrite, maxFileChars, scriptTimeoutMs }`; turn it all off with `workspace: false` (Levi does).

**Security note:** a script runs with the server's permissions, so only put scripts there that you would run yourself. On a host without a writable disk or the needed interpreters (for example Vercel functions) the tools report an error to the model instead of working.

## Tests
`test/unit/harness/` (fake model, no network). Run `npx vitest run --no-file-parallelism`.
