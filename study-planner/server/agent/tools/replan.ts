import { z } from 'zod'
import type { IsoDate, Locale, ReshuffleOption, ScheduleSnapshot } from '../../../shared/types/planner'
import { addDays } from '../../../shared/utils/dates'
import { dayBudgetMinutes, dayLoadMinutes, isVocabName } from '../../../shared/utils/workload'
import { findOptions as solve, type Block, type Metrics, type ReplanOption } from '../../../shared/utils/replan'
import { defineTool, fail, isoDateArg, ok } from './define'
import { catchUpOptions, lightenDay } from './propose'

const TEXT: Record<Locale, {
  today: string
  tomorrow: string
  free: (day: string) => string
  fuller: (day: string) => string
  wontFit: string
  fine: string
  shuffle: string
  not: (subject: string, day: string) => string
}> = {
  en: {
    today: 'today',
    tomorrow: 'tomorrow',
    free: (d) => `${d} free`,
    fuller: (d) => `${d} gets a bit fuller`,
    wontFit: "Not everything fits before your test",
    fine: 'Everything still fits',
    shuffle: 'Shuffle my week a little',
    not: (s, d) => `No ${s} ${d}`
  },
  nl: {
    today: 'vandaag',
    tomorrow: 'morgen',
    free: (d) => `${d} vrij`,
    fuller: (d) => `${d} wordt iets voller`,
    wontFit: 'Niet alles past voor je toets',
    fine: 'Alles past nog',
    shuffle: 'Mijn week een beetje schuiven',
    not: (s, d) => `${d} geen ${s}`
  }
}

