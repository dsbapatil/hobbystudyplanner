import { z } from 'zod'
import type { ProposedChange } from '../types/planner'
import { isIsoDate } from './dates'
import { MAX_CHANGES, MAX_SLOTS_LIMIT } from './changes'

// Runtime validation of the ProposedChange wire format (POST /api/changes/apply).

const date = z.string().refine(isIsoDate, { message: 'invalid_date' })
const category = z.enum(['homework', 'next_day_prep', 'exam_prep'])
const id = z.number().int().positive()
const summary = z.string().max(300)
const name = z.string().trim().min(1).max(64)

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
  z.object({ op: z.literal('rename_subject'), summary, from: name, to: name })
]) satisfies z.ZodType<ProposedChange>

export const changesBodySchema = z.object({
  today: date,
  changes: z.array(proposedChangeSchema).min(1).max(MAX_CHANGES)
})
