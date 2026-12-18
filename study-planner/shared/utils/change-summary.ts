import type { Locale, ProposedChange, ScheduleSnapshot } from '../types/planner'

// Short plain-text sentences describing a change, written by code (not by Gemini) in the student's locale.

const T = {
  en: {
    add: (topic: string, subject: string, date: string) => `Add "${topic}" (${subject}) on ${date}`,
    editItem: (topic: string, what: string) => `Change "${topic}": ${what}`,
    move: (date: string) => `move to ${date}`,
    retitle: (t: string) => `rename to "${t}"`,
    notes: 'update notes',
    subject: (s: string) => `subject ${s}`,
    category: (c: string) => `type ${({ homework: 'homework', next_day_prep: 'prep for tomorrow', exam_prep: 'test prep' } as Record<string, string>)[c] ?? c}`,
    exam: (e: string) => `exam ${e}`,
    noExam: 'no exam',
    status: (s: string) => `mark as ${s}`,
    delItem: (topic: string) => `Remove "${topic}"`,
    editExam: (title: string, what: string) => `Change exam "${title}": ${what}`,
    examDate: (d: string) => `new date ${d}`,
    examTitle: (t: string) => `new title "${t}"`,
    color: 'new color',
    delExam: (title: string) => `Remove exam "${title}" and its unfinished study items`,
    day: (a: string, b: string, what: string) => `${a === b ? a : `${a} to ${b}`}: ${what}`,
    dayType: (t: string) => `set as ${t} day`,
    slots: (n: number) => `${n} study session${n === 1 ? '' : 's'} max`,
    rename: (a: string, b: string) => `Rename subject ${a} to ${b}`,
    addCommitment: (n: string, when: string) => `Remember ${n} ${when}, so that day is lighter`,
    delCommitment: (n: string) => `Remove ${n} from your week`,
    every: (d: string) => `every ${d}`,
    on: (d: string) => `on ${d}`,
    roomMove: (topic: string, day: string) => `Move "${topic}" to ${day} to make room`,
    unknown: 'item',
    addRule: (remark: string) => `New planning rule: ${remark}`,
    delRule: (remark: string) => `Remove the planning rule: ${remark}`,
    someRule: 'one of your planning rules',
    perDay: (when: string, n: number) => (n === 0 ? `no studying ${when}` : `about ${n * 40} minutes of studying ${when}`),
    revisionLength: (n: number) => `revision before a test takes about ${n} minutes`,
    oneSubject: (on: boolean) => (on ? 'one subject per day where possible' : 'mixing subjects on a day is fine'),
    when: { school: 'on school days', weekend: 'in the weekend', vacation: 'in the holidays', mon: 'on Mondays', tue: 'on Tuesdays', wed: 'on Wednesdays', thu: 'on Thursdays', fri: 'on Fridays', sat: 'on Saturdays', sun: 'on Sundays' },
    plan: 'Plan with'
  },
  nl: {
    add: (topic: string, subject: string, date: string) => `Voeg "${topic}" (${subject}) toe op ${date}`,
    editItem: (topic: string, what: string) => `Wijzig "${topic}": ${what}`,
    move: (date: string) => `verplaats naar ${date}`,
    retitle: (t: string) => `hernoem naar "${t}"`,
    notes: 'notities bijwerken',
    subject: (s: string) => `vak ${s}`,
    category: (c: string) => `soort ${({ homework: 'huiswerk', next_day_prep: 'voorbereiden voor morgen', exam_prep: 'leren voor een toets' } as Record<string, string>)[c] ?? c}`,
    exam: (e: string) => `toets ${e}`,
    noExam: 'geen toets',
    status: (s: string) => `markeer als ${s}`,
    delItem: (topic: string) => `Verwijder "${topic}"`,
    editExam: (title: string, what: string) => `Wijzig toets "${title}": ${what}`,
    examDate: (d: string) => `nieuwe datum ${d}`,
    examTitle: (t: string) => `nieuwe titel "${t}"`,
    color: 'nieuwe kleur',
    delExam: (title: string) => `Verwijder toets "${title}" en de bijbehorende onafgemaakte taken`,
    day: (a: string, b: string, what: string) => `${a === b ? a : `${a} t/m ${b}`}: ${what}`,
    dayType: (t: string) => `instellen als ${({ school: 'schooldag', weekend: 'weekenddag', vacation: 'vakantiedag' } as Record<string, string>)[t] ?? t}`,
    slots: (n: number) => `maximaal ${n} studiesessie${n === 1 ? '' : 's'}`,
    rename: (a: string, b: string) => `Hernoem vak ${a} naar ${b}`,
    addCommitment: (n: string, when: string) => `${n} onthouden (${when}), dan is die dag lichter`,
    delCommitment: (n: string) => `${n} uit je week halen`,
    every: (d: string) => `elke ${d}`,
    on: (d: string) => `op ${d}`,
    roomMove: (topic: string, day: string) => `Verplaats "${topic}" naar ${day} om ruimte te maken`,
    unknown: 'taak',
    addRule: (remark: string) => `Nieuwe planregel: ${remark}`,
    delRule: (remark: string) => `Planregel weghalen: ${remark}`,
    someRule: 'een van je planregels',
    perDay: (when: string, n: number) => (n === 0 ? `niet leren ${when}` : `ongeveer ${n * 40} minuten leren ${when}`),
    revisionLength: (n: number) => `herhalen voor een toets duurt ongeveer ${n} minuten`,
    oneSubject: (on: boolean) => (on ? 'liefst één vak per dag' : 'vakken mixen op een dag is prima'),
    when: { school: 'op schooldagen', weekend: 'in het weekend', vacation: 'in de vakantie', mon: 'op maandag', tue: 'op dinsdag', wed: 'op woensdag', thu: 'op donderdag', fri: 'op vrijdag', sat: 'op zaterdag', sun: 'op zondag' },
    plan: 'Plannen met'
  }
} as const

