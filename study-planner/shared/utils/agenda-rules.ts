import { WEEKDAY_KEYS } from '../types/planner'
import type { DayType, IsoDate, ItemCategory, ScheduleSnapshot, WeekdayKey } from '../types/planner'
import { daysBetween, weekday } from './dates'
import { effectiveDayType, examById, isNoStudyDay } from './rules'
import { DEFAULT_ITEM_MINUTES, isRevisionName, taskType, type TaskType } from './workload'

// Agenda rule expressions (spec 6.1.3): `<never | avoid | prefer> : <condition>`.
// Hand-written recursive-descent parser and evaluator. No eval, no Function, no object lookups by user input.
//
//   or      := and ('or' and)*
//   and     := not ('and' not)*
//   not     := 'not' not | compare
//   compare := operand (('==' | '!=' | '<' | '<=' | '>' | '>=') operand)?
//   operand := variable | string | number | '(' or ')'

export type RuleAction = 'never' | 'avoid' | 'prefer'

export interface AgendaRule {
  id: number
  action: RuleAction
  condition: string
  remark: string
}

/** A rule that lives in code (built-in or default): identified by a stable key instead of a DB id. */
export interface KeyedRule {
  key: string
  action: RuleAction
  condition: string
  remark: string
}

export type Rule = AgendaRule | KeyedRule

export interface RuleTask {
  id?: number
  subject: string
  topic: string
  category: ItemCategory
  minutes: number
  date: IsoDate
  examId: number | null
}

export interface RuleContext {
  task: { subject: string; topic: string; type: TaskType; category: ItemCategory; minutes: number; date: IsoDate }
  day: {
    date: IsoDate
    weekday: WeekdayKey
    type: DayType | 'rest'
    minutes: number
    subjects: number
    /** Distinct subjects with pending exam prep on the day, including the task when it is exam prep. Vocab practice does not count. */
    exam_subjects: number
    /** Pending vocab tasks of the task's subject on the day, including the task when it is vocab. */
    vocab_same_subject: number
    days_from_today: number
    /** null when the task has no exam. Every comparison involving null is false (including !=). */
    days_to_exam: number | null
  }
}

type ValueType = 'string' | 'number' | 'boolean'
type CompareOp = '==' | '!=' | '<' | '<=' | '>' | '>='
type Value = string | number | boolean | null

interface VarDef {
  type: 'string' | 'number'
  get: (c: RuleContext) => Value
  /** Allowed literal values (lowercase) when compared with a string literal. */
  values?: readonly string[]
}

const VARIABLES = new Map<string, VarDef>([
  ['task.subject', { type: 'string', get: (c) => c.task.subject }],
  ['task.topic', { type: 'string', get: (c) => c.task.topic }],
  ['task.category', { type: 'string', get: (c) => c.task.category, values: ['homework', 'next_day_prep', 'exam_prep'] }],
  ['task.type', { type: 'string', get: (c) => c.task.type, values: ['vocab', 'revision', 'topic'] }],
  ['task.minutes', { type: 'number', get: (c) => c.task.minutes }],
  ['task.date', { type: 'string', get: (c) => c.task.date }],
  ['day.date', { type: 'string', get: (c) => c.day.date }],
  ['day.weekday', { type: 'string', get: (c) => c.day.weekday, values: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }],
  ['day.type', { type: 'string', get: (c) => c.day.type, values: ['school', 'weekend', 'vacation', 'rest'] }],
  ['day.minutes', { type: 'number', get: (c) => c.day.minutes }],
  ['day.subjects', { type: 'number', get: (c) => c.day.subjects }],
  ['day.exam_subjects', { type: 'number', get: (c) => c.day.exam_subjects }],
  ['day.vocab_same_subject', { type: 'number', get: (c) => c.day.vocab_same_subject }],
  ['day.days_from_today', { type: 'number', get: (c) => c.day.days_from_today }],
  ['day.days_to_exam', { type: 'number', get: (c) => c.day.days_to_exam }]
])

const MAX_LENGTH = 500
const MAX_DEPTH = 20

class ConditionError extends Error {}

function bad(message: string): never {
  throw new ConditionError(message)
}

// ---------- Tokenizer ----------

type Token =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'word'; value: string }
  | { kind: 'op'; value: CompareOp }
  | { kind: 'paren'; value: '(' | ')' }

const KEYWORDS = new Set(['and', 'or', 'not'])

