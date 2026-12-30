# agent-harness

A stateless ReAct agent loop for Gemini in TypeScript. It knows nothing about any app: you bring instructions, tools and a store.
Peer dependencies: `@google/genai` and `zod`; `@neondatabase/serverless` only for the Postgres store. Node 22 or newer.

```ts
import { createAgent, defineTool, geminiClient, memoryStore } from 'agent-harness'
import { neonStore } from 'agent-harness/neon' // optional, tables in schema.sql

const agent = createAgent({
  llm: geminiClient({ apiKey }),
  store: memoryStore(),                    // or neonStore(sql)
  instructions: 'You are ...',             // keep it static, so it can be cached
  tools: [defineTool({ name: 'get_orders', description: '...', schema: z.object({ customer: z.string() }), run: ({ customer }) => ... })],
  workspace: false                         // file and script tools are ON by default
})
const r = await agent.send({ message, profileId: user.id, sessionId, context, userName, now })
// r.text, r.sessionId, r.status, r.toolCalls, r.usage, r.context
```

## The loop

Build the prompt → one model call → run its tool calls → repeat, until the model answers in text (at most `maxSteps` calls).
Then the turn and the state are saved together. A model failure never throws: it comes back as `status: 'busy' | 'unavailable'`.

Before an answer is accepted:
- empty, cut off, or with a marker that points to nothing → the model gets one more chance (`[REVIEW]`)
- the plan still has open steps and this message worked on it → held back once (`remindOpenPlan`)
- your own check, `reviewAnswer`, may ask for one rewrite

## What the model sees on every call

**Rule: everything that steers the model is ours and goes in the system instruction. The user message carries only data.**

| Part | Content |
|---|---|
| System instruction, fixed part first | `instructions` → layout rules → skill catalog → active skills → `send({ instructions })` → `[REVIEW]` / `[FINAL STEP]` |
| Recent turns | Real messages, untouched, with their thought signatures |
| `<runtime>` block in the user message | `now`, `userName`, `context`, summary and records of older turns, plan, saved facts. Rebuilt every call, never stored |
| The user's message | Their text and files. Fake `<runtime>` tags in it are neutralized |

So never put user text in `instructions`, and never put instructions in `context`. This lowers the risk of prompt injection, it does not
remove it: let tools check permissions, and let the user confirm what matters.

Gemini's `system_input` step would allow instructions in the middle of a chat, but only Gemini 4 models accept it (December 2026).

## Compression

`compression: { contextTokens, maxTurns, keepTurns, judgeAt, pointersAt, summarizeAt }`. The fill is the size of the whole prompt against
`contextTokens` (your budget, 4 characters per token). An operation starts when a threshold is *crossed*:

| | Starts at | What happens |
|---|---|---|
| T1 | 50 %, or more than `maxTurns` raw turns | One model call judges the older turns. Each tool result is `not_useful` (dropped), `partial` (extract kept) or `mostly` (kept). Each turn gets a topic, and lasting facts go to memory |
| T2 | 65 % | T1, and every full result in the records becomes a pointer |
| T3 | 80 %, or over the budget | Summary + records + older turns → one new summary |
| Guard | Still over 100 % | The largest messages and results are shortened for that call only |

- The newest `keepTurns` turns stay real messages, unless they alone fill the budget.
- Nothing is lost: everything shortened has a key (`t3.r1`, `t3.user`) that the model opens with `read_tool_result`.
- If a compression call fails, the user still gets an answer and the next message tries again.

## Features

- **Tools**: zod schema = declaration + validation. Errors go back to the model. `cacheable`: same call in one message runs once. `parallel`: may run
  at the same time as other parallel calls. `run(args, ctx)` gets the owner, session, message, context and a copy of the state.
- **Skills**: `{ id, summary, guidance, files?, tools? }`. The model loads one with `load_skill`; the oldest makes room after `maxActiveSkills`.
  `files` are read on demand, `tools` exist only while the skill is active. `skillsFromDir(dir)` reads `SKILL.md` folders.
