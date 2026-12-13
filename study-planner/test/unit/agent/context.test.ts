import { beforeEach, describe, expect, it } from 'vitest'
import { buildContextText, scheduleSummaryText, SUMMARY_DAYS } from '../../../server/agent/context'
import { buildSystemPrompt, PROMPT_VERSION } from '../../../server/agent/prompts/system'
import { DAILY_SLOT_CAP } from '../../../shared/utils/rules'
import { exam, item, resetIds, snap } from '../helpers'

const profile = { name: 'Noor', schoolYear: '2 vwo', locale: 'nl' as const, subjects: ['Wiskunde', 'Engels'], notes: 'houdt van korte sessies' }

beforeEach(() => resetIds())

describe('schedule summary', () => {
  const s = snap({
    overrides: [{ date: '2026-12-16', dayType: 'vacation', maxSlots: 3 }],
    exams: [exam({ id: 1, subject: 'Maths', title: 'Ch 5', examDate: '2026-12-21' }), exam({ id: 2, subject: 'Old', examDate: '2026-12-01' })],
    items: [
      item({ category: 'exam_prep', examId: 1, status: 'done' }),
      item({ category: 'exam_prep', examId: 1, scheduledDate: '2026-12-10' }),
      item({ category: 'homework', scheduledDate: '2026-12-10' }),
      item({ scheduledDate: '2026-12-15' }),
      item({ scheduledDate: '2026-12-15' }),
      item({ scheduledDate: '2026-12-15' })
    ]
  })
  const text = scheduleSummaryText(s)

  it('lists today and exactly the next 14 days with type and load', () => {
    expect(text).toContain('Today: 2026-12-14 (Mon)')
    expect(text.match(/^- 2026-\d\d-\d\d (Sun|Mon|Tue|Wed|Thu|Fri|Sat) (school|weekend|vacation) \d\/\d/gm)).toHaveLength(SUMMARY_DAYS)
    expect(text).toContain('- 2026-12-14 Mon school 1/3')
    expect(text).toContain('- 2026-12-15 Tue school 3/3 FULL')
    expect(text).toContain('- 2026-12-16 Wed vacation 0/3')
    expect(text).toContain('- 2026-12-19 Sat weekend 0/3')
  })

  it('lists upcoming exams with prep progress, skipping past exams', () => {
    expect(text).toContain('#1 Maths "Ch 5" on 2026-12-21 (in 7 days): prep 1/2 done, 1 overdue')
    expect(text).not.toContain('Old')
  })

  it('counts overdue items and which can be rescheduled', () => {
    expect(text).toContain('Overdue items: 2 (1 exam_prep can be rescheduled')
  })

  it('handles an empty schedule', () => {
    const t = scheduleSummaryText(snap())
    expect(t).toContain('Upcoming exams:\n- none')
    expect(t).toContain('Overdue items: 0')
  })
})

describe('context and prompt', () => {
  it('includes the profile and the reply language', () => {
    const t = buildContextText(snap(), profile)
    expect(t).toContain('Name: Noor')
    expect(t).toContain('School year: 2 vwo')
    expect(t).toContain('Subjects: Wiskunde, Engels')
    expect(t).toContain('houdt van korte sessies')
    expect(t).toContain('Reply language: Dutch (nl)')
    expect(buildContextText(snap(), { ...profile, locale: 'en' })).toContain('Reply language: English (en)')
  })

  it('generates rules from shared constants', () => {
    const p = buildSystemPrompt()
    expect(p).toContain(`${DAILY_SLOT_CAP} study slots`)
    expect(p).toContain('NEVER moved')
    expect(p).toContain('strictly BEFORE the exam date')
    expect(p).toContain('"plan_exam" | "reshuffle" | "add_item" | "lighten_today" | "chat_only"')
    expect(PROMPT_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/)
  })

  it('covers the required policy sections', () => {
    const p = buildSystemPrompt()
    for (const needle of ['Look things up before proposing', 'NEVER say or imply something is saved', 'active recall', 'Politely decline', 'No medical', 'propose_lighten_day']) {
      expect(p).toContain(needle)
    }
  })
})
