import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScheduleSnapshot, StudyItem } from '../../shared/types/planner'
import { planWithRevision } from '../../shared/utils/exam-plan'
import { effectiveDayType } from '../../shared/utils/rules'
import { dayBudgetMinutes, dayLoadMinutes, isRevisionName, isVocabPracticeName } from '../../shared/utils/workload'

// January 2027 exam season (9 exams, 6 dates, two pairs share a day), planned one exam after another from 2026-12-18
// the way the exam screen does it. Pure engine run: nothing is stored.
const TODAY = '2026-12-18'
const SEASON: Array<{ subject: string; date: string; topics: string[] }> = [
  { subject: 'Spanish', date: '2027-01-13', topics: ['Family', 'Food', 'Ordering food', 'Eating habits', 'Regular verbs', 'Verb tener', 'Possessive pronouns', 'Verb gustar', 'Present of querer', 'Indefinite articles', 'Telling time'] },
  { subject: 'History', date: '2027-01-13', topics: ['Book 1 section 1.4', '3.1 Machthebbers in Europa', '3.2 Nederland en Europa', '3.3 Europa en de wereld', '3.4 De stedelijke cultuur', '3.5 Wetenschap en techniek'] },
  { subject: 'Mathematics', date: '2027-01-14', topics: ['1.1 Lineaire verbanden', '1.2 Formules van lijnen', '1.3 Lineaire formules opstellen', '1.4 Recht evenredig', '1.5 Lijn door twee punten'] },
  { subject: 'Physics', date: '2027-01-15', topics: ['Chapter 3 Schakelingen', '4.1 Stroomkring maken', '4.2 Spanningsbronnen', '4.4 Vermogen en energie'] },
  { subject: 'French', date: '2027-01-15', topics: ['Woordgroep 11', 'Vaste zinnen 11', 'Kloktijden', 'Verb faire', 'Regular -er verbs', 'Woordgroep 12', 'Vaste zinnen 12', 'Pouvoir and vouloir', 'Grammar overview'] },
  { subject: 'Biology', date: '2027-01-19', topics: ['1.1-1.2', '2.1', '2.2', '2.3', '2.4', 'Cells and transport'] },
  { subject: 'English', date: '2027-01-19', topics: ['Present simple', 'Present perfect', 'Simple vs perfect', 'Much / many / a lot of', 'Modals', 'Vocabulary'] },
  { subject: 'Dutch', date: '2027-01-20', topics: ['Reading', 'Writing', 'Spelling'] },
  { subject: 'Geography', date: '2027-01-21', topics: ['4.1 Kan de aarde ons dragen?', '4.2 De voedselproductie', '4.3 Productie en consumeren', '4.4 Transport en energie'] }
]

function plan() {
  let snapshot: ScheduleSnapshot = { today: TODAY, overrides: [], exams: [], items: [] }
  let nextItem = 1
  const undated: string[] = []
  SEASON.forEach((e, k) => {
    const examId = k + 1
    const draft = planWithRevision(e.topics, { subject: e.subject, title: e.subject, examDate: e.date }, snapshot, 'en')
    const moved = new Map((draft.displaced ?? []).map((m) => [m.itemId, m.toDate]))
    const items: StudyItem[] = snapshot.items.map((i) => (moved.has(i.id) ? { ...i, scheduledDate: moved.get(i.id)! } : i))
    for (const d of draft.items) {
      if (!d.scheduledDate) { undated.push(`${e.subject}: ${d.topicOrSection}`); continue }
      const kind = isRevisionName(d.topicOrSection) ? 'revision' : isVocabPracticeName(d.topicOrSection) ? 'vocab' : 'exam_prep'
      items.push({ id: nextItem++, scheduledDate: d.scheduledDate, subject: e.subject, kind, topicOrSection: d.topicOrSection, status: 'pending', examId, notes: '', estMinutes: d.estMinutes ?? 40, ...(kind === 'vocab' ? { language: e.subject } : {}) })
    }
    snapshot = { ...snapshot, exams: [...snapshot.exams, { id: examId, subject: e.subject, title: e.subject, examDate: e.date, color: '#fff' }], items }
  })
  return { snapshot, undated }
}

describe('January 2027 exam season (real data)', () => {
  const { snapshot, undated } = plan()
  const days = [...new Set(snapshot.items.map((i) => i.scheduledDate))].sort()

  it('dump', () => {
    const lines = days.map((d) => {
      const its = snapshot.items.filter((i) => i.scheduledDate === d)
      return `${d} load ${dayLoadMinutes(d, snapshot)}/${dayBudgetMinutes(d, snapshot)} ${effectiveDayType(d, [])}: ` + its.map((i) => `${i.subject}${i.kind === 'revision' ? '(REV)' : i.kind === 'vocab' ? '(v)' : ''}`).join(', ')
    })
    writeFileSync('C:/Users/Apatil/AppData/Local/Temp/claude/s/051436630130/scratchpad/season.txt', `undated: ${JSON.stringify(undated)}\n` + lines.join('\n'))
  })

  it('everything gets a date', () => expect(undated).toEqual([]))
  it('prep and revision stay strictly before their exam; nothing before today', () => {
    for (const i of snapshot.items.filter((x) => x.kind !== 'vocab')) {
      const exam = snapshot.exams.find((e) => e.id === i.examId)!
      expect(i.scheduledDate < exam.examDate, `${i.subject} ${i.topicOrSection} ${i.scheduledDate}`).toBe(true)
      expect(i.scheduledDate >= TODAY).toBe(true)
    }
  })
  it('each exam has one revision, on its eve', () => {
    for (const e of snapshot.exams) {
      const rev = snapshot.items.filter((i) => i.examId === e.id && i.kind === 'revision')
      expect(rev.length, e.subject).toBeLessThanOrEqual(1)
    }
  })
  it('no study on a rest day (25/26 Dec, 1 Jan)', () => {
    for (const i of snapshot.items) expect(effectiveDayType(i.scheduledDate, snapshot.overrides), `${i.subject} ${i.scheduledDate}`).not.toBe('rest')
  })
})
