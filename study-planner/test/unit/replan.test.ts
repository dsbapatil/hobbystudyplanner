import { TOOLS } from '../../server/agent/tools'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ScheduleSnapshot, StudyItem, SurfaceState } from '../../shared/types/planner'
import { resolveSurface } from '../../shared/utils/surface'
import { planWithRevision } from '../../shared/utils/exam-plan'
import { findOptions, type ReplanOption } from '../../shared/utils/replan'
import { validateMoves } from '../../shared/utils/reshuffle'
import { exam, item, resetIds, snap, TODAY } from './helpers'

// TODAY is Monday 2026-12-14. Maths exam on Monday the 21st.
const prep = (date: string, topic: string, p: Partial<StudyItem> = {}) =>
  item({ category: 'exam_prep', examId: 1, scheduledDate: date, topicOrSection: topic, estMinutes: 60, ...p })

function week(): ScheduleSnapshot {
  return snap({
    exams: [exam(), exam({ id: 2, subject: 'History', examDate: '2026-12-23' })],
    items: [
      prep('2026-12-14', 'Ch 1'),
      prep('2026-12-15', 'Ch 2'),
      prep('2026-12-16', 'Ch 3'),
      prep('2026-12-17', 'Ch 4'),
      prep('2026-12-20', 'Revision', { estMinutes: 120 }),
      prep('2026-12-18', 'Romans', { subject: 'History', examId: 2 }),
      item({ subject: 'English', scheduledDate: '2026-12-15', estMinutes: 30 })
    ]
  })
}

function after(s: ScheduleSnapshot, o: ReplanOption): StudyItem[] {
  return s.items.map((i) => {
    const m = o.moves.find((x) => x.itemId === i.id)
    return m ? { ...i, scheduledDate: m.newDate ?? i.scheduledDate, status: m.newStatus } : i
  })
}

beforeEach(() => resetIds())

describe('findOptions: "no maths today"', () => {
  const noMathsToday = [{ dates: [TODAY], subject: 'maths' }]

  it('returns complete options with no maths today', () => {
    const s = week()
    const { options } = findOptions(s, noMathsToday)
    expect(options.length).toBeGreaterThan(0)
    for (const o of options) {
      expect(after(s, o).filter((i) => i.scheduledDate === TODAY && i.subject === 'Maths')).toEqual([])
      expect(o.unplacedItemIds).toEqual([])
    }
  })

  it('every option can be applied as is', () => {
    const s = week()
    for (const o of findOptions(s, noMathsToday).options) expect(validateMoves(o.moves, s).invalid).toEqual([])
  })

  it('keeps the chapters in order and the revision day untouched', () => {
    const s = week()
    for (const o of findOptions(s, noMathsToday).options) {
      const items = after(s, o)
      const dates = [1, 2, 3, 4].map((id) => items.find((i) => i.id === id)!.scheduledDate)
      expect(dates).toEqual([...dates].sort())
      expect(o.metrics.outOfOrder).toBe(0)
      expect(items.find((i) => i.topicOrSection === 'Revision')!.scheduledDate).toBe('2026-12-20')
    }
  })

  it('never moves homework', () => {
    const s = week()
    for (const o of findOptions(s, noMathsToday).options) expect(o.moves.map((m) => m.itemId)).not.toContain(7)
  })

  it('is deterministic', () => {
    const a = findOptions(week(), noMathsToday)
    resetIds()
    expect(findOptions(week(), noMathsToday)).toEqual(a)
  })
})

describe('findOptions: cascades', () => {
  it('pushes the following chapters along when each day only fits one', () => {
    const s = snap({
      defaultSlots: { school: 2, weekend: 2 },
      exams: [exam({ examDate: '2026-12-25' })],
      items: [prep('2026-12-14', 'Ch 1'), prep('2026-12-15', 'Ch 2'), prep('2026-12-16', 'Ch 3')]
    })
    const { options } = findOptions(s, [{ dates: [TODAY] }])
    const o = options[0]!
    const dates = after(s, o).map((i) => i.scheduledDate)
    expect(dates[0]! > TODAY).toBe(true)
    expect(dates).toEqual([...dates].sort())
    expect(o.metrics.overloadedDays).toEqual([])
  })
})

