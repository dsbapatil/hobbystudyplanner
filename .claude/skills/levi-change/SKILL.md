---
name: levi-change
description: Use when changing how Levi (the Gemini co-pilot) behaves - tools, system prompt, skills, context, guardrails or model settings in study-planner/server/agent/.
---
# Levi change

All paths relative to `study-planner/`. Read `server/agent/CLAUDE.md` first.

1. Find the cause before editing the prompt. `npm run issues` shows recorded problems; `npm run logs -- --source ai_copilot` shows failures.
2. Pick the smallest lever, in this order: deterministic code in `shared/`, a guard or clearer tool result, a tool description, a skill in `server/agent/skills/index.ts`, the system prompt.
3. New tool: `defineTool` in `server/agent/tools/`, register it in `TOOLS` in `tools/index.ts`, add a progress label in `server/agent/progress.ts` (+ locale keys in `i18n/locales/en.json` and `nl.json`). Prefer a new mode or argument on an existing tool.
4. Tools only read or propose. Never give one a planner write.
5. Prompt changed: bump `PROMPT_VERSION` in `server/agent/prompts/system.ts` (wizard prompt: `EXAM_PLAN_PROMPT_VERSION` in `prompts/exam-plan.ts`).
6. Check whether `server/agent/loop.ts` (classic loop) needs the same change as `server/agent/levi.ts`.
7. Add or update a mocked unit test in `test/unit/agent/`, then run `npx vitest run test/unit/agent test/unit/harness`.
8. For a behaviour that only shows with the real model, add a case to `server/agent/evals/cases.json`.
9. Evals call the real Gemini API and cost money: ask the user before running them. After a yes: `npm run agent:eval -- --only <id>` for one case, without `--only` for the full set; compare with `server/agent/evals/baselines/`. Same for `npm run test:gemini`.
10. Finish with skill `verify`. Report what was tested with mocks and what was not tried against the real model.
