// Fixed 8-colour palette, one colour per subject name (design-review C11). Shared so the UI colours subjects exactly like the server.
export const SUBJECT_PALETTE = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'] as const

/** Default subjects pre-populated for a new student profile. */
export const DEFAULT_SUBJECTS = [
  'History',
  'Biology',
  'Dutch',
  'Physics',
  'Geography',
  'French',
  'Spanish',
  'Chinese',
  'English',
  'Maths'
] as const

export function colorForSubject(subject: string): string {
  const s = subject.trim().toLowerCase()
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return SUBJECT_PALETTE[h % SUBJECT_PALETTE.length]!
}
