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
    expect(text.match(/^- 2026-\d\d-\d\d (Sun|Mon|Tue|Wed|Thu|Fri|Sat) (school|weekend|vacation) \d+\/\d+/gm)).toHaveLength(SUMMARY_DAYS)
    // planned minutes / day budget in minutes (done items no longer count)
    expect(text).toContain('- 2026-12-14 Mon school 0/120')
    expect(text).toContain('- 2026-12-15 Tue school 120/120 BUSY')
    expect(text).toContain('- 2026-12-16 Wed vacation 0/120')
    expect(text).toContain('- 2026-12-19 Sat weekend 0/120')
  })

  it('lists upcoming exams with prep progress, skipping past exams', () => {
    expect(text).toContain('#1 Maths "Ch 5" on 2026-12-21 (in 7 days): prep 1/2 done, 1 overdue')
    expect(text).not.toContain('Old')
  })

  it('counts overdue items and which can be rescheduled', () => {
    expect(text).toContain('Overdue items: 2 (1 exam_prep can be rescheduled')
  })

  it('adds exam readiness and signals', () => {
    expect(text).toContain('## Exam readiness')
    expect(text).toContain('Maths #1: 7d left')
    expect(text).toContain('## Open questions / signals')
    expect(text).toContain('overdue exam_prep')
    expect(text).not.toContain('FULL')
  })

  it('flags an over-budget tomorrow, a rest day and a revision day', () => {
    const over = snap({ items: [1, 2, 3, 4].map(() => item({ scheduledDate: '2026-12-15' })), overrides: [{ date: '2026-12-16', dayType: 'school', maxSlots: 0 }] })
    const t = scheduleSummaryText(over)
    expect(t).toContain('- 2026-12-15 Tue school 160/120 OVER')
    expect(t).toContain('tomorrow is OVER its budget')
    expect(t).toContain('- 2026-12-16 Wed school 0/0 REST')
    const rev = snap({ exams: [exam({ id: 1 })], items: [item({ scheduledDate: '2026-12-17', category: 'exam_prep', examId: 1, topicOrSection: 'Revise all topics', estMinutes: 120 })] })
    expect(scheduleSummaryText(rev)).toContain('REVISION-DAY')
  })

  it('handles an empty schedule', () => {
    const t = scheduleSummaryText(snap())
    expect(t).toContain('Upcoming exams:\n- none')
    expect(t).toContain('Overdue items: 0')
    expect(t).toContain('- no upcoming exams')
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
    expect(p).toContain(`${DAILY_SLOT_CAP * 40} min`)
    expect(p).toContain('NO hard limit of tasks per day')
    expect(p).toContain('A revision day is for that one subject')
    expect(p).toContain('NEVER moved')
    expect(p).toContain('strictly BEFORE the exam date')
    expect(p).toContain('Reply directly in plain text')
    expect(PROMPT_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/)
  })

  it('covers the required policy sections', () => {
    const p = buildSystemPrompt()
    for (const needle of ['Look things up before proposing', 'NEVER say or imply a schedule change is saved', 'save_memory', 'show_widget', 'active recall', 'Politely decline', 'No medical', 'propose_lighten_day']) {
      expect(p).toContain(needle)
    }
  })

  it('includes saved memories and preferred default daily slots in context', () => {
    const t = buildContextText(snap({ defaultSlots: { school: 2, weekend: 4 } }), {
      ...profile,
      defaultSlots: { school: 2, weekend: 4 },
      memories: [
        { id: 1, category: 'preference', content: '1.5h on weekdays, 3h on weekends' },
        { id: 2, category: 'difficulty', content: 'Finds Maths algebra hard' }
      ]
    })
    expect(t).toContain('Preferred default daily slots: school=2, weekend=4')
    expect(t).toContain('## What Levi remembers about this student')
    expect(t).toContain('[#1] (preference) 1.5h on weekdays, 3h on weekends')
    expect(t).toContain('[#2] (difficulty) Finds Maths algebra hard')
    expect(t).toContain('- 2026-12-14 Mon school 0/80')
    expect(t).toContain('- 2026-12-19 Sat weekend 0/160')
  })
})
