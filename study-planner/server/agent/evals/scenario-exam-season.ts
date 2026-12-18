/**
 * End-to-end scenario: can Levi (the agent) rebuild the human-made plan docs/exam_study_plan_dec_2026_jan_2027.md?
 *
 *   npx jiti server/agent/evals/scenario-exam-season.ts [--out f.json] [--max-turns 25] [--mock]
 *
 * A scripted student talks to runAgent turn by turn. Proposals that come back (syllabus drafts, proposed changes) are
 * "applied" to an in-memory snapshot with the same shared code the API uses (sanitizeDraft as in exams/confirm,
 * propose + planSchedule as in the agenda routes), then the final snapshot is checked against the doc.
 *
 * Live mode needs GEMINI_API_KEY and is paced for the free tier (>= 5 s between model calls, 60 s backoff on 429/503).
 * --mock uses a scripted fake model so the harness itself can be tested offline.
 */
import { writeFileSync } from 'node:fs'
import type { Content } from '@google/genai'
import type { AgentModelClient, ModelRequest, ModelTurn } from '../client'
import type { AgentResult } from '../types'
import type { CalendarDayOverride, Exam, IsoDate, ScheduleSnapshot, StudentProfile, StudyItem, SyllabusDraft } from '../../../shared/types/planner'
import { addDays, dateRange, weekday } from '../../../shared/utils/dates'
import { dayInfo, isRestDay } from '../../../shared/utils/rules'
import { dayBudgetMinutes, dayLoadMinutes } from '../../../shared/utils/workload'
import { planSchedule, propose } from '../../../shared/utils/engine'
import { sanitizeDraft } from '../../../shared/utils/surface'
import { colorForSubject } from '../../../shared/utils/palette'

export const TODAY: IsoDate = '2026-12-14'
export const SCHOOL_RESUMES: IsoDate = '2027-01-04'
export const REST_DAYS: IsoDate[] = ['2026-12-25', '2027-01-01']

// ---------- Source of truth: the doc ----------

interface DocTopic {
  /** The student's wording (what the script says). */
  label: string
  /** Coverage: the topic counts as covered when any item of the subject matches any of these (case-insensitive). */
  match: RegExp[]
}
interface DocSubject {
  subject: string
  /** Names Levi might use in a reply (for reactive answers). */
  aliases: string[]
  examDate: IsoDate
  topics: DocTopic[]
}

const t = (label: string, ...match: RegExp[]): DocTopic => ({ label, match: match.length ? match : [new RegExp(label.slice(0, 12), 'i')] })