describe('findOptions: a full week', () => {
  // Every school day is nearly full, so skipping maths only works if the whole chain shifts, history included.
  const full = () =>
    snap({
      defaultSlots: { school: 2, weekend: 3 },
      exams: [exam(), exam({ id: 2, subject: 'History', examDate: '2026-12-23' })],
      items: [
        prep('2026-12-14', 'Ch 1'),
        prep('2026-12-15', 'Ch 2'),
        prep('2026-12-16', 'Ch 3'),
        prep('2026-12-17', 'Ch 4'),
        prep('2026-12-20', 'Revision all chapters', { estMinutes: 120 }),
        prep('2026-12-18', 'Roman republic', { subject: 'History', examId: 2 }),
        prep('2026-12-19', 'Roman empire', { subject: 'History', examId: 2 }),
        prep('2026-12-22', 'Revision all topics', { subject: 'History', examId: 2, estMinutes: 120 })
      ]
    })

  it('ripples through the week instead of stacking two chapters on one day', () => {
    const s = full()
    const { baseline, options } = findOptions(s, [{ dates: [TODAY], subject: 'Maths' }])
    const best = options[0]!
    expect(best.metrics.overloadedDays.map((d) => d.date)).toEqual(baseline.overloadedDays.map((d) => d.date))
    expect(best.metrics.outOfOrder).toBe(0)
    expect(best.metrics.subjectMixing).toBeLessThanOrEqual(baseline.subjectMixing)
  })
})

describe('findOptions: constraints', () => {
  it('keeps the requested days free of all exam prep', () => {
    const s = week()
    const free = ['2026-12-16', '2026-12-17']
    for (const o of findOptions(s, [{ dates: free }]).options) {
      expect(after(s, o).filter((i) => i.category === 'exam_prep' && free.includes(i.scheduledDate))).toEqual([])
    }
  })

  it('does not overload a day when there is room elsewhere', () => {
    const { options } = findOptions(week(), [{ dates: [TODAY] }])
    expect(options[0]!.metrics.overloadedDays).toEqual([])
  })

  it('reports work that cannot fit before the exam', () => {
    const s = snap({ exams: [exam({ examDate: '2026-12-16' })], items: [prep('2026-12-14', 'Ch 1')] })
    const { options } = findOptions(s, [{ dates: ['2026-12-14', '2026-12-15'] }])
    expect(options[0]!.unplacedItemIds).toEqual([1])
    expect(options[0]!.moves).toEqual([{ itemId: 1, newStatus: 'spillover' }])
  })

  it('places overdue prep without being asked for anything', () => {
    const s = week()
    s.items.push(prep('2026-12-10', 'Greeks', { subject: 'History', examId: 2 }))
    for (const o of findOptions(s).options) {
      expect(after(s, o).find((i) => i.topicOrSection === 'Greeks')!.scheduledDate >= TODAY).toBe(true)
    }
  })

  it('leaves done items alone', () => {
    const s = week()
    s.items[0]!.status = 'done'
    for (const o of findOptions(s, [{ dates: [TODAY] }]).options) expect(o.moves.map((m) => m.itemId)).not.toContain(1)
  })
})

