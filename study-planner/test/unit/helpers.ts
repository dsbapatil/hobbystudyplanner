import type { CalendarDayOverride, Exam, ScheduleSnapshot, StudyItem, UiText } from '../../shared/types/planner'
import en from '../../i18n/locales/en.json'
import nl from '../../i18n/locales/nl.json'

// 2026-12-14 is a Monday.
export const TODAY = '2026-12-14'

let nextId = 1
export function resetIds() {
  nextId = 1
}

export function item(p: Partial<StudyItem> = {}): StudyItem {
  return {
    id: nextId++,
    scheduledDate: TODAY,
    subject: 'Maths',
    kind: 'homework',
    topicOrSection: 'Ex 1',
    status: 'pending',
    examId: null,
    notes: '',
    estMinutes: 40,
    ...p
  }
}

export function dayOverride(p: Partial<CalendarDayOverride> & { date: string }): CalendarDayOverride {
  return { dayType: 'school', session: 'normal', ...p }
}

export function exam(p: Partial<Exam> = {}): Exam {
  return { id: 1, subject: 'Maths', title: 'Test', examDate: '2026-12-21', color: '#fff', ...p }
}

export function snap(p: Partial<ScheduleSnapshot> = {}): ScheduleSnapshot {
  return { today: TODAY, overrides: [] as CalendarDayOverride[], exams: [], items: [], ...p }
}

function lookup(tree: unknown, key: string): unknown {
  return key.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), tree)
}

export const hasKey = (locale: 'en' | 'nl', key: string) => typeof lookup(locale === 'en' ? en : nl, key) === 'string'

export function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, out))
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    if (typeof o.key === 'string') out.add(o.key)
    Object.values(o).forEach((v) => collectKeys(v, out))
  }
  return out
}

export const keyOf = (t: UiText | null | undefined) => (t && 'key' in t ? t.key : undefined)
