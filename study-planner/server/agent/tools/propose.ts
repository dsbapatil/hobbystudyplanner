import { z } from 'zod'
import type { IsoDate, ItemMove, ReshuffleOption, UiText } from '../../../shared/types/planner'
import { addDays, daysBetween } from '../../../shared/utils/dates'
import { distributeTopics } from '../../../shared/utils/exam-plan'
import { buildReshuffleOptions } from '../../../shared/utils/reshuffle'
import { checkPlacement, examById, effectiveDayType, itemsOn, countsTowardCap } from '../../../shared/utils/rules'
import { findFirstFreeDate, reserve } from '../../../shared/utils/slots'
import { sanitizeDraft } from '../../../shared/utils/surface'
import { defineTool, fail, isoDateArg, ok } from './define'

const MAX_TOPICS = 30
const MAX_LIGHTEN_MOVES = 2

const text = (s: string) => s.trim().replace(/\s+/g, ' ')

export const proposeExamPlan = defineTool({
  name: 'propose_exam_plan',
  kind: 'propose',
  description:
    'Propose a study plan for a new exam. You only supply the ordered topic list (one study session of about 40 minutes each); code assigns the dates so the daily cap, day types and the exam deadline are respected. Shows a draft the student must save.',
  schema: z.object({
    subject: z.string().min(1).max(60),
    title: z.string().min(1).max(80).describe('e.g. "Chapter 4 test"'),
    exam_date: isoDateArg.describe('Exam date, YYYY-MM-DD, after today'),
    topics: z.array(z.string().min(1).max(120)).min(1).max(MAX_TOPICS).describe('Ordered study topics, one per session')
  }),
  run: ({ subject, title, exam_date, topics }, { snapshot }) => {
    if (exam_date <= snapshot.today) {
      return fail('exam_not_in_future', `Exam date must be after today (${snapshot.today}). Ask the student for the right date.`)
    }
    const clean = [...new Set(topics.map(text).filter(Boolean))]
    if (clean.length === 0) return fail('no_topics', 'Provide at least one topic')
    const draft = sanitizeDraft(
      distributeTopics(clean, { subject: text(subject), title: text(title), examDate: exam_date }, snapshot),
      snapshot
    )
    const unscheduled = draft.items.filter((i) => !i.scheduledDate).length
    return {
      result: {
        ok: true,
        days_until_exam: daysBetween(snapshot.today, exam_date),
        scheduled: draft.items.length - unscheduled,
        unscheduled,
        items: draft.items.map((i) => ({ topic: i.topicOrSection, date: i.scheduledDate })),
        note:
          unscheduled > 0
            ? 'Some topics have no free slot before the exam. Tell the student plainly; they can pick a day themselves, drop topics or move the exam prep elsewhere.'
            : 'Draft ready. Not saved: the student must review and save it.'
      },
      proposal: { intent: 'plan_exam', targetMode: 'exam_planning', payload: { syllabusDraft: draft } }
    }
  }
})

export const proposeReshuffle = defineTool({
  name: 'propose_reshuffle',
  kind: 'propose',
  description:
    'Build 2-3 deterministic options (fill next free slots, spread out, park) for overdue exam_prep items. Optionally restrict to item_ids. Homework and next_day_prep are never moved. The student picks an option and presses Apply.',
  schema: z.object({ item_ids: z.array(z.number().int()).max(40).optional() }),
  run: ({ item_ids }, { snapshot }) => {
    const options = buildReshuffleOptions(snapshot, { itemIds: item_ids })
    const ignored = (item_ids ?? []).filter((id) => {
      const it = snapshot.items.find((i) => i.id === id)
      return !it || it.category !== 'exam_prep' || it.status === 'done'
    })
    if (options.length === 0) {
      return { result: { ok: true, options: [], ignored_item_ids: ignored, note: 'Nothing to reshuffle: no overdue exam_prep items (homework is never moved).' } }
    }
    const targetItemIds = [...new Set(options.flatMap((o) => o.moves.map((m) => m.itemId)))]
    return {
      result: {
        ok: true,
        ignored_item_ids: ignored,
        options: options.map((o) => ({
          id: o.id,
          strategy: o.strategy,
          placed: o.moves.filter((m) => m.newStatus === 'pending').length,
          parked: o.moves.filter((m) => m.newStatus === 'spillover').length,
          moves: o.moves.map((m) => ({ item_id: m.itemId, new_date: m.newDate ?? null, status: m.newStatus })),
          unplaced_item_ids: o.unplacedItemIds
        })),
        note: 'Options shown to the student as cards. Describe the differences briefly; do not list every move.'
      },
      proposal: { intent: 'reshuffle', targetMode: 'behind_schedule', payload: { reshuffleOptions: options, targetItemIds } }
    }
  }
})

