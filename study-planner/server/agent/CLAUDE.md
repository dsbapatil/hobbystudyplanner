# server/agent/

Levi: Gemini tool-calling on top of the generic harness in `../harness/`.

## Layout
- `levi.ts` `runLevi` is the live path. `loop.ts` `runAgent` is the old loop, used with `LEVI_LOOP=classic`. They duplicate some logic (proposals, `applyOption`, claims): check whether a fix is needed in both.
- `tools/index.ts` `TOOLS` is the registry. A tool that is not listed there does not exist for the model.
- `prompts/system.ts` system prompt, `ontology.ts` app description for the model, `skills/index.ts` on-demand instructions, `context.ts` per-turn state.
- `../harness/` knows nothing about the planner. Keep planner logic out of it.

## Rules
- Relative imports only (no `#shared`, no Nuxt auto-imports): evals run this folder under jiti, outside Nuxt.
- Tools never write planner data. `propose` tools return a proposal; `schedule` only returns `applyOption` and the client saves.
- Dates and knock-on moves come from `shared/` code. Do not add arguments that let the model calculate them.
- Tool problems come back as `fail(code, message)` from `tools/define.ts`, with a message that tells the model what to do next. Tools do not throw.
- The zod schema of a tool is also its Gemini function declaration: `.describe()` text is prompt text.
- Bump `PROMPT_VERSION` in `prompts/system.ts` on any prompt change; the wizard prompt has its own `EXAM_PLAN_PROMPT_VERSION` in `prompts/exam-plan.ts`.

## Traps
- After a "yes" the save happens after the reply, so Levi must say "saving", never "done" (`claims.ts`).
- A proposal made in the same turn has not been seen by the student and cannot be scheduled.
- Text reaching the student is in `profile.locale` (en or nl): canned strings need both.
- The model is small (`AGENT_MODEL` in `config.ts`). Prefer a code guard or a clearer tool result over another prompt paragraph; fewer tools is better than more.

## Test
- Unit tests mock Gemini: `npx vitest run test/unit/agent test/unit/harness` (from `study-planner/`).
- `npm run agent:eval` calls the real API and costs money: ask the user first. `-- --list` shows the cases.
- `evals/baselines/*.json` are recorded results, not fixtures to edit.
- Use the `levi-change` skill for the full checklist.