/** Summary for a move that clears a day for something new (plain words, no minutes). */
export function summarizeMoveForRoom(topic: string, date: string, locale: Locale): string {
  const day = new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
  return T[locale].roomMove(topic, day)
}

type Body = DistributiveOmit<ProposedChange, 'summary'>
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never

/** Summary sentence for a change, described against the snapshot it is applied to. */
export function summarizeChange(change: Body, snapshot: ScheduleSnapshot, locale: Locale): string {
  const t = T[locale]
  switch (change.op) {
    case 'add_item':
      return t.add(change.item.topicOrSection, change.item.subject, change.item.date)
    case 'update_item': {
      const cur = snapshot.items.find((i) => i.id === change.itemId)
      const p = change.patch
      const parts: string[] = []
      if (p.scheduledDate) parts.push(t.move(p.scheduledDate))
      if (p.topicOrSection) parts.push(t.retitle(p.topicOrSection))
      if (p.notes !== undefined) parts.push(t.notes)
      if (p.subject) parts.push(t.subject(p.subject))
      if (p.category) parts.push(t.category(p.category))
      if (p.examId !== undefined) parts.push(p.examId == null ? t.noExam : t.exam(snapshot.exams.find((e) => e.id === p.examId)?.title ?? `#${p.examId}`))
      if (p.status) parts.push(t.status(p.status))
      return t.editItem(cur?.topicOrSection ?? t.unknown, parts.join(', '))
    }
    case 'delete_item':
      return t.delItem(snapshot.items.find((i) => i.id === change.itemId)?.topicOrSection ?? t.unknown)
    case 'update_exam': {
      const cur = snapshot.exams.find((e) => e.id === change.examId)
      const p = change.patch
      const parts: string[] = []
      if (p.examDate) parts.push(t.examDate(p.examDate))
      if (p.title) parts.push(t.examTitle(p.title))
      if (p.subject) parts.push(t.subject(p.subject))
      if (p.color) parts.push(t.color)
      return t.editExam(cur?.title ?? `#${change.examId}`, parts.join(', '))
    }
    case 'delete_exam':
      return t.delExam(snapshot.exams.find((e) => e.id === change.examId)?.title ?? `#${change.examId}`)
    case 'set_day': {
      const parts: string[] = []
      if (change.dayType) parts.push(t.dayType(change.dayType))
      if (change.maxSlots !== undefined) parts.push(t.slots(change.maxSlots))
      return t.day(change.startDate, change.endDate, parts.join(', '))
    }
    case 'rename_subject':
      return t.rename(change.from, change.to)
    case 'add_commitment': {
      const c = change.commitment
      const fmt = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { ...opts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
      // 2026-01-04 is a Sunday, so day 4 + weekday gives a date with that weekday.
      const when = c.weekday != null ? t.every(fmt(`2026-01-${String(4 + c.weekday).padStart(2, '0')}`, { weekday: 'long' })) : t.on(fmt(c.date!, { weekday: 'long', day: 'numeric', month: 'short' }))
      return t.addCommitment(c.name, when)
    }
    case 'set_constraints': {
      const parts = Object.entries(change.constraints).flatMap(([key, value]) => {
        if (value === undefined) return []
        if (key === 'revisionMinutes') return [t.revisionLength(value)]
        if (key === 'oneSubjectPerDay') return [t.oneSubject(value === 1)]
        return [t.perDay(t.when[key as keyof typeof t.when], value)]
      })
      return `${t.plan}: ${parts.join(', ')}`
    }
    case 'set_rule':
      return t.addRule(change.remark)
    case 'remove_rule':
      return t.delRule(snapshot.rules?.find((r) => r.id === change.ruleId)?.remark || t.someRule)
    case 'delete_commitment':
      return t.delCommitment(snapshot.commitments?.find((c) => c.id === change.commitmentId)?.name ?? t.unknown)
  }
}