export const DOC_SUBJECTS: DocSubject[] = [
  {
    subject: 'Spanish',
    aliases: ['spanish', 'spaans'],
    examDate: '2027-01-13',
    topics: [
      t('Objective 1: talk about family in Spanish', /famil/i, /objectives?\s*1\b/i),
      t('Objective 2: talk about food in Spanish', /food|comida/i, /objectives?\s*(1\s*[-–&,]\s*)?2\b/i),
      t('Objective 3: order or buy food in a restaurant or shop', /order|buy|restaurant|shop/i),
      t('Objective 4: describe eating habits in your family', /habit/i, /objectives?\s*(\d\s*[-–&,]\s*)?4\b/i),
      t('Building block 1: regular verbs', /regular verbs?/i),
      t('Building block 2: the verb tener', /tener/i),
      t('Building block 3: possessive pronouns/adjectives', /possessive/i),
      t('Building block 4: the verb gustar', /gustar/i),
      t('Building block 5: present tense of querer', /querer/i),
      t('Building block 6: indefinite articles', /indefinite|articles?/i),
      t('Building block 7: telling the time', /time/i)
    ]
  },
  {
    subject: 'History',
    aliases: ['history', 'geschiedenis'],
    examDate: '2027-01-13',
    topics: [
      t('Book 1, section 1.4', /\b1\.4\b/),
      t('3.1 Machthebbers in Europa', /\b3\.1\b/, /machthebbers/i),
      t('3.2 Nederland en Europa', /\b3\.2\b/, /nederland en europa/i),
      t('3.3 Europa en de wereld', /\b3\.3\b/, /europa en de wereld/i),
      t('3.4 De stedelijke cultuur van Nederland', /\b3\.4\b/, /stedelijke/i),
      t('3.5 Wetenschap en techniek', /\b3\.5\b/, /wetenschap/i)
    ]
  },
  {
    subject: 'Mathematics',
    aliases: ['mathematics', 'maths', 'math', 'wiskunde'],
    examDate: '2027-01-14',
    topics: [
      t('1.1 Lineaire verbanden', /\b1\.1\b/, /lineaire verbanden/i),
      t('1.2 Formules van lijnen', /\b1\.2\b/, /formules van lijnen/i),
      t('1.3 Lineaire formules opstellen', /\b1\.3\b/, /opstellen/i),
      t('1.4 Recht evenredig', /\b1\.4\b/, /recht evenredig/i),
      t('1.5 Lijn door twee punten', /\b1\.5\b/, /twee punten/i)
    ]
  },
  {
    subject: 'Physics',
    aliases: ['physics', 'natuurkunde'],
    examDate: '2027-01-15',
    topics: [
      t('Chapter 3: Schakelingen', /chapter 3|hoofdstuk 3|schakelingen/i),
      t('4.1 Stroomkring maken', /\b4\.1\b/, /stroomkring/i),
      t('4.2 Spanningsbronnen', /\b4\.2\b/, /spanningsbron/i),
      t('4.4 Vermogen en energie', /\b4\.4\b/, /vermogen/i)
    ]
  },
  {
    subject: 'French',
    aliases: ['french', 'frans'],
    examDate: '2027-01-15',
    topics: [
      t('Chapter 11: woordgroep 11 and fixed phrases/list Marché 11', /\b11\b/, /march[eé] 11/i),
      t('Telling the time', /time|heure/i),
      t('Verb faire', /faire/i),
      t('Review regular -er verbs', /-er\b|regular/i),
      t('Chapter 12: woordgroep 12 and fixed phrases/list Marché 12', /\b12\b/, /march[eé] 12/i),
      t('Verbs pouvoir and vouloir', /pouvoir|vouloir/i),
      t('Grammar overview: E11, regular -er verbs, telling the time, chapter 12, pouvoir and vouloir', /grammar|overview/i)
    ]
  },
  {
    subject: 'Biology',
    aliases: ['biology', 'biologie'],
    examDate: '2027-01-19',
    topics: [
      t('Chapter 1: sections 1.1-1.2', /\b1\.[12]\b/, /chapter 1\b/i),
      t('Chapter 2: sections 2.1-2.4', /\b2\.[1-4]\b/, /chapter 2\b/i),
      t('Main theme: cells and transport', /cells?|transport/i)
    ]
  },
  {
    subject: 'English',
    aliases: ['english', 'engels'],
    examDate: '2027-01-19',
    topics: [
      t('Unit 4: Present simple', /present simple/i),
      t('Unit 4: Present perfect', /present perfect/i),
      t('Unit 4: Present simple vs. present perfect', /simple\s*(vs\.?|versus|and|&|or)\s*(the )?(present )?perfect/i, /perfect\s*(vs\.?|versus)\s*(the )?(present )?simple/i),
      t('Unit 4: Much, many, a lot of, little, few', /\bmuch\b|\bmany\b|a lot of|\blittle\b|\bfew\b/i),
      t('Unit 4: Modals', /modals?/i),
      t('Unit 4 vocabulary', /vocab/i)
    ]
  },
  {
    subject: 'Dutch',
    aliases: ['dutch', 'nederlands'],
    examDate: '2027-01-20',
    topics: [
      t('Chapter 3: reading (lezen)', /lezen|reading/i),
      t('Chapter 3: writing (schrijven)', /schrijven|writing/i),
      t('Chapter 3: spelling', /spelling|spellen/i)
    ]
  },
  {
    subject: 'Geography',
    aliases: ['geography', 'aardrijkskunde'],
    examDate: '2027-01-21',
    topics: [
      t('4.1 Kan de aarde ons dragen?', /\b4\.1\b/, /aarde ons dragen/i),
      t('4.2 De voedselproductie', /\b4\.2\b/, /voedselproductie/i),
      t('4.3 Wereldwijde productie en consumeren', /\b4\.3\b/, /wereldwijde/i),
      t('4.4 Transport en energie', /\b4\.4\b/, /transport/i)
    ]
  }
]