function day(date: IsoDate, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`
}

function dayWord(date: IsoDate, today: IsoDate, locale: Locale): string {
  if (date === today) return TEXT[locale].today
  if (date === addDays(today, 1)) return TEXT[locale].tomorrow
  return new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** What the option means for the student in a few words: "History today, maths tomorrow". */
function headline(o: ReplanOption, snapshot: ScheduleSnapshot, keepFree: IsoDate[], locale: Locale, avoided?: string): string {
  const after = applied(o, snapshot)
  if (avoided) {
    const own = o.cascade.filter((m) => m.to && m.subject.toLowerCase() === avoided.trim().toLowerCase())
    const first = [...own].sort((a, b) => a.from.localeCompare(b.from))[0]
    if (first) return capitalize(`${TEXT[locale].not(first.subject, dayWord(first.from, snapshot.today, locale))}, ${first.subject} ${dayWord(first.to!, snapshot.today, locale)}`)
  }
  const subjectsOn = (s: ScheduleSnapshot, date: IsoDate) =>
    [...new Set(s.items.filter((i) => i.scheduledDate === date && i.status === 'pending' && i.category === 'exam_prep' && !isVocabName(i.topicOrSection)).map((i) => i.subject))].sort()
  const touched = [...new Set([...keepFree, ...o.cascade.flatMap((m) => (m.to ? [m.from, m.to] : [m.from]))])]
    .filter((date) => date >= snapshot.today)
    .sort((a, b) => Number(keepFree.includes(b)) - Number(keepFree.includes(a)) || a.localeCompare(b))
  const parts: string[] = []
  for (const date of touched) {
    if (parts.length === 2) break
    const now = subjectsOn(after, date)
    if (now.join() === subjectsOn(snapshot, date).join()) continue
    const word = dayWord(date, snapshot.today, locale)
    if (now.length) parts.push(`${now.join(' + ')} ${word}`)
    else if (!after.items.some((i) => i.scheduledDate === date && i.status === 'pending')) parts.push(TEXT[locale].free(word))
  }
  return parts.length ? capitalize(parts.join(', ')) : TEXT[locale].shuffle
}

/** The one thing worth knowing about this option. */
function catchOf(o: ReplanOption, baseline: Metrics, snapshot: ScheduleSnapshot, locale: Locale): string {
  if (o.unplacedItemIds.length) return TEXT[locale].wontFit
  const already = new Set(baseline.overloadedDays.map((d) => d.date))
  const fuller = o.metrics.overloadedDays.find((d) => !already.has(d.date))
  return fuller ? capitalize(TEXT[locale].fuller(dayWord(fuller.date, snapshot.today, locale))) : TEXT[locale].fine
}

function applied(o: ReplanOption, snapshot: ScheduleSnapshot): ScheduleSnapshot {
  return {
    ...snapshot,
    items: snapshot.items.map((i) => {
      const m = o.moves.find((x) => x.itemId === i.id)
      return m ? { ...i, scheduledDate: m.newDate ?? i.scheduledDate, status: m.newStatus } : i
    })
  }
}

/** How full each affected day is before and after the option, e.g. "Tue 15 Dec: 1h -> 2h (1h 20m available)". */
function changedDays(o: ReplanOption, snapshot: ScheduleSnapshot): string[] {
  const after = applied(o, snapshot)
  const dates = new Set(o.cascade.flatMap((m) => (m.to ? [m.from, m.to] : [m.from])))
  return [...dates]
    .filter((d) => d >= snapshot.today)
    .sort()
    .map((d) => [d, dayLoadMinutes(d, snapshot), dayLoadMinutes(d, after)] as const)
    .filter(([, before, now]) => before !== now)
    .map(([d, before, now]) => `${day(d, 'en')}: ${duration(before)} -> ${duration(now)} (${duration(dayBudgetMinutes(d, snapshot))} available)`)
}

function impact(m: Metrics) {
  return {
    heaviest_day: m.heaviestDay ? `${day(m.heaviestDay.date, 'en')}, ${duration(m.heaviestDay.minutes)}` : null,
    days_over_budget: m.overloadedDays.map((d) => `${day(d.date, 'en')}: ${duration(d.minutes)} planned, ${duration(d.budget)} available`),
    extra_subject_switches: m.subjectMixing,
    topics_out_of_order: m.outOfOrder,
    sessions_on_another_subjects_revision_day: m.onOtherRevisionDay
  }
}

export const findOptions = defineTool({
  name: 'find_options',
  kind: 'propose',
  description:
    'Get ready-made schedule changes for exam prep, shown to the student as cards they can Apply. You never choose the new dates. Pick the mode by what the student says:\n' +
    '- mode "catch_up": they are behind or missed / did not do planned study work ("I\'m behind on biology", "help me catch up"). Gives 2-3 options for the overdue exam_prep. Optional item_ids, nothing else.\n' +
    '- mode "lighten": they are tired, stressed or a day is too much ("I\'m exhausted today", "it\'s too much"). Moves 1-2 exam_prep items off that day. Optional date (default today), nothing else.\n' +
    '- mode "replan" (default): they want the plan shaped differently: "I don\'t feel like maths today" (avoid_subject: "Maths"), "keep Saturday free", "I have a trip / party / playdate on Friday" (keep_free_dates), "no history this week" (avoid_subject + avoid_dates), "can you rebalance my week" (no arguments). If they adjust ("A, but keep Friday free too"), call it again with all their wishes combined.\n' +
    'Homework and next_day_prep are never moved. Not for one specific move to a date the student named (propose_changes).',
  schema: z.object({
    mode: z.enum(['replan', 'catch_up', 'lighten']).default('replan').describe('catch_up = behind / overdue work. lighten = tired or a day is too much. replan = anything else (default)'),
    avoid_subject: z.string().min(1).max(60).optional().describe('replan only: subject the student does not want to study on avoid_dates'),
    avoid_dates: z.array(isoDateArg).max(31).optional().describe('replan only: dates for avoid_subject. Defaults to today.'),
    keep_free_dates: z.array(isoDateArg).max(31).optional().describe('replan only: dates with no exam prep at all, of any subject'),
    item_ids: z.array(z.number().int()).max(40).optional().describe('catch_up only: restrict to these overdue item ids'),
    date: isoDateArg.optional().describe('lighten only: the day to lighten. Defaults to today.')
  }),
  run: ({ mode = 'replan', avoid_subject, avoid_dates, keep_free_dates, item_ids, date }, ctx) => {
    const given = {
      replan: [avoid_subject && 'avoid_subject', avoid_dates?.length && 'avoid_dates', keep_free_dates?.length && 'keep_free_dates'],
      catch_up: [item_ids?.length && 'item_ids'],
      lighten: [date && 'date']
    }
    for (const owner of ['replan', 'catch_up', 'lighten'] as const) {
      const wrong = given[owner].filter(Boolean)
      if (owner !== mode && wrong.length) {
        return fail('invalid_arguments', `${wrong.join(', ')} belongs to mode "${owner}" and cannot be used with mode "${mode}". Call find_options again with mode "${owner}" and only its arguments, or drop ${wrong.join(', ')}.`)
      }
    }
    if (mode === 'catch_up') return catchUpOptions(item_ids, ctx)
    if (mode === 'lighten') return lightenDay(date ?? ctx.snapshot.today, ctx)

    const { snapshot, profile } = ctx
    if (avoid_dates?.length && !avoid_subject) return fail('invalid_arguments', 'avoid_dates needs avoid_subject. For days without any study use keep_free_dates.')
    const blocks: Block[] = []
    if (avoid_subject) {
      const subjects = [...new Set(snapshot.items.filter((i) => i.category === 'exam_prep' && i.status === 'pending').map((i) => i.subject))]
      if (!subjects.some((s) => s.toLowerCase() === avoid_subject.trim().toLowerCase())) {
        return fail('unknown_subject', `There is no open exam prep for "${avoid_subject}".`, { subjects_with_exam_prep: subjects })
      }
      blocks.push({ subject: avoid_subject, dates: avoid_dates?.length ? avoid_dates : [snapshot.today] })
    }
    if (keep_free_dates?.length) blocks.push({ dates: keep_free_dates })

    const { baseline, options: found } = solve(snapshot, blocks)
    // A wish is not worth dropping study work for: if it only works by parking something, it does not fit.
    const all = blocks.length ? found.filter((o) => o.unplacedItemIds.length === 0) : found
    if (found.length > 0 && all.length === 0) {
      return ok({ options: [], agenda_check: { status: 'doesnt_fit' }, note: 'This is not possible without dropping study work before a test, so there is nothing to apply. Tell the student kindly and simply, and offer something that does work (start small today, a short session, a break first).' })
    }
    const blockedDates = new Set(blocks.flatMap((b) => b.dates))
    const fixed = snapshot.items
      .filter((i) => i.category !== 'exam_prep' && i.status === 'pending' && blockedDates.has(i.scheduledDate))
      .filter((i) => !avoid_subject || keep_free_dates?.includes(i.scheduledDate) || i.subject.toLowerCase() === avoid_subject.trim().toLowerCase())
      .map((i) => `${day(i.scheduledDate, 'en')}: ${i.subject}, ${i.topicOrSection} (${i.category})`)
    const notMovable = fixed.length ? { stays_because_it_cannot_move: fixed } : {}

    if (all.length === 0) {
      return ok({ options: [], as_planned: impact(baseline), ...notMovable, note: 'No exam prep needs to move for this. Tell the student that in one short sentence; nothing to apply.' })
    }

    // A kid gets one suggestion and at most one alternative.
    const options = all.length > 1 ? [all[0]!, all.at(-1)!] : all
    const locale = profile.locale
    const cards: ReshuffleOption[] = options.map((o) => ({
      id: o.style,
      strategy: 'custom',
      title: { text: headline(o, snapshot, keep_free_dates ?? [], locale, avoid_subject) },
      description: { text: catchOf(o, baseline, snapshot, locale) },
      moves: o.moves,
      unplacedItemIds: o.unplacedItemIds
    }))
    const forModel = (o: ReplanOption, n: number) => ({
      say: `${(cards[n]!.title as { text: string }).text}. ${(cards[n]!.description as { text: string }).text}.`,
      background_only: { days: changedDays(o, snapshot), ...impact(o.metrics) }
    })
    return {
      result: {
        ok: true,
        suggestion: forModel(options[0]!, 0),
        ...(options[1] ? { alternative: forModel(options[1], 1) } : {}),
        ...notMovable,
        note: 'The student is a kid and sees these as cards with a "Yes, let\'s do it" button. Tell them the suggestion in 1-2 short sentences in their own language and everyday words, based on "say". Mention the alternative only if it is clearly useful. Never repeat minutes, counts, lists of moves or anything from background_only. Nothing has changed yet, so never say you moved or updated anything.'
      },
      proposal: {
        intent: 'reshuffle',
        targetMode: 'behind_schedule',
        payload: { reshuffleOptions: cards, targetItemIds: [...new Set(cards.flatMap((o) => o.moves.map((m) => m.itemId)))] }
      }
    }
  }
})
