import { z } from 'zod'
import { AGENT_SURFACE_MODES } from '../types'
import { defineTool, ok } from './define'

export const showWidget = defineTool({
  name: 'show_widget',
  kind: 'ui',
  description:
    'Ask the app to switch the main screen: normal_day (checklist), behind_schedule (reshuffle picker) or exam_planning (exam draft). The app validates the request. Proposals already switch the screen themselves; use this only when no proposal applies.',
  schema: z.object({ mode: z.enum(AGENT_SURFACE_MODES) }),
  run: ({ mode }) => ({ ...ok({ requested: mode }), widgetMode: mode })
})
