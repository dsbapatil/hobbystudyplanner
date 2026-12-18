import { beforeEach, describe, expect, it } from 'vitest'
import { defaultTasks } from '../../shared/utils/default-tasks'
import { propose } from '../../shared/utils/engine'
import { TODAY, exam, item, resetIds, snap } from './helpers'

beforeEach(resetIds)

describe('defaultTasks (vocab generation)', () => {
  it('never creates homework: only the student knows what it is', () => {
    const drafts = defaultTasks(snap({ vocabLanguages: ['English'] }), '2026-12-20')
    expect(drafts.length).toBeGreaterThan(0)
    expect(drafts.every((d) => d.kind === 'vocab')).toBe(true)
  })

  it('rotates vocab languages in order, skips rest days, and stops a language after its exam', () => {
    const s = snap({
      vocabLanguages: ['English', 'Dutch'],
      exams: [exam({ id: 1, subject: 'English', examDate: '2026-12-15' })],
      overrides: [{ date: '2026-12-16', dayType: 'rest', session: 'normal' }]
    })
    const vocab = defaultTasks(s, '2026-12-18').filter((d) => d.kind === 'vocab')
    expect(vocab.map((v) => [v.date, v.language, v.estMinutes])).toEqual([
      ['2026-12-14', 'English', 10],
      ['2026-12-15', 'Dutch', 10],
      // 16th is rest; after 15th English exam has passed so only Dutch continues
      ['2026-12-17', 'Dutch', 10],
      ['2026-12-18', 'Dutch', 10]
    ])
  })
})

describe('propose session escalation and direct mode', () => {
  it('escalates a school day to extended (170m) when normal (130m) is exceeded', () => {
    const ex = exam({ id: 1, subject: 'Maths', examDate: '2026-12-16' })
    // Monday has homework (80) + vocab (15) = 95 min. Adding a 40m topic = 135 > 130 (normal) <= 170 (extended).
    const s = snap({
      exams: [ex],
      items: [
        item({ scheduledDate: TODAY, kind: 'homework', estMinutes: 80 }),
        item({ scheduledDate: TODAY, kind: 'vocab', subject: 'English', language: 'English', estMinutes: 15 })
      ]
    })
    const res = propose(
      [{ op: 'add_item', summary: 'Add topic', item: { date: TODAY, subject: 'Maths', kind: 'exam_prep', topicOrSection: 'Ch 1', examId: 1, estMinutes: 40 } }],
      s,
      {},
      { locale: 'en' }
    )
    expect(res.options.length).toBeGreaterThan(0)
    const escalated = res.options.find((o) => o.impact.usesExtended)
    expect(escalated).toBeDefined()
    expect(escalated!.changes.some((c) => c.op === 'set_day' && c.session === 'extended' && c.startDate === TODAY)).toBe(true)
  })

  it('allows direct: true to place a task on a rest day while still rejecting hard rules', () => {
    const ex = exam({ id: 1, subject: 'Maths', examDate: '2026-12-20' })
    const s = snap({ exams: [ex], overrides: [{ date: '2026-12-15', dayType: 'rest', session: 'normal' }] })
    const onRest = propose(
      [{ op: 'add_item', summary: 'Add on rest', item: { date: '2026-12-15', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'Ch 1', examId: 1 } }],
      s,
      { direct: true },
      { locale: 'en' }
    )
    expect(onRest.status).toBe('CONFIRM')
    expect(onRest.options).toHaveLength(1)

    const inPast = propose(
      [{ op: 'add_item', summary: 'Add in past', item: { date: '2026-12-13', subject: 'Maths', kind: 'exam_prep', topicOrSection: 'Ch 1', examId: 1 } }],
      s,
      { direct: true },
      { locale: 'en' }
    )
    expect(inPast.status).toBe('BLOCKED')
    expect(inPast.assessment.error).toBe('in_past')
  })
})