function tokenize(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    const two = src.slice(i, i + 2)
    if (/\s/.test(ch)) {
      i++
    } else if (ch === '(' || ch === ')') {
      out.push({ kind: 'paren', value: ch })
      i++
    } else if (two === '==' || two === '!=' || two === '<=' || two === '>=') {
      if (src[i + 2] === '=') bad(`unknown operator "${two}=": use == or !=`)
      out.push({ kind: 'op', value: two })
      i += 2
    } else if (two === '<>') {
      bad('unknown operator "<>": use !=')
    } else if (ch === '<' || ch === '>') {
      out.push({ kind: 'op', value: ch })
      i++
    } else if (ch === '=') {
      bad('unknown operator "=": use ==')
    } else if (two === '&&' || two === '||' || ch === '!') {
      bad(`unknown operator "${two === '&&' || two === '||' ? two : ch}": use and, or, not`)
    } else if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1)
      if (end < 0) bad('unclosed string: add the closing quote')
      out.push({ kind: 'string', value: src.slice(i + 1, end) })
      i = end + 1
    } else if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^-?\d+(\.\d+)?/.exec(src.slice(i))!
      i += m[0].length
      if (/[A-Za-z_.]/.test(src[i] ?? '')) bad(`invalid number "${m[0]}${src[i]}"`)
      out.push({ kind: 'number', value: Number(m[0]) })
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i))!
      out.push({ kind: 'word', value: m[0] })
      i += m[0].length
    } else if ('+-*/%'.includes(ch)) {
      bad(`unknown operator "${ch}": arithmetic is not supported`)
    } else {
      bad(`unexpected character "${ch}"`)
    }
  }
  return out
}

// ---------- Parser (type-checks while parsing) ----------

type Node =
  | { kind: 'literal'; type: ValueType; value: string | number }
  | { kind: 'var'; type: ValueType; name: string; def: VarDef }
  | { kind: 'compare'; type: 'boolean'; op: CompareOp; left: Node; right: Node }
  | { kind: 'not'; type: 'boolean'; arg: Node }
  | { kind: 'and' | 'or'; type: 'boolean'; args: Node[] }

function describe(n: Node): string {
  if (n.kind === 'var') return `${n.name} (${n.type})`
  if (n.kind === 'literal') return n.type === 'string' ? `"${n.value}" (string)` : `${n.value} (number)`
  return 'a condition (boolean)'
}

function requireBoolean(n: Node, where: string): Node {
  if (n.type !== 'boolean') bad(`${where} must be true/false, got ${describe(n)}: add a comparison, e.g. day.minutes > 60`)
  return n
}

function checkComparison(op: CompareOp, left: Node, right: Node): void {
  if (op === '==' || op === '!=') {
    if (left.type === 'boolean' || right.type === 'boolean') bad(`${op} compares strings or numbers, not conditions`)
    if (left.type !== right.type) bad(`type mismatch: ${describe(left)} ${op} ${describe(right)}`)
    for (const [v, l] of [[left, right], [right, left]] as const) {
      if (v.kind === 'var' && v.def.values && l.kind === 'literal' && !v.def.values.includes(String(l.value).toLowerCase())) {
        bad(`unknown ${v.name} value "${l.value}": use one of ${v.def.values.join(', ')}`)
      }
    }
  } else if (left.type !== 'number' || right.type !== 'number') {
    bad(`${op} only works between numbers: ${describe(left)} ${op} ${describe(right)}`)
  }
}

function parse(src: unknown): Node {
  if (typeof src !== 'string') bad('condition must be a string')
  if (src.length > MAX_LENGTH) bad(`condition is too long (max ${MAX_LENGTH} characters)`)
  const tokens = tokenize(src)
  if (!tokens.length) bad('condition is empty')
  let pos = 0
  let depth = 0

  const isWord = (w: string) => {
    const t = tokens[pos]
    return t?.kind === 'word' && t.value === w
  }
  const enter = () => {
    if (++depth > MAX_DEPTH) bad(`condition is nested too deeply (max ${MAX_DEPTH})`)
  }

  function or(): Node {
    const first = and()
    if (!isWord('or')) return first
    const args = [requireBoolean(first, 'left side of or')]
    while (isWord('or')) {
      pos++
      args.push(requireBoolean(and(), 'right side of or'))
    }
    return { kind: 'or', type: 'boolean', args }
  }

  function and(): Node {
    const first = not()
    if (!isWord('and')) return first
    const args = [requireBoolean(first, 'left side of and')]
    while (isWord('and')) {
      pos++
      args.push(requireBoolean(not(), 'right side of and'))
    }
    return { kind: 'and', type: 'boolean', args }
  }

  function not(): Node {
    if (!isWord('not')) return compare()
    pos++
    enter()
    const arg = requireBoolean(not(), 'operand of not')
    depth--
    return { kind: 'not', type: 'boolean', arg }
  }

  function compare(): Node {
    const left = operand()
    const t = tokens[pos]
    if (t?.kind !== 'op') return left
    pos++
    const right = operand()
    checkComparison(t.value, left, right)
    if (tokens[pos]?.kind === 'op') bad('comparisons cannot be chained: combine them with and')
    return { kind: 'compare', type: 'boolean', op: t.value, left, right }
  }

  function operand(): Node {
    const t = tokens[pos++]
    if (!t) bad('condition ends too early: a value is missing')
    if (t.kind === 'string') return { kind: 'literal', type: 'string', value: t.value }
    if (t.kind === 'number') return { kind: 'literal', type: 'number', value: t.value }
    if (t.kind === 'paren' && t.value === '(') {
      enter()
      const inner = or()
      depth--
      const close = tokens[pos++]
      if (close?.kind !== 'paren' || close.value !== ')') bad('missing closing )')
      return inner
    }
    if (t.kind === 'word') {
      if (KEYWORDS.has(t.value)) bad(`"${t.value}" is in the wrong place: a value is expected`)
      if (KEYWORDS.has(t.value.toLowerCase())) bad(`use lowercase "${t.value.toLowerCase()}"`)
      const def = VARIABLES.get(t.value)
      if (!def) bad(`unknown variable "${t.value}". Variables: ${[...VARIABLES.keys()].join(', ')}. Put text values in quotes`)
      return { kind: 'var', type: def.type, name: t.value, def }
    }
    bad(`unexpected "${t.value}": a value is expected`)
  }

  const root = or()
  const rest = tokens[pos]
  if (rest) {
    if (rest.kind === 'word' && KEYWORDS.has(rest.value.toLowerCase())) bad(`use lowercase "${rest.value.toLowerCase()}"`)
    bad(`unexpected "${rest.value}" after the condition`)
  }
  return requireBoolean(root, 'the condition')
}

// ---------- Evaluator ----------

function evalNode(n: Node, ctx: RuleContext): Value {
  switch (n.kind) {
    case 'literal':
      return n.value
    case 'var':
      return n.def.get(ctx)
    case 'not':
      return !evalNode(n.arg, ctx)
    case 'and':
      return n.args.every((a) => evalNode(a, ctx) === true)
    case 'or':
      return n.args.some((a) => evalNode(a, ctx) === true)
    case 'compare': {
      let l = evalNode(n.left, ctx)
      let r = evalNode(n.right, ctx)
      if (l === null || r === null) return false
      if (typeof l === 'string') l = l.toLowerCase()
      if (typeof r === 'string') r = r.toLowerCase()
      switch (n.op) {
        case '==': return l === r
        case '!=': return l !== r
        case '<': return l < r
        case '<=': return l <= r
        case '>': return l > r
        case '>=': return l >= r
      }
    }
  }
}

export function validateCondition(src: string): { ok: true } | { ok: false; error: string } {
  try {
    parse(src)
    return { ok: true }
  } catch (e) {
    if (e instanceof ConditionError) return { ok: false, error: e.message }
    throw e
  }
}

/**
 * Evaluates a condition. Throws on an invalid condition (check with validateCondition first).
 * A comparison involving null (day.days_to_exam without an exam) is false, also for `!=`.
 * `not` is plain boolean negation, so `not (day.days_to_exam == 1)` is true without an exam.
 */
export function evaluateCondition(src: string, ctx: RuleContext): boolean {
  return evalNode(parse(src), ctx) === true
}

/** Context for one task on one candidate date. Day totals are the pending items on `date` plus this task. */
export function buildContext(task: RuleTask, date: IsoDate, snapshot: ScheduleSnapshot): RuleContext {
  let minutes = task.minutes
  const subjects = new Set([task.subject.trim().toLowerCase()])
  const own = task.subject.trim().toLowerCase()
  const type = taskType(task.topic)
  const examSubjects = new Set(task.category === 'exam_prep' && type !== 'vocab' ? subjects : [])
  let vocabSameSubject = type === 'vocab' ? 1 : 0
  for (const i of snapshot.items) {
    if (i.scheduledDate !== date || i.status !== 'pending') continue
    if (task.id != null && i.id === task.id) continue
    minutes += i.estMinutes ?? DEFAULT_ITEM_MINUTES
    subjects.add(i.subject.trim().toLowerCase())
    if (taskType(i.topicOrSection) === 'vocab') {
      if (i.subject.trim().toLowerCase() === own) vocabSameSubject++
    } else if (i.category === 'exam_prep') examSubjects.add(i.subject.trim().toLowerCase())
  }
  const exam = examById(task.examId, snapshot.exams)
  return {
    task: {
      subject: task.subject,
      topic: isRevisionName(task.topic) ? 'Revision' : task.topic,
      type,
      category: task.category,
      minutes: task.minutes,
      date: task.date
    },
    day: {
      date,
      weekday: WEEKDAY_KEYS[weekday(date)]!,
      type: isNoStudyDay(date, snapshot) ? 'rest' : effectiveDayType(date, snapshot.overrides),
      minutes,
      subjects: subjects.size,
      exam_subjects: examSubjects.size,
      vocab_same_subject: vocabSameSubject,
      days_from_today: daysBetween(snapshot.today, date),
      days_to_exam: exam ? daysBetween(date, exam.examDate) : null
    }
  }
}

export const BUILTIN_RULES: readonly KeyedRule[] = [
  { key: 'no_past', action: 'never', condition: 'day.days_from_today < 0', remark: 'That day has already passed' },
  { key: 'prep_before_exam', action: 'never', condition: 'task.category == "exam_prep" and day.days_to_exam < 1', remark: 'Exam prep has to be done before the exam day' },
  { key: 'homework_fixed', action: 'never', condition: 'task.category == "homework" and day.date != task.date', remark: 'Homework stays on its own day' },
  { key: 'rest_day', action: 'never', condition: 'day.type == "rest" and task.category != "homework"', remark: 'No studying on a rest day' }
]

// The two default rules that are enforced for every student, both soft. How they weigh against the rest of a day
// choice is decided in day-score.ts.

/** Keep a subject's exam prep together. */
export const SAME_SUBJECT_RULE: KeyedRule = { key: 'same_subject_prep', action: 'avoid', condition: 'task.category == "exam_prep" and task.type != "vocab" and day.exam_subjects > 1', remark: 'Rather one subject per day when studying for tests' }

/** Spread one language's vocab practice over the days. */
export const VOCAB_SPREAD_RULE: KeyedRule = { key: 'vocab_spread', action: 'avoid', condition: 'task.type == "vocab" and day.vocab_same_subject > 1', remark: 'Rather one vocab practice per language per day' }

export const DEFAULT_RULES: readonly KeyedRule[] = [
  { key: 'max_minutes_school', action: 'never', condition: 'day.type == "school" and day.minutes > 120', remark: 'At most 2 hours of study on a school day' },
  { key: 'max_minutes_free', action: 'never', condition: 'day.type != "school" and day.minutes > 160', remark: 'At most 2 hours 40 minutes of study on a day off school' },
  SAME_SUBJECT_RULE,
  VOCAB_SPREAD_RULE,
  { key: 'revision_day_before', action: 'prefer', condition: 'task.topic == "Revision" and day.days_to_exam == 1', remark: 'Revision works best the day before the exam' }
]

/**
 * The rules that match this task on this date, grouped by action. Only the given rules are evaluated
 * (pass `[...BUILTIN_RULES, ...studentRules]`). A rule with an invalid condition or action is skipped.
 */
export function evaluateRules<R extends Rule>(
  task: RuleTask,
  date: IsoDate,
  snapshot: ScheduleSnapshot,
  rules: readonly R[]
): { never: R[]; avoid: R[]; prefer: R[] } {
  return matchRules(buildContext(task, date, snapshot), rules)
}

/** Like evaluateRules, for a context that is already built. */
export function matchRules<R extends Rule>(ctx: RuleContext, rules: readonly R[]): { never: R[]; avoid: R[]; prefer: R[] } {
  const out: { never: R[]; avoid: R[]; prefer: R[] } = { never: [], avoid: [], prefer: [] }
  for (const rule of rules) {
    if (rule.action !== 'never' && rule.action !== 'avoid' && rule.action !== 'prefer') continue
    try {
      if (evaluateCondition(rule.condition, ctx)) out[rule.action].push(rule)
    } catch {
      // invalid stored condition: skip
    }
  }
  return out
}