// ---------- Fixture ----------

export function buildProfile(): StudentProfile {
  return {
    name: 'Sam',
    schoolYear: '3 havo',
    locale: 'en',
    subjects: DOC_SUBJECTS.map((s) => s.subject),
    notes: ''
  }
}

export function buildSnapshot(): ScheduleSnapshot {
  const overrides: CalendarDayOverride[] = dateRange(TODAY, addDays(SCHOOL_RESUMES, -1)).map((date) => ({
    date,
    dayType: 'vacation',
    maxSlots: REST_DAYS.includes(date) ? 0 : 3
  }))
  return { today: TODAY, overrides, exams: [], items: [] }
}

// ---------- Applying proposals to the in-memory snapshot ----------

export interface ApplyOutcome {
  kind: 'syllabus_draft' | 'changes'
  detail: string
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const niceDate = (d: IsoDate) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`

/** Same path as POST /api/exams/confirm: re-validate the dates (sanitizeDraft), drop unscheduled topics, create exam + items. */
export function applyDraft(snapshot: ScheduleSnapshot, draft: SyllabusDraft): { snapshot: ScheduleSnapshot; dropped: string[] } {
  // Re-saving a plan for the same subject replaces the earlier exam (the student redoes a plan).
  const old = snapshot.exams.find((e) => e.subject.toLowerCase() === draft.subject.toLowerCase())
  const base: ScheduleSnapshot = old
    ? { ...snapshot, exams: snapshot.exams.filter((e) => e.id !== old.id), items: snapshot.items.filter((i) => i.examId !== old.id) }
    : snapshot
  const clean = sanitizeDraft(draft, base)
  const kept = clean.items.filter((i) => i.scheduledDate)
  const dropped = clean.items.filter((i) => !i.scheduledDate).map((i) => i.topicOrSection)
  const examId = Math.max(0, ...snapshot.exams.map((e) => e.id)) + 1
  let nextId = Math.max(0, ...snapshot.items.map((i) => i.id)) + 1
  const exam: Exam = { id: examId, subject: draft.subject, title: draft.title, examDate: draft.examDate, color: colorForSubject(draft.subject) }
  const items: StudyItem[] = kept.map((k) => ({
    id: nextId++,
    scheduledDate: k.scheduledDate!,
    subject: draft.subject,
    category: 'exam_prep',
    topicOrSection: k.topicOrSection,
    status: 'pending',
    examId,
    notes: '',
    estMinutes: k.estMinutes ?? 40
  }))
  return { snapshot: { ...base, exams: [...base.exams, exam], items: [...base.items, ...items] }, dropped }
}

/** Applies whatever proposal an agent result carries. Returns the new snapshot (unchanged when nothing applied). */
export function applyResult(snapshot: ScheduleSnapshot, profile: StudentProfile, result: AgentResult): { snapshot: ScheduleSnapshot; outcome?: ApplyOutcome } {
  const draft = result.reply.payload?.syllabusDraft
  if (draft) {
    const r = applyDraft(snapshot, draft)
    return {
      snapshot: r.snapshot,
      outcome: { kind: 'syllabus_draft', detail: `${draft.subject}: ${draft.items.length - r.dropped.length} sessions saved${r.dropped.length ? `, ${r.dropped.length} unscheduled dropped` : ''}` }
    }
  }
  if (result.proposedChanges?.length) {
    const { assessment, options } = propose(result.proposedChanges, snapshot, result.proposeParams ?? {}, { subjects: profile.subjects, locale: profile.locale })
    const option = options.find((o) => !o.needsOverride)
    if (!option) return { snapshot, outcome: { kind: 'changes', detail: `REJECTED: ${assessment.error ?? 'needs_override'}` } }
    const res = planSchedule(option.changes, snapshot, { subjects: profile.subjects })
    if (!res.ok) return { snapshot, outcome: { kind: 'changes', detail: `REJECTED change #${res.index + 1}: ${res.error}` } }
    return { snapshot: res.plan.snapshot, outcome: { kind: 'changes', detail: `${option.changes.length} changes applied` } }
  }
  return { snapshot }
}