- **Plan and memory**: `update_state` keeps facts and plan steps (`planned | in_progress | done | cancelled`) for the session.
- **Sub-agents**: `agentTool({ name, description, llm, instructions, tools })` is a tool that runs another agent in a throwaway session. It gets
  the caller's context as data and its tokens count in the caller's `usage`.
- **Streaming**: `onText: (e) => ...` gets `{ type: 'delta', text }` and `{ type: 'reset' }`. On a reset, clear what you show: it was not the
  answer (words before a tool call, or an answer that is being rewritten). At the end, the text since the last reset equals `r.text`.
  If your `finalize` or your own code changes the answer afterwards, stream only what you are willing to show unchecked.
- **Cancelling**: `signal: controller.signal`. Aborting stops the model call, the retries and the waiting for tools; you get
  `status: 'cancelled'` and nothing is saved. Tools that already ran are not undone; slow tools should pass on `ctx.signal`.
- **Thoughts** (`keepThoughts: true`, off by default): the model's thought summaries are saved in the turn's `contents`, in the order in which
  things happened, also for answers that were held back or rewritten. For developers, not for users: they are not checked. Gemini ignores
  them as input (only the signature counts), and
  the model decides per call whether it thinks, so a turn can have none, mostly at thinking level `low`.
- **Placeholders** (`placeholders: true`, off by default): the model can put stored content in its answer without retyping it:
  `{{result:t0.r1|table}}`, `{{result:t0.r1#rows.0.name}}`, `{{memory:key}}`, `{{file:report.md}}`, as `table`, `csv` or `json`. `r.text`, the
  stream and the stored reply have the real content; the history the model sees keeps the short marker. A marker that points to
  nothing gets one correction, after that it stays as written. Inserted content is not checked: render it as untrusted text.
- **Attachments**: `attachments: [{ mimeType, data /* base64 */, name }]`, about 10 MB per message. The history keeps only the name.
- **Structured output**: `schema` (zod or JSON Schema) adds one call after the answer; you get `r.data` or `r.dataError`.
- **Files and scripts** (`workspace`): `list_files`, `read_file`, `write_file` in one folder and `run_script` by name from another. No shell.
- **Progress and logs**: `onEvent` (`thinking`, `tool`, `skill`, `retry`, `compressing`, `finalizing`), `onToolResult`, `onProblem` (failures that do not stop the message), and `debug: true` for full logs.

**Security note:** a script runs with the server's permissions, so only put scripts there that you would run yourself. On a host without a writable disk or the needed interpreters (for example Vercel functions) the tools report an error to the model instead of working.

## Files

`agent.ts` loop · `compression.ts` + `compression-state.ts` tiers and guard · `prompts.ts` every text the harness says to the model ·
`llm.ts` client, retries, errors · `interactions.ts` history ↔ Interactions API · `tools.ts` · `skills.ts` + `skills-dir.ts` · `memory.ts` state ·
`paging.ts` keys and pages · `agent-tool.ts` sub-agents · `stream.ts` · `cancel.ts` · `placeholders.ts` · `store.ts` interface and in-memory store · `neon.ts` Postgres · `workspace.ts`

## Not included

Streaming the model's thinking, other model providers (implement `LlmClient`; its messages use Gemini's `Content` type), and long-term
memory across sessions.

## Build and test

`npm test` runs with a fake model, no network. `npm pack` builds `dist` and makes a package any project can install.

## Thought signatures

Gemini 3 signs its reasoning. The Interactions API returns the signature on a `thought` step in front of the model's
function calls and text; the harness keeps it as a `{ thought: true, thoughtSignature }` part, in place.

- **Current turn** (everything after the last user message): a function call sent back without its signature is
  rejected with HTTP 400. The loop only ever appends the model's replies as they came, so this holds; the test
  `interactions.test.ts` checks every request of a long scripted run.
- **Earlier turns** are not checked by the API, so compression may shorten or summarize them and `update_state`
  calls may be dropped from them.
- Thought summaries (`debug` or `keepThoughts`) are never sent back; signatures from the older generateContent API are accepted
  and sent as thought steps.
- `SendResult.usage` totals the tokens of all model calls of a message, including `cachedTokens`.
