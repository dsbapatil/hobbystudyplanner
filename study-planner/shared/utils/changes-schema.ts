import { MAX_NOTE_CHARS } from './notes'
import { z } from 'zod'
import type { ProposedChange } from '../types/planner'
import { isIsoDate } from './dates'
import { MAX_CHANGES } from './changes'
import { MAX_ITEM_MINUTES, MIN_ITEM_MINUTES } from './workload'

// Runtime validation of the ProposedChange wire format (POST /api/agenda/propose and /schedule).

const date = z.string().refine(isIsoDate, { message: 'invalid_date' })
const kind = z.enum(['homework', 'vocab', 'exam_prep', 'revision'])
const dayType = z.enum(['school', 'weekend', 'vacation', 'rest'])
const session = z.enum(['normal', 'extended', 'max'])
const id = z.number().int().positive()
const summary = z.string().max(300)
const name = z.string().trim().min(1).max(64)

const minutes = z.number().int().min(MIN_ITEM_MINUTES).max(MAX_ITEM_MINUTES).optional()

/** Per-student engine settings. Shared by the apply route and the profile route. */
export const constraintsSchema = z.object({
  homeworkMinutes: minutes,
  vocabMinutes: minutes,
  topicMinutes: minutes,
  revisionMinutes: minutes,
  schoolSessionMinutes: minutes,
  weekendSessionMinutes: minutes,
  extendedSessionMinutes: minutes,
  revisionDayMinutes: minutes,
  maxSessionMinutes: minutes,
  oneSubjectPerDay: z.boolean().optional()
})

export const proposedChangeSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_item'),
    summary,
    item: z.object({
      date,
      subject: name,
      kind,
      topicOrSection: z.string().trim().min(1).max(200),
      examId: id.nullable(),
      language: name.nullable().optional(),
      description: z.string().max(500).optional(),
      notes: z.string().max(MAX_NOTE_CHARS).optional(),
      estMinutes: z.number().int().min(MIN_ITEM_MINUTES).max(MAX_ITEM_MINUTES).optional()
    })
  }),
  z.object({
    op: z.literal('update_item'),
    summary,
    itemId: id,
    patch: z
      .object({
        topicOrSection: z.string().trim().min(1).max(200).optional(),
        scheduledDate: date.optional(),
        description: z.string().max(500).optional(),
        notes: z.string().max(MAX_NOTE_CHARS).optional(),
        /** Plain text to add at the end of the note. */
        addNote: z.string().trim().min(1).max(4000).optional(),
        subject: name.optional(),
        kind: kind.optional(),
        language: name.nullable().optional(),
        examId: id.nullable().optional(),
        status: z.enum(['pending', 'done', 'spillover']).optional()
      })
      .refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'nothing_to_update' })
  }),
  z.object({ op: z.literal('delete_item'), summary, itemId: id }),
  z.object({
    op: z.literal('add_exam'),
    summary,
    exam: z.object({
      subject: name,
      title: z.string().trim().min(1).max(128),
      examDate: date,
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      topics: z.array(z.string().trim().min(1).max(200)).max(30)
    })
  }),
  z.object({
    op: z.literal('update_exam'),
    summary,
    examId: id,
    patch: z
      .object({
        title: z.string().trim().min(1).max(128).optional(),
        subject: name.optional(),
        examDate: date.optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()
      })
      .refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'nothing_to_update' })
  }),
  z.object({
    op: z.literal('set_exam_scope'),
    summary,
    examId: id,
    topics: z.array(z.string().trim().min(1).max(200)).max(30)
  }),
  z.object({ op: z.literal('delete_exam'), summary, examId: id }),
  z.object({
    op: z.literal('set_day'),
    summary,
    startDate: date,
    endDate: date,
    dayType: dayType.optional(),
    session: session.optional(),
    remark: z.string().max(120).optional()
  }),
  z.object({ op: z.literal('rename_subject'), summary, from: name, to: name }),
  z.object({
    op: z.literal('add_commitment'),
    summary,
    commitment: z.object({
      name,
      minutes: z.number().int().min(15).max(720),
      weekday: z.number().int().min(0).max(6).nullable(),
      date: date.nullable()
    })
  }),
  z.object({ op: z.literal('delete_commitment'), summary, commitmentId: id }),
  z.object({ op: z.literal('set_constraints'), summary, constraints: constraintsSchema }),
  z.object({
    op: z.literal('set_rule'),
    summary,
    action: z.enum(['never', 'avoid', 'prefer']),
    condition: z.string().trim().min(1).max(500),
    remark: z.string().trim().min(1).max(240)
  }),
  z.object({ op: z.literal('remove_rule'), summary, ruleId: id })
]) satisfies z.ZodType<ProposedChange>

export const changesBodySchema = z.object({
  today: date,
  changes: z.array(proposedChangeSchema).min(1).max(MAX_CHANGES)
})