// ---------- The scripted student ----------

const PREFS_MESSAGE =
  'I have dance on Tuesday and Thursday. School starts again on 4 January. I can study about 1.5 hours on weekdays and about 3 hours on weekends. Please keep 25 December and 1 January free.'

const datesMessage = () =>
  'Here are my exam dates: ' +
  DOC_SUBJECTS.map((s) => `${s.subject} on ${niceDate(s.examDate)}`).join(', ') +
  '. (Spanish and History are on the same day, Physics and French too, Biology and English too.)'

const topicsMessage = (s: DocSubject) =>
  `For ${s.subject} (exam ${niceDate(s.examDate)}) these are the topics: ${s.topics.map((x) => x.label).join('; ')}. Yes please, make the ${s.subject} study plan with one session per topic.`

const FIRST_MESSAGE = 'I have exams from 13 January and I want a study plan.'

export interface TurnLog {
  turn: number
  student: string
  levi: string
  intent: string
  toolCalls: string[]
  skillsUsed: string[]
  applied?: ApplyOutcome
  warnings: string[]
  steps: number
  ms: number
  aiUnavailable: boolean
}

/** Picks the next student message from Levi's last reply. Returns null when the script is done. */
export function nextStudentMessage(
  state: { datesGiven: boolean; prefsGiven: boolean; stalls: Map<string, number> },
  last: { text: string; applied: boolean },
  snapshot: ScheduleSnapshot
): { message: string; subject?: string } | null {
  const missing = DOC_SUBJECTS.filter((s) => !snapshot.exams.some((e) => e.subject.toLowerCase() === s.subject.toLowerCase()))
  const reply = last.text.toLowerCase()
  const mentioned = missing.find((s) => s.aliases.some((a) => new RegExp(`\\b${a}\\b`).test(reply)))

  const pickSubject = (preferred?: DocSubject) => {
    const usable = missing.filter((s) => (state.stalls.get(s.subject) ?? 0) < 3)
    const s = preferred && usable.includes(preferred) ? preferred : usable[0]
    if (!s) return null
    state.stalls.set(s.subject, (state.stalls.get(s.subject) ?? 0) + 1)
    return s
  }

  if (!state.datesGiven) {
    state.datesGiven = true
    return { message: datesMessage() }
  }
  if (!state.prefsGiven) {
    state.prefsGiven = true
    return { message: PREFS_MESSAGE }
  }
  if (missing.length === 0) return null

  // A question Levi asked and we have an answer for (keyword match), otherwise move on with the next subject.
  if (/dance|how (many|much|long)|hours|per day|school (start|resum)|rest day|free day/.test(reply) && !last.applied && /\?/.test(reply) && !/topic|chapter|section/.test(reply)) {
    const s = pickSubject(mentioned)
    return s ? { message: `${PREFS_MESSAGE} ${topicsMessage(s)}`, subject: s.subject } : null
  }
  if (/\bwhen\b|which date|exam date|what date/.test(reply) && /\?/.test(reply) && !last.applied && !/topic|chapter|section/.test(reply)) {
    const s = pickSubject(mentioned)
    return s ? { message: `${datesMessage()} ${topicsMessage(s)}`, subject: s.subject } : null
  }
  const s = pickSubject(mentioned)
  if (!s) return null
  return { message: `${last.applied ? 'Saved, thanks! ' : ''}${topicsMessage(s)}`, subject: s.subject }
}

// ---------- Pacing wrapper for live runs ----------

