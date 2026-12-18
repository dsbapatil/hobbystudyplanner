import { z } from 'zod'
import { COMPONENT_NAMES, LAYOUT_KINDS } from '../../../shared/ui/components'
import { validateScreen } from '../../../shared/utils/screen'
import { defineTool, fail } from './define'

export const showScreen = defineTool({
  name: 'show_screen',
  kind: 'read',
  description:
    'Show a validated screen layout to the student (e.g. "show me Friday", "how is my Biology exam going"). Use only when showing a screen helps; omit to keep the current screen. Props carry references/options only (ids, dates, view), never data. Layouts: default (0 components), single (1), modal (1), side_by_side (2), stacked (2). Components: Calendar, DayChecklist, ExamProgressCard, ExamManager, AgendaOptions, TaskBookCard, RichNoteView, SpecialDayCard, ProfileCard.',
  schema: z.object({
    layout: z.enum(LAYOUT_KINDS),
    components: z
      .array(
        z.object({
          name: z.enum(COMPONENT_NAMES),
          props: z.record(z.string(), z.unknown()).default({})
        })
      )
      .max(2)
      .default([]),
    banner: z
      .object({
        text: z.string().trim().min(1).max(240),
        tone: z.enum(['info', 'warm', 'warning']).optional()
      })
      .optional()
  }),
  run: (args, { snapshot, newProposal }) => {
    const check = validateScreen(
      { layout: args.layout, components: args.components, banner: args.banner, source: 'agent' },
      snapshot,
      { requireAgendaOptions: Boolean(newProposal) }
    )
    if (!check.ok) {
      return fail(check.error, check.reason)
    }
    return {
      result: { ok: true, layout: check.screen.layout, components: check.screen.components.map((c) => c.name) },
      screen: check.screen
    }
  }
})
