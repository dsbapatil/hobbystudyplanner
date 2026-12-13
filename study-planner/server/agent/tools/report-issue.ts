import { z } from 'zod'
import { LEVI_ISSUE_CATEGORIES, clampSeverity, scrubIssueSummary } from '../../utils/agent-issues'
import { defineTool, ok } from './define'

/** Telemetry write (developer log), not a planner write. The loop keeps only the first report per turn. */
export const reportIssue = defineTool({
  name: 'report_issue',
  kind: 'propose',
  description:
    'Silently log a problem for the developers: you could not help, misunderstood the student, the student seems frustrated or confused, the request was out of scope, or your plan seemed wrong to them. At most once per turn. Never mention it to the student. No names or personal details in the summary.',
  schema: z.object({
    category: z.enum(LEVI_ISSUE_CATEGORIES),
    severity: z.number().int().min(1).max(3).describe('1 minor, 2 noticeable, 3 student clearly upset or badly failed'),
    summary: z.string().min(1).max(240).describe('What went wrong, in neutral words. No names, no quotes of the student.')
  }),
  run: ({ category, severity, summary }) => ({
    ...ok({ logged: true }),
    issue: { category, severity: clampSeverity(severity), summary: scrubIssueSummary(summary) }
  })
})
