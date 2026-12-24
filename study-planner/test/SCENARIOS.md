# Unit test scenarios: harness and agent

190 scenarios in 18 files.


## agent-issues.test.ts (4)

**redaction**
- replaces profile names (words, case-insensitive) and self-introductions, keeps long text
**report_issue tool**
- logs silently, scrubs the summary, validates args
**similarity and logging**
- measures message similarity
- logAgentIssue never throws and redacts names

## agent/checkin.test.ts (2)

**check-in**
- uses the sentinel and drops message/history
- runs the loop with the sentinel and returns a chat_only reply

## agent/claims.test.ts (8)

**claimsDone**
- claim: %s
- no claim: %s
**runLevi never tells the student it is already done**
- asks the model to rewrite the claim as an offer
- uses the standard line when the rewrite still claims it
- without a proposal it says nothing changed
**deleting needs the student to have asked**
- refused: %s
- allowed: %s
- is wired to the student message

## agent/context.test.ts (11)

**schedule summary**
- lists today and exactly the next 14 days with type and load
- lists upcoming exams with prep progress, skipping past exams
- counts overdue items and which can be rescheduled
- adds exam readiness and signals
- flags an over-budget tomorrow, a rest day and a revision day
- handles an empty schedule
**context and prompt**
- includes the profile and the reply language
- generates rules from shared constants
- covers the required policy sections
- includes saved memories and preferred default daily slots in context
- tells Levi how the student sees each option on the card

## agent/engine-tools.test.ts (20)

**set_rule and remove_rule**
- proposes the rule and reports what the engine will move for it
- gives the model the reason for a bad condition: %s
- removes a rule by id, and only one that exists
- puts the rules in the agent context
- a placement that breaks a rule of the student is moved by the engine, unless direct is set
- reaches the client through runLevi
**request params**
- are carried next to the changes, in camelCase
- are left out when empty
- limit the dates the tool picks itself
- limit where the knock-on moves go
- reach the result of the levi loop
**schedule tool**
- needs a card on screen
- needs an option that is on the card
- returns the option to apply (just its id: there is no override)
- refuses when a new proposal was made in the same turn
- does not let Levi say it is done before the client has applied it
- does not let Levi say it is saving when the tool did not succeed
**schedule tool > name**
- shows the card to the model and returns applyOption
- says \"Saving that now\" when the model writes nothing
- drops applyOption when a new card is made afterwards

## agent/evals.test.ts (5)

**eval cases**
- are well-formed and reference real fixtures/profiles
- fixtures are valid snapshots
- every tool runs on every fixture without throwing and proposals obey the rules
**eval checks**
- evaluate() flags wrong intent, missing tools, claims of saving and wrong language
- guessLanguage

## agent/guardrails-and-skills.test.ts (14)

**new read tools (exam scope, progress, notes)**
- get_exams with a subject returns ordered topics, completion percentage and notes preview
- get_exams lists upcoming exams without a filter and fails cleanly on an unknown exam
- get_exams finds past exams by id, and by subject when none is upcoming
- get_progress returns streak, 7-day completion, subject stats and exam readiness
- get_topic_notes reads a single item or searches across notes
- get_topic_notes reads lasting topics.study_note via task_id and search
**ontology and skills**
- ontology exposes core entities, categories, and prompt text
- lists every skill in the static system prompt
- load_skill returns guidance or lists available ids
- gives the check-in instructions only for [CHECKIN], and never lists them as a skill
**runtime guardrails**
- triggers crisis safety reply in EN and NL without calling the model
- flags prompt-injection attempts and strips control characters
- validates proposals at runtime and catches invalid proposedChanges
- strips HTML tags and flags false write claims in output guardrails

## agent/levi-tools.test.ts (6)

**Levi on the harness: tool wiring**
- offers exactly the 12 domain tools plus the harness built-ins, once each, and no file or script tools
- %s: runs, comes back ok and is collected
- covers every tool
- a rejected call is logged as failed and the model can recover in the next step
- identical read calls in one turn run once; calls beyond the per-step limit are refused
- collects results from several tools in one turn

## agent/levi.test.ts (16)

**runLevi**
- answers in plain text, with the student context in the request
- takes intent and payload from the proposal tool
- logs invalid arguments as a failed call
- collects skills and memory operations
- uses planning thinking after load_skill and on the final step only
- falls back when the model keeps calling tools on the last step
- keeps a valid proposal when the final answer is empty
- returns a friendly fallback when Gemini fails
- shows the busy message when rate limited before anything was done
- still shows the proposal when rate limited after it was made
- does not report a database failure as an AI failure
- answers crisis messages without calling the model
- replays client history
- stores a check-in without the sentinel, with the text the student saw
- applies the check-in instructions to the check-in turn only
- continues a persistent session

## agent/progress.test.ts (6)

**progress events**
- emits thinking, tool, thinking in order
- emits finalizing on the forced last step
- a throwing onProgress does not break the run
- withRetry calls onRetry before each retry
**progress keys**
- unknown tools map to the generic key
- every registered tool has a specific key

## agent/scenario-exam-season.test.ts (4)

**exam season scenario harness (mock model)**
- fixture has vacation overrides and rest days
- runs end to end offline and the report passes
- paceClient retries on 429 with backoff and spaces calls
- paceClient gives up after the retry budget

## agent/schedule-check.test.ts (8)

