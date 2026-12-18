---
name: add-change-op
description: Use when adding a new kind of edit that Levi or the app can propose and the student applies (a new ProposedChange op), or changing the shape of an existing op.
---
# Add a ProposedChange op

All paths relative to `study-planner/`. `add_commitment` is a good existing op to grep and copy.

1. Type: add the variant to `ProposedChange` in `shared/types/planner.ts`.
2. Schema: add the same shape to `proposedChangeSchema` in `shared/utils/changes-schema.ts`.
3. Validation and steps: handle it in `planChange` in `shared/utils/changes.ts`; add a `ChangeStep` kind if it writes something new. New error code: also `errorStatus`.
4. Consequences: decide whether it can break the agenda. If so, cover it in `checkAgenda` (`shared/utils/agenda.ts`) and check `propose` in `shared/utils/engine.ts`; add newly relevant data to `fingerprint`.
5. Text on the card: `summarizeChange` in `shared/utils/change-summary.ts`, English and Dutch.
6. Write: add the case to `queriesForStep` in `server/utils/mutations.ts`, scoped by `profile_id`. New table or column: skill `db-change`.
7. API: `/api/agenda/{propose,schedule}` take the op through the shared schema. Confirm none of them filters on op names.
8. Levi: expose it in `server/agent/tools/propose.ts` (`propose_changes`). If Levi must know when to use it, update `server/agent/ontology.ts` or `server/agent/skills/index.ts` and follow skill `levi-change`.
9. UI: the card renders `change.summary` (`lineText` in `app/components/CornerAssistant.vue`), so often nothing to do. New error codes and labels: `i18n/locales/en.json` and `nl.json`.
10. Tests: valid, invalid and override cases in `test/unit/changes.test.ts`; options and repairs in `test/unit/engine.test.ts` or `agenda.test.ts`; tool arguments in `test/unit/agent/tools.test.ts`.
11. Verify with skill `verify`. Update `docs/code-map.md` if a flow changed.