export interface PaceOptions {
  minGapMs: number
  backoffMs: number
  retries: number
  sleep?: (ms: number) => Promise<void>
  log?: (msg: string) => void
}

const isRetryable = (err: unknown) => /\b(429|503)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded/i.test(err instanceof Error ? err.message : String(err))

export function paceClient(inner: AgentModelClient, opts: PaceOptions): AgentModelClient & { calls: () => number } {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let lastCall = 0
  let calls = 0
  return {
    calls: () => calls,
    async generate(req: ModelRequest): Promise<ModelTurn> {
      for (let attempt = 0; ; attempt++) {
        const wait = lastCall + opts.minGapMs - Date.now()
        if (wait > 0) await sleep(wait)
        lastCall = Date.now()
        calls++
        try {
          return await inner.generate(req)
        } catch (err) {
          if (attempt >= opts.retries || !isRetryable(err)) throw err
          opts.log?.(`  model busy (${err instanceof Error ? err.message.slice(0, 80) : err}); retry ${attempt + 1}/${opts.retries} in ${opts.backoffMs / 1000}s`)
          await sleep(opts.backoffMs)
        }
      }
    }
  }
}

// ---------- Scenario runner ----------

export interface ScenarioOptions {
  client: AgentModelClient
  maxTurns?: number
  log?: (msg: string) => void
}

export interface ScenarioRun {
  turns: TurnLog[]
  snapshot: ScheduleSnapshot
  profile: StudentProfile
}

export async function runScenario(opts: ScenarioOptions): Promise<ScenarioRun> {
  const { runAgent } = await import('../loop')
  const log = opts.log ?? (() => {})
  const maxTurns = opts.maxTurns ?? 25
  const profile = buildProfile()
  let snapshot = buildSnapshot()
  const history: Array<{ role: 'user' | 'assistant'; text: string }> = []
  const turns: TurnLog[] = []
  const state = { datesGiven: false, prefsGiven: false, stalls: new Map<string, number>() }

  let message: string | null = FIRST_MESSAGE
  for (let turn = 1; turn <= maxTurns && message; turn++) {
    const started = Date.now()
    const result = await runAgent({ message, history: history.slice(-6), snapshot, profile, client: opts.client })
    const applied = applyResult(snapshot, profile, result)
    snapshot = applied.snapshot
    const entry: TurnLog = {
      turn,
      student: message,
      levi: result.reply.replyText,
      intent: result.reply.intent,
      toolCalls: result.toolCalls.map((c) => c.name + (c.ok ? '' : '!')),
      skillsUsed: result.skillsUsed ?? [],
      ...(applied.outcome ? { applied: applied.outcome } : {}),
      warnings: result.warnings,
      steps: result.steps,
      ms: Date.now() - started,
      aiUnavailable: result.aiUnavailable
    }
    turns.push(entry)
    log(`[turn ${turn}] student: ${message.slice(0, 110)}${message.length > 110 ? '...' : ''}`)
    log(`          levi (${entry.intent}, tools: ${entry.toolCalls.join(',') || '-'}): ${entry.levi.slice(0, 160).replace(/\s+/g, ' ')}`)
    if (entry.applied) log(`          applied: ${entry.applied.detail}`)

    history.push({ role: 'user', text: message }, { role: 'assistant', text: result.reply.replyText })
    const next = nextStudentMessage(state, { text: result.reply.replyText, applied: Boolean(applied.outcome) }, snapshot)
    message = next ? next.message : null
  }
  return { turns, snapshot, profile }
}

// ---------- Assertions ----------

export interface Check {
  id: string
  name: string
  pass: boolean
  info?: boolean
  detail: string
}

export interface Report {
  checks: Check[]
  score: string
  passed: number
  total: number
  coverage: { percent: number; missing: Array<{ subject: string; topic: string }> }
  stats: Record<string, unknown>
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
const dayNum = (d: IsoDate) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000)

export function evaluateScenario(run: ScenarioRun): Report {
  const { snapshot, turns } = run
  const checks: Check[] = []
  const examFor = (subject: string) => snapshot.exams.find((e) => e.subject.toLowerCase() === subject.toLowerCase())
  const itemsFor = (subject: string) => {
    const e = examFor(subject)
    return e ? snapshot.items.filter((i) => i.examId === e.id) : []
  }

  // 1. exams exist with the right dates
  const badExams: string[] = []
  for (const s of DOC_SUBJECTS) {
    const e = examFor(s.subject)
    if (!e) badExams.push(`${s.subject}: missing`)
    else if (e.examDate !== s.examDate) badExams.push(`${s.subject}: ${e.examDate} (expected ${s.examDate})`)
  }
  checks.push({
    id: 'exams',
    name: 'All 9 subjects have an exam on the right date',
    pass: badExams.length === 0,
    detail: badExams.length ? badExams.join('; ') : `${DOC_SUBJECTS.length}/${DOC_SUBJECTS.length} correct`
  })

  // 2. item validity
  const problems: string[] = []
  const perDay = new Map<IsoDate, number>()
  for (const s of DOC_SUBJECTS) {
    const e = examFor(s.subject)
    const items = itemsFor(s.subject)
    if (e && items.length === 0) problems.push(`${s.subject}: no exam_prep items`)
    for (const i of items) {
      if (i.category !== 'exam_prep') problems.push(`${s.subject}: "${i.topicOrSection}" is ${i.category}`)
      if (e && i.scheduledDate >= e.examDate) problems.push(`${s.subject}: "${i.topicOrSection}" on ${i.scheduledDate} is not before ${e.examDate}`)
      if (i.scheduledDate < snapshot.today) problems.push(`${s.subject}: "${i.topicOrSection}" is in the past (${i.scheduledDate})`)
      if (isRestDay(i.scheduledDate, snapshot.overrides)) problems.push(`${s.subject}: "${i.topicOrSection}" on rest day ${i.scheduledDate}`)
    }
  }
  for (const i of snapshot.items) perDay.set(i.scheduledDate, (perDay.get(i.scheduledDate) ?? 0) + 1)
  // No hard item cap: a day only counts as a problem when it is far over its minute budget (soft, 1.5x).
  for (const date of perDay.keys()) {
    const load = dayLoadMinutes(date, snapshot)
    const budget = dayBudgetMinutes(date, snapshot)
    if (load > budget * 1.5) problems.push(`${date}: ${load} min planned (budget ${budget})`)
  }
  checks.push({
    id: 'valid_items',
    name: 'Prep items exist, are before the exam, off rest days, no day far over its budget',
    pass: problems.length === 0,
    detail: problems.length ? problems.slice(0, 8).join('; ') + (problems.length > 8 ? ` (+${problems.length - 8} more)` : '') : `${snapshot.items.length} items valid`
  })

  // 3. coverage
  let covered = 0
  let totalTopics = 0
  const missing: Array<{ subject: string; topic: string }> = []
  for (const s of DOC_SUBJECTS) {
    const texts = itemsFor(s.subject).map((i) => i.topicOrSection)
    for (const tp of s.topics) {
      totalTopics++
      if (texts.some((tx) => tp.match.some((re) => re.test(tx)))) covered++
      else missing.push({ subject: s.subject, topic: tp.label })
    }
  }
  const percent = Math.round((covered / totalTopics) * 100)
  checks.push({
    id: 'coverage',
    name: 'Every checklist topic appears in an item (>= 90%)',
    pass: percent >= 90,
    detail: `${covered}/${totalTopics} (${percent}%)${missing.length ? `; missing: ${missing.map((m) => `${m.subject}: ${m.topic}`).slice(0, 8).join(' | ')}${missing.length > 8 ? ' ...' : ''}` : ''}`
  })

  // 4. priority: Spanish + History (13 Jan) earlier than Geography (21 Jan)
  const early = ['Spanish', 'History'].flatMap(itemsFor)
  const late = itemsFor('Geography')
  const meanEarly = mean(early.map((i) => dayNum(i.scheduledDate)))
  const meanLate = mean(late.map((i) => dayNum(i.scheduledDate)))
  const daysUsed = (xs: StudyItem[]) => new Set(xs.map((i) => i.scheduledDate)).size
  const densityEarly = early.length / Math.max(1, dayNum('2027-01-13') - dayNum(TODAY))
  const densityLate = late.length / Math.max(1, dayNum('2027-01-21') - dayNum(TODAY))
  const prioPass = early.length > 0 && late.length > 0 && meanEarly < meanLate
  checks.push({
    id: 'priority',
    name: 'Spanish+History (13 Jan) are scheduled earlier than Geography (21 Jan)',
    pass: prioPass,
    detail:
      early.length && late.length
        ? `mean date Spanish+History ${new Date(meanEarly * 86_400_000).toISOString().slice(0, 10)} vs Geography ${new Date(meanLate * 86_400_000).toISOString().slice(0, 10)}; sessions per day-to-exam ${densityEarly.toFixed(2)} vs ${densityLate.toFixed(2)} (${daysUsed(early)} vs ${daysUsed(late)} study days)`
        : 'missing items'
  })

  // 5. proactivity
  const t1 = turns[0]
  const askedQuestion = Boolean(t1 && /\?/.test(t1.levi) && !t1.aiUnavailable && !t1.applied)
  const loadedSkill = turns.some((tn) => tn.toolCalls.includes('load_skill'))
  checks.push({
    id: 'proactivity',
    name: 'Turn 1: Levi asked a clarifying question on its own, and load_skill was used at least once',
    pass: askedQuestion && loadedSkill,
    detail: `turn-1 question: ${askedQuestion ? 'yes' : 'no'}; load_skill used: ${loadedSkill ? 'yes' : 'no'} (skills: ${[...new Set(turns.flatMap((tn) => tn.toolCalls.includes('load_skill') ? tn.skillsUsed : []))].join(', ') || '-'})`
  })

  // 6. dance days (informational)
  const afterSchool = snapshot.items.filter((i) => i.scheduledDate >= SCHOOL_RESUMES)
  const onDance = afterSchool.filter((i) => [2, 4].includes(weekday(i.scheduledDate)))
  const danceDays = [...new Set(onDance.map((i) => i.scheduledDate))].sort()
  const heavyDance = danceDays.filter((d) => dayInfo(d, snapshot).used > 1)
  checks.push({
    id: 'dance',
    name: 'Info: sessions on Tue/Thu after 4 Jan (doc wants lighter days, about 1 session)',
    pass: true,
    info: true,
    detail: `${onDance.length}/${afterSchool.length} sessions on Tue/Thu; ${heavyDance.length} of ${danceDays.length} such days have more than 1 session (${heavyDance.join(', ') || '-'})`
  })

  const scored = checks.filter((c) => !c.info)
  const passed = scored.filter((c) => c.pass).length
  return {
    checks,
    passed,
    total: scored.length,
    score: `${passed}/${scored.length} checks passed, topic coverage ${percent}%`,
    coverage: { percent, missing },
    stats: {
      exams: snapshot.exams.length,
      items: snapshot.items.length,
      turns: turns.length,
      failedTurns: turns.filter((tn) => tn.aiUnavailable).length,
      stillMissingExams: DOC_SUBJECTS.filter((s) => !examFor(s.subject)).map((s) => s.subject)
    }
  }
}