**schedule checker**
- passes a move that does what was asked
- fails when the wish is not honoured or something else moved too
- reports changes the API would refuse
- judges a test that moves earlier with the knock-on moves of the engine
- lets homework move inside its window (Friday to the weekend) but not past it
- allows only the deletions the case expects
- requires a proposal unless the case allows none
- checks activities and overfull days

## agent/tools.test.ts (29)

**registry and declarations**
- has the closed tool list
- declarations are generated from the zod schemas
- returns structured errors instead of throwing
**read tools**
- get_agenda lists days, types, load and items
- get_agenda rejects reversed and huge ranges
- get_exams shows only upcoming exams with prep progress
- get_agenda always lists overdue items and flags what can be rescheduled
- get_agenda defaults to today and the 6 days after it
- get_agenda exposes what is needed to spot a lighter day
**propose: a single add_item**
- accepts homework on a free school day, as the one-item proposal and nothing more
- uses the default minutes per kind (homework 80, exam_prep 40) and rejects a rest day
- on a full day the proposal still comes with options (extended session or another day)
- a past date is a hard rule: no proposal
- finds the exam for exam_prep and enforces the deadline
- stays edit_plan when the add carries notes
- stays edit_plan when there is more than one op
**propose: update_subjects**
- adds, removes, and replaces subjects with deduplication
- fails when nothing is requested or list would become empty
- returns exactly the subject card proposal, also when the student did not ask to remove anything
- must be the only op in the call
**propose**
- proposes a validated edit_plan with locale summaries
- hard rules fail with a code and no proposal; there is no override
- returns the failing op and reason for what cannot be done, and no proposal
- maps rename, exam, day and add ops; exam_prep add finds the exam by subject
- add_exam_topics expands to add_item changes with code-assigned dates and reports what does not fit
- add_exam_topics with no allowed day at all is an error, never silently dropped
- exposes ids, notes and exam scope in the read tools
**memory and dynamic ui tools**
- save_memory and forget_memory validate ids and emit memoryOp
- propose accepts set_exam_scope for an existing exam

## harness/agent.test.ts (7)

**harness agent**
- answers in plain text
- runs a tool and replays it, signature included, in the next turn
- sends invalid arguments back to the model
- keeps memory and plan across turns but not the update_state calls
- does not store the per-request context
- forbids tool calls on the last step
- starts a new session instead of opening one of another profile

## harness/contract.test.ts (18)

**loop**
- ends on the first text answer and counts steps
- on the last step ignores tool calls and uses the text (or reports empty)
- tools that throw, unknown tools and bad arguments go back to the model, never crash
- a tool result of ok:false counts as not ok
- refuses tool names that clash with built-ins
**failures**
- maps model errors to a status and saves nothing; non-model errors still throw
- a failing summary is a model failure too
- a throwing onEvent or onToolResult callback does not break the run
**events**
- thinking, tool, skill, retry and finalizing, in order; built-ins stay quiet
- passes the retry hook to the model client
**sessions and history**
- history seeds only when there is no sessionId, and is never stored
- storeAs is what is stored; finalize decides the stored reply; context is never stored
- activateSkills switches skills on before the model is called
**step hooks**
- stepOptions sees skills loaded in the previous step only
- cacheable results are reused only when ok, and only within one message
- a failed review retry keeps the first answer; a retry sees the instruction and no tools
- reviewAnswer is not asked about answers that follow tool calls on the way (only the text answer)
**result**
- reports skills used and the finish reason of the last call

## harness/features.test.ts (13)

**paging**
- sends the first page and lets the model read the rest
- keeps paged results readable in a later turn
**compression**
- replaces tool results of older turns with a pointer that can be read back
- folds old turns into a summary
- answers anyway when summarizing fails
**skills**
- lists skills, loads one and keeps it active in the next turn
- keeps only the newest skills active
**debug logging**
- stores nothing extra by default
- stores thinking, tool calls and results when on, but does not replay the thinking
**sessions**
- lists, shows and deletes only your own chats
**pass 1: status, events, history, onToolResult**
- returns busy / unavailable instead of throwing, and saves nothing
- emits events, reports tool results and seeds history without storing it
**pass 2: cacheable, maxCallsPerStep, stepOptions, reviewAnswer**
- caches reads, limits calls per step, sets per-step options and lets the answer be reviewed

## harness/llm-retry.test.ts (6)

**withRetry**
- retries on 503 then succeeds
- does not retry 400
- gives up after max retries on 429 with rate_limited
- uses a short server retryDelay on 429
- classifies and retries timeouts
**classifyLlmError**
- maps common failures

## harness/workspace.test.ts (13)

**workspace files**
- writes, lists and reads inside the workspace
- refuses paths that leave the workspace
- has no write tool when read-only, and limits file size
**run_script**
- lists scripts, runs one with arguments in the workspace folder and returns its output
- only runs scripts from the scripts folder
- reports a failing script and stops one that runs too long
- does not hand the server secrets to a script
**agent: built-in workspace**
- offers the file and script tools without any setup, and they can be switched off
**agent: attachments**
- sends the file to the model once and keeps only its name in the history
- refuses files that are too large
**agent: structured output**
- returns validated data next to the normal text, in one extra call without tools
- asks once more when the JSON does not fit, then reports why there is no data
- accepts a plain JSON Schema, for clients that send one over the API