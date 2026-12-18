import { z } from 'zod'
import type { ProposedChange } from '../types/planner'
import { isIsoDate } from './dates'
import { MAX_CHANGES, MAX_SLOTS_LIMIT } from './changes'

// Runtime validation of the ProposedChange wire format (POST /api/agenda/propose and /schedule).

const date = z.string().refine(isIsoDate, { message: 'invalid_date' })
const category = z.enum(['homework', 'next_day_prep', 'exam_prep'])
const id = z.number().int().positive()
const summary = z.string().max(300)
const name = z.string().trim().min(1).max(64)

const slots = z.number().int().min(0).max(MAX_SLOTS_LIMIT).optional()

/** Per-student engine settings. Shared by the apply route and the profile route. */
export const constraintsSchema = z.object({
  school: slots, weekend: slots, vacation: slots,
  mon: slots, tue: slots, wed: slots, thu: slots, fri: slots, sat: slots, sun: slots,
  revisionMinutes: z.number().int().min(30).max(240).optional(),
  oneSubjectPerDay: z.number().int().min(0).max(1).optional()
})

export const proposedChangeSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_item'),
    summary,
    item: z.object({
      date,
      subject: name,
      category,
      topicOrSection: z.string().trim().min(1).max(200),
      examId: id.nullable(),
      notes: z.string().max(4000).optional(),
      estMinutes: z.number().int().min(15).max(240).optional()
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
        notes: z.string().max(4000).optional(),
        subject: name.optional(),
        category: category.optional(),
        examId: id.nullable().optional(),
        status: z.enum(['pending', 'done', 'spillover']).optional()
      })
      .refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'nothing_to_update' })
  }),
  z.object({ op: z.literal('delete_item'), summary, itemId: id }),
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
  z.object({ op: z.literal('delete_exam'), summary, examId: id }),
  z.object({
    op: z.literal('set_day'),
    summary,
    startDate: date,
    endDate: date,
    dayType: z.enum(['school', 'weekend', 'vacation']).optional(),
    maxSlots: z.number().int().min(0).max(MAX_SLOTS_LIMIT).optional()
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
    // The expression itself is checked in planChange (invalid_rule).
    condition: z.string().trim().min(1).max(500),
    remark: z.string().trim().min(1).max(240)
  }),
  z.object({ op: z.literal('remove_rule'), summary, ruleId: id })
]) satisfies z.ZodType<ProposedChange>

export const changesBodySchema = z.object({
  today: date,
  changes: z.array(proposedChangeSchema).min(1).max(MAX_CHANGES)
})