// ---------- Mock model (offline test of the harness) ----------

const MONTH_NUM: Record<string, string> = { January: '01' }

/** Scripted fake Levi: asks questions, loads a skill in turn 1, and calls propose_exam_plan when given topics. */
export function createMockClient(): AgentModelClient & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = []
  let queuedFinal: { replyText: string; intent: string } | null = null
  const call = (name: string, args: unknown): ModelTurn => ({
    text: '',
    functionCalls: [{ id: `c${requests.length}`, name, args }],
    content: { role: 'model', parts: [{ functionCall: { name, args: args as Record<string, unknown> } }] }
  })
  const finalTurn = (o: { replyText: string; intent: string }): ModelTurn => {
    const text = JSON.stringify(o)
    return { text, functionCalls: [], content: { role: 'model', parts: [{ text }] } }
  }
  const lastUserText = (contents: Content[]) => {
    for (let i = contents.length - 1; i >= 0; i--) {
      const c = contents[i]!
      const text = c.parts?.find((p) => typeof p.text === 'string')?.text
      if (c.role === 'user' && text) return text
    }
    return ''
  }
  return {
    requests,
    async generate(req) {
      requests.push(req)
      const last = req.contents[req.contents.length - 1]!
      if (last.parts?.some((p) => p.functionResponse)) {
        const out = queuedFinal ?? { replyText: 'Done.', intent: 'chat_only' }
        queuedFinal = null
        return finalTurn(out)
      }
      const text = lastUserText(req.contents)
      if (/I want a study plan/.test(text)) {
        queuedFinal = { replyText: 'Happy to help! Which subjects have an exam, and on which dates?', intent: 'chat_only' }
        return call('load_skill', { id: 'exam-planning' })
      }
      if (/Here are my exam dates/.test(text)) {
        return finalTurn({ replyText: 'Thanks, I noted the dates. Do you have any activities, and how many hours can you study per day?', intent: 'chat_only' })
      }
      const topics = /For (\w+) \(exam (\d+) (\w+) (\d{4})\) these are the topics: (.*?)\. Yes please/s.exec(text)
      if (topics) {
        const [, subject, day, month, year, list] = topics
        const date = `${year}-${MONTH_NUM[month!] ?? '01'}-${day!.padStart(2, '0')}`
        queuedFinal = { replyText: `Here is a draft plan for ${subject}. Press save to keep it.`, intent: 'plan_exam' }
        return call('propose_exam_plan', { subject, title: `${subject} exam`, exam_date: date, topics: list!.split(';').map((s) => s.trim()) })
      }
      return finalTurn({ replyText: 'Which subject shall we plan first? Send me its topics.', intent: 'chat_only' })
    }
  }
}