describe('findOptions: baseline', () => {
  it('measures the schedule as it is', () => {
    const { baseline } = findOptions(week())
    expect(baseline.heaviestDay).toEqual({ date: '2026-12-20', minutes: 120 })
    expect(baseline.outOfOrder).toBe(0)
  })

  it('returns no options for an empty planner', () => {
    expect(findOptions(snap()).options).toEqual([])
  })

  it('stays fast for a full exam season', () => {
    const exams = [1, 2, 3, 4].map((id) => exam({ id, subject: `S${id}`, examDate: '2027-01-25' }))
    const items = Array.from({ length: 48 }, (_, n) =>
      prep(`2026-12-${14 + (n % 15)}`, `T${n}`, { examId: (n % 4) + 1, subject: `S${(n % 4) + 1}` })
    )
    const started = Date.now()
    findOptions(snap({ exams, items }), [{ dates: [TODAY] }])
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('surface: replanning cards', () => {
  const s = () => week()
  const open = (snapshot: ScheduleSnapshot): SurfaceState => {
    const o = findOptions(snapshot, [{ dates: [TODAY], subject: 'maths' }]).options[0]!
    return {
      mode: 'behind_schedule', focusDate: TODAY, bannerMessage: null, primaryWidgets: [], secondaryWidgets: [], assistantPrompt: null,
      activePayload: { targetItemIds: o.moves.map((m) => m.itemId), reshuffleOptions: [{ id: o.style, strategy: 'custom', title: { text: 'x' }, description: { text: 'x' }, moves: o.moves, unplacedItemIds: [] }] }
    }
  }

  it('stay open when the student ticks off an unrelated item', () => {
    const snapshot = s()
    const current = open(snapshot)
    snapshot.items.find((i) => i.subject === 'English')!.status = 'done'
    const patch = resolveSurface({ source: 'app', type: 'item_done', itemId: 7 }, current, snapshot)
    expect(patch.activePayload?.reshuffleOptions).toEqual(current.activePayload!.reshuffleOptions)
  })

  it('close when an item they would move is already done', () => {
    const snapshot = s()
    const current = open(snapshot)
    const id = current.activePayload!.reshuffleOptions![0]!.moves[0]!.itemId
    snapshot.items.find((i) => i.id === id)!.status = 'done'
    const patch = resolveSurface({ source: 'app', type: 'item_done', itemId: id }, current, snapshot)
    expect(patch.mode).not.toBe('behind_schedule')
  })
})

describe('constraints from the student', () => {
  it('never uses a no-study day, even if that means something does not fit', () => {
    const s = snap({
      exams: [exam({ examDate: '2026-12-17' })],
      overrides: ['2026-12-15', '2026-12-16'].map((date) => ({ date, dayType: 'school' as const, maxSlots: 0 })),
      items: [prep('2026-12-14', 'Ch 1')]
    })
    expect(findOptions(s, [{ dates: [TODAY], subject: 'Maths' }]).options[0]!.unplacedItemIds).toEqual([1])
  })

  it('prefers a day without an activity', () => {
    const s = snap({
      exams: [exam({ examDate: '2026-12-18' })],
      commitments: [{ id: 1, name: 'Party', minutes: 120, weekday: null, date: '2026-12-15' }],
      items: [prep('2026-12-14', 'Ch 1')]
    })
    const o = findOptions(s, [{ dates: [TODAY], subject: 'Maths' }]).options[0]!
    expect(o.moves[0]!.newDate).not.toBe('2026-12-15')
  })

  it('keeps other subjects off the day before an exam, even without a revision task', () => {
    const s = snap({
      exams: [exam({ examDate: '2026-12-16' }), exam({ id: 2, subject: 'History', examDate: '2026-12-21' })],
      items: [prep('2026-12-15', 'Romans', { subject: 'History', examId: 2 })]
    })
    const o = findOptions(s).options[0]!
    expect(['2026-12-15', '2026-12-16']).not.toContain(o.moves[0]!.newDate)
  })

  it('still finds a plan in an exam week with three exams in a row and a no-study day', () => {
    const s = snap({
      exams: [
        exam({ examDate: '2026-12-21' }),
        exam({ id: 2, subject: 'History', examDate: '2026-12-22' }),
        exam({ id: 3, subject: 'Biology', examDate: '2026-12-23' })
      ],
      overrides: [{ date: '2026-12-16', dayType: 'school', maxSlots: 0 }],
      items: [
        prep('2026-12-16', 'Ch 1'), prep('2026-12-17', 'Ch 2'),
        prep('2026-12-16', 'Romans', { subject: 'History', examId: 2 }),
        prep('2026-12-18', 'Cells', { subject: 'Biology', examId: 3 })
      ]
    })
    const o = findOptions(s).options[0]!
    expect(o.unplacedItemIds).toEqual([])
    expect(after(s, o).map((i) => i.scheduledDate)).not.toContain('2026-12-16')
  })
})

describe('vocab practice', () => {
  it('is added a few times a week for a language exam, short, up to the test', () => {
    const draft = planWithRevision(['Unit 1', 'Unit 2'], { subject: 'French', title: 'Test', examDate: '2026-12-21' }, snap(), 'en')
    const vocab = draft.items.filter((i) => i.topicOrSection === 'Vocab practice')
    expect(vocab.map((i) => i.scheduledDate)).toEqual(['2026-12-14', '2026-12-15', '2026-12-17', '2026-12-19', '2026-12-20'])
    expect(vocab.every((i) => i.estMinutes === 15)).toBe(true)
  })

  it('skips no-study days and is not added for other subjects', () => {
    const rest = snap({ defaultSlots: { wed: 0 } })
    const draft = planWithRevision(['Unit 1'], { subject: 'Frans', title: 'Toets', examDate: '2026-12-21' }, rest, 'nl')
    expect(draft.items.filter((i) => i.topicOrSection === 'Woordjes oefenen').map((i) => i.scheduledDate)).not.toContain('2026-12-16')
    const maths = planWithRevision(['Ch 1'], { subject: 'Maths', title: 'Test', examDate: '2026-12-21' }, snap(), 'en')
    expect(maths.items.some((i) => /vocab/i.test(i.topicOrSection))).toBe(false)
  })

  it('stays one per day when the week is replanned and does not count as switching subjects', () => {
    const s = snap({
      exams: [exam(), exam({ id: 2, subject: 'French', examDate: '2026-12-21' })],
      items: [
        prep('2026-12-15', 'Ch 1'),
        prep('2026-12-15', 'Vocab practice', { subject: 'French', examId: 2, estMinutes: 15 }),
        prep('2026-12-16', 'Vocab practice', { subject: 'French', examId: 2, estMinutes: 15 })
      ]
    })
    expect(findOptions(s).baseline.subjectMixing).toBe(0)
    for (const o of findOptions(s, [{ dates: ['2026-12-16'] }]).options) {
      const dates = after(s, o).filter((i) => i.topicOrSection === 'Vocab practice').map((i) => i.scheduledDate)
      expect(new Set(dates).size).toBe(dates.length)
      expect(dates).not.toContain('2026-12-16')
    }
  })
})

describe('option cards', () => {
  const title = (s: ReturnType<typeof snap>) => {
    const r = TOOLS.find((x) => x.name === 'find_options')!.run({ avoid_subject: 'Maths' }, { snapshot: s, profile: { locale: 'en' } } as never) as { proposal: { payload: { reshuffleOptions: { title: { text: string } }[] } } }
    return r.proposal.payload.reshuffleOptions[0]!.title.text
  }

  it('does not call today free while homework is still there', () => {
    const s = snap({ exams: [exam()], items: [prep(TODAY, 'Ch 1'), prep(TODAY, 'Worksheet', { category: 'homework', examId: null, subject: 'English' })] })
    expect(title(s)).toMatch(/^No Maths today, Maths /)
    expect(title(s)).not.toContain('free')
  })

  it('says where the subject went, also when that day already has it', () => {
    const s = snap({
      exams: [exam({ examDate: '2026-12-17' })],
      overrides: [{ date: '2026-12-16', dayType: 'school', maxSlots: 0 }],
      items: [prep(TODAY, 'Ch 1'), prep('2026-12-15', 'Ch 2')]
    })
    expect(title(s)).toBe('No Maths today, Maths tomorrow')
  })
})

describe('a typed reply without a plan', () => {
  it('keeps the card on screen', () => {
    const options = [{ id: 'balanced', strategy: 'custom', title: { text: 'x' }, description: { text: 'y' }, moves: [], unplacedItemIds: [] }]
    const current = { mode: 'behind_schedule', focusDate: TODAY, activePayload: { reshuffleOptions: options } } as never
    const patch = resolveSurface({ type: 'agent_intent', replyText: 'Tap the button!' } as never, current, snap())
    expect('activePayload' in patch).toBe(false)
  })
})
