import type { Locale, ProposedChange, ScheduleSnapshot } from '../types/planner'

// Short plain-text sentences describing a change, written by code (not by Gemini) in the student's locale.

const T = {
  en: {
    add: (topic: string, subject: string, date: string) => `Add "${topic}" (${subject}) on ${date}`,
    editItem: (topic: string, what: string) => `Change "${topic}": ${what}`,
    move: (date: string) => `move to ${date}`,
    retitle: (t: string) => `rename to "${t}"`,
    notes: 'update notes',
    addNote: 'add to the note',
    subject: (s: string) => `subject ${s}`,
    kind: (c: string) => `type ${({ homework: 'homework', vocab: 'vocab', exam_prep: 'test prep', revision: 'revision' } as Record<string, string>)[c] ?? c}`,
    exam: (e: string) => `exam ${e}`,
    noExam: 'no exam',
    status: (s: string) => `mark as ${s}`,
    delItem: (topic: string) => `Remove "${topic}"`,
    addExam: (title: string, subject: string, date: string, n: number) => `Add exam "${title}" (${subject}) on ${date} with ${n} study sessions`,
    editExam: (title: string, what: string) => `Change exam "${title}": ${what}`,
    examScope: (title: string, n: number) => `Update topics for "${title}" (${n} to plan)`,
    examDate: (d: string) => `new date ${d}`,
    examTitle: (t: string) => `new title "${t}"`,
    color: 'new color',
    delExam: (title: string) => `Remove exam "${title}" and its unfinished study items`,
    day: (a: string, b: string, what: string) => `${a === b ? a : `${a} to ${b}`}: ${what}`,
    dayType: (t: string) => `set as ${t} day`,
    session: (s: string) => `${({ normal: 'normal', extended: 'extended', max: 'maximum' } as Record<string, string>)[s] ?? s} study session`,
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
    settingMin: (label: string, n: number) => `${label}: ${n} min`,
    oneSubject: (on: boolean) => (on ? 'one subject per day where possible' : 'mixing subjects on a day is fine'),
    settingLabel: {
      homeworkMinutes: 'homework',
      vocabMinutes: 'vocab',
      topicMinutes: 'exam topic',
      revisionMinutes: 'revision',
      schoolSessionMinutes: 'school day session',
      weekendSessionMinutes: 'weekend session',
      extendedSessionMinutes: 'extended session',
      revisionDayMinutes: 'day before exam',
      maxSessionMinutes: 'max session'
    } as Record<string, string>,
    plan: 'Plan with'
  },
  nl: {
    add: (topic: string, subject: string, date: string) => `Voeg "${topic}" (${subject}) toe op ${date}`,
    editItem: (topic: string, what: string) => `Wijzig "${topic}": ${what}`,
    move: (date: string) => `verplaats naar ${date}`,
    retitle: (t: string) => `hernoem naar "${t}"`,
    notes: 'notities bijwerken',
    addNote: 'aan de notitie toevoegen',
    subject: (s: string) => `vak ${s}`,
    kind: (c: string) => `soort ${({ homework: 'huiswerk', vocab: 'woordjes', exam_prep: 'leren voor een toets', revision: 'herhalen' } as Record<string, string>)[c] ?? c}`,
    exam: (e: string) => `toets ${e}`,
    noExam: 'geen toets',
    status: (s: string) => `markeer als ${s}`,
    delItem: (topic: string) => `Verwijder "${topic}"`,
    addExam: (title: string, subject: string, date: string, n: number) => `Voeg toets "${title}" (${subject}) toe op ${date} met ${n} leermomenten`,
    editExam: (title: string, what: string) => `Wijzig toets "${title}": ${what}`,
    examScope: (title: string, n: number) => `Werk onderwerpen voor "${title}" bij (${n} te plannen)`,
    examDate: (d: string) => `nieuwe datum ${d}`,
    examTitle: (t: string) => `nieuwe titel "${t}"`,
    color: 'nieuwe kleur',
    delExam: (title: string) => `Verwijder toets "${title}" en de bijbehorende onafgemaakte taken`,
    day: (a: string, b: string, what: string) => `${a === b ? a : `${a} t/m ${b}`}: ${what}`,
    dayType: (t: string) => `instellen als ${({ school: 'schooldag', weekend: 'weekenddag', vacation: 'vakantiedag', rest: 'rustdag' } as Record<string, string>)[t] ?? t}`,
    session: (s: string) => `${({ normal: 'normale', extended: 'verlengde', max: 'maximale' } as Record<string, string>)[s] ?? s} studiesessie`,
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
    settingMin: (label: string, n: number) => `${label}: ${n} min`,
    oneSubject: (on: boolean) => (on ? 'liefst één vak per dag' : 'vakken mixen op een dag is prima'),
    settingLabel: {
      homeworkMinutes: 'huiswerk',
      vocabMinutes: 'woordjes',
      topicMinutes: 'onderwerp',
      revisionMinutes: 'herhalen',
      schoolSessionMinutes: 'schooldagsessie',
      weekendSessionMinutes: 'weekendsessie',
      extendedSessionMinutes: 'verlengde sessie',
      revisionDayMinutes: 'dag voor toets',
      maxSessionMinutes: 'max sessie'
    } as Record<string, string>,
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
      if (p.addNote !== undefined) parts.push(t.addNote)
      if (p.subject) parts.push(t.subject(p.subject))
      if (p.kind) parts.push(t.kind(p.kind))
      if (p.examId !== undefined) parts.push(p.examId == null ? t.noExam : t.exam(snapshot.exams.find((e) => e.id === p.examId)?.title ?? `#${p.examId}`))
      if (p.status) parts.push(t.status(p.status))
      return t.editItem(cur?.topicOrSection ?? t.unknown, parts.join(', '))
    }
    case 'delete_item':
      return t.delItem(snapshot.items.find((i) => i.id === change.itemId)?.topicOrSection ?? t.unknown)
    case 'add_exam':
      return t.addExam(change.exam.title, change.exam.subject, change.exam.examDate, change.exam.topics.length + 1)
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
    case 'set_exam_scope':
      return t.examScope(snapshot.exams.find((e) => e.id === change.examId)?.title ?? `#${change.examId}`, change.topics.length)
    case 'delete_exam':
      return t.delExam(snapshot.exams.find((e) => e.id === change.examId)?.title ?? `#${change.examId}`)
    case 'set_day': {
      const parts: string[] = []
      if (change.dayType) parts.push(t.dayType(change.dayType))
      if (change.session) parts.push(t.session(change.session))
      if (change.remark) parts.push(change.remark)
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
        if (key === 'oneSubjectPerDay') return [t.oneSubject(value === true)]
        return [t.settingMin(t.settingLabel[key] ?? key, Number(value))]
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