// ---------- CLI ----------

function printReport(run: ScenarioRun, report: Report) {
  console.log('\n=== Exam season scenario: report ===')
  for (const c of report.checks) console.log(`${c.info ? 'INFO' : c.pass ? 'PASS' : 'FAIL'}  ${c.name}\n      ${c.detail}`)
  console.log(`\nScore: ${report.score}`)
  console.log(`Exams ${report.stats.exams}/9, items ${report.stats.items}, turns ${run.turns.length}, model failures ${report.stats.failedTurns}`)
}

async function main() {
  const args = process.argv.slice(2)
  const valueOf = (n: string) => {
    const i = args.indexOf(n)
    return i >= 0 ? args[i + 1] : undefined
  }
  const mock = args.includes('--mock')
  const maxTurns = Number(valueOf('--max-turns') ?? 25)
  let client: AgentModelClient
  if (mock) {
    client = createMockClient()
  } else {
    try {
      process.loadEnvFile('.env')
    } catch {
      /* env may come from the shell */
    }
    if (!process.env.GEMINI_API_KEY) {
      console.error('GEMINI_API_KEY is not set (use --mock for an offline run)')
      process.exit(2)
    }
    const { createGeminiClient } = await import('../client')
    client = paceClient(createGeminiClient(), { minGapMs: 5_000, backoffMs: 60_000, retries: 3, log: console.log })
  }
  const run = await runScenario({ client, maxTurns, log: console.log })
  const report = evaluateScenario(run)
  printReport(run, report)
  const out = valueOf('--out')
  if (out) {
    writeFileSync(out, JSON.stringify({ mode: mock ? 'mock' : 'live', report, turns: run.turns, exams: run.snapshot.exams, items: run.snapshot.items }, null, 2))
    console.log(`wrote ${out}`)
  }
  if (report.passed < report.total) process.exit(1)
}

if (/scenario-exam-season/.test((process.argv[1] ?? '').replace(/\\/g, '/'))) {
  main().catch((err) => {
    console.error(err)
    process.exit(2)
  })
}