export const proposeItem = defineTool({
  name: 'propose_item',
  kind: 'propose',
  description:
    'Pre-check a single new study item against the rules (past dates, no homework/next_day_prep on vacation days, daily cap, exam deadline). If allowed it becomes a proposal the student confirms; if not, you get the reason and alternative dates.',
  schema: z.object({
    date: isoDateArg,
    subject: z.string().min(1).max(60),
    category: z.enum(['homework', 'next_day_prep', 'exam_prep']),
    topic: z.string().min(1).max(120),
    exam_id: z.number().int().optional().describe('For exam_prep: the exam id (default: the next exam of that subject)')
  }),
  run: ({ date, subject, category, topic, exam_id }, { snapshot }) => {
    let examId: number | null = null
    if (category === 'exam_prep') {
      const exam =
        exam_id != null
          ? examById(exam_id, snapshot.exams)
          : snapshot.exams
              .filter((e) => e.subject.toLowerCase() === subject.trim().toLowerCase() && e.examDate > snapshot.today)
              .sort((a, b) => a.examDate.localeCompare(b.examDate))[0]
      if (!exam) return fail('exam_missing', 'exam_prep needs an existing exam. Use propose_exam_plan for a new exam.')
      examId = exam.id
    }
    const input = { category, examId }
    const check = checkPlacement(input, date, snapshot)
    if (!check.ok) {
      const alt = findFirstFreeDate(input, snapshot, { from: date > snapshot.today ? date : snapshot.today })
      return fail(check.error!, explainPlacementError(check.error!, category, date, snapshot.overrides), {
        day_type: effectiveDayType(date, snapshot.overrides),
        next_possible_date: alt
      })
    }
    return {
      result: { ok: true, item: { date, subject: text(subject), category, topic: text(topic), exam_id: examId }, note: 'Allowed. Not saved: the student must confirm.' },
      proposal: { intent: 'add_item', proposedItem: { date, subject: text(subject), category, topicOrSection: text(topic), examId } }
    }
  }
})

function explainPlacementError(error: string, category: string, date: IsoDate, overrides: import('../../../shared/types/planner').CalendarDayOverride[]): string {
  switch (error) {
    case 'in_past':
      return 'That date is in the past.'
    case 'category_not_allowed':
      return `${category} is not allowed on vacation days; ${date} is a ${effectiveDayType(date, overrides)} day.`
    case 'day_full':
      return 'That day is already full (daily cap reached).'
    case 'after_exam_deadline':
      return 'Exam prep must be strictly before the exam date.'
    default:
      return 'Not allowed by the planning rules.'
  }
}

const LIGHTEN_TEXT: Record<'en' | 'nl', { title: string; desc: (n: number) => string }> = {
  en: { title: 'Lighten the day', desc: (n) => `Move ${n} study session${n === 1 ? '' : 's'} to a later day` },
  nl: { title: 'Maak de dag lichter', desc: (n) => `Verplaats ${n} studiesessie${n === 1 ? '' : 's'} naar een latere dag` }
}

export const proposeLightenDay = defineTool({
  name: 'propose_lighten_day',
  kind: 'propose',
  description:
    'Lighten a day by moving 1-2 of its pending exam_prep items to later free slots (before their exam). Never moves homework or next_day_prep. Returns one option the student can apply.',
  schema: z.object({ date: isoDateArg.describe('The day to lighten, usually today') }),
  run: ({ date }, { snapshot, profile }) => {
    if (date < snapshot.today) return fail('in_past', 'Cannot lighten a day in the past.')
    const day = itemsOn(date, snapshot.items).filter((i) => countsTowardCap(i) && i.status === 'pending')
    const movable = day.filter((i) => i.category === 'exam_prep')
    if (movable.length === 0) {
      return {
        result: {
          ok: true,
          moved: 0,
          note: day.length
            ? 'This day only has homework or next_day_prep, which are fixed and cannot be moved. Suggest doing the easiest first, a short break, or skipping optional prep.'
            : 'Nothing is planned on this day.'
        }
      }
    }
    // Move the sessions whose exam is furthest away first: they have the most room.
    const ordered = [...movable].sort((a, b) => (examById(b.examId, snapshot.exams)?.examDate ?? '').localeCompare(examById(a.examId, snapshot.exams)?.examDate ?? '') || a.id - b.id)
    const reserved = new Map<IsoDate, number>()
    const moves: ItemMove[] = []
    for (const it of ordered) {
      if (moves.length >= MAX_LIGHTEN_MOVES) break
      const target = findFirstFreeDate({ category: it.category, examId: it.examId, itemId: it.id }, snapshot, { from: addDays(date, 1), reserved })
      if (!target) continue
      reserve(reserved, target)
      moves.push({ itemId: it.id, newDate: target, newStatus: 'pending' })
    }
    if (moves.length === 0) {
      return { result: { ok: true, moved: 0, note: 'No free slot before the exams to move anything to. Be honest about it; do not propose skipping.' } }
    }
    const t = LIGHTEN_TEXT[profile.locale]
    const option: ReshuffleOption = {
      id: 'lighten',
      strategy: 'custom',
      title: { text: t.title } satisfies UiText,
      description: { text: t.desc(moves.length) } satisfies UiText,
      moves,
      unplacedItemIds: []
    }
    return {
      result: {
        ok: true,
        moved: moves.length,
        moves: moves.map((m) => {
          const it = snapshot.items.find((i) => i.id === m.itemId)!
          return { item_id: m.itemId, subject: it.subject, topic: it.topicOrSection, from: it.scheduledDate, to: m.newDate }
        }),
        note: 'One option shown to the student. Not applied until they press Apply.'
      },
      proposal: { intent: 'lighten_today', targetMode: 'behind_schedule', payload: { reshuffleOptions: [option], targetItemIds: moves.map((m) => m.itemId) } }
    }
  }
})
