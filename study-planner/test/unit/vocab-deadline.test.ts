import { describe, expect, it } from 'vitest'
import { vocabDeadline } from '../../shared/utils/rules'
import { exam } from './helpers'

describe('vocabDeadline', () => {
  const exams = [exam({ subject: 'Nederlands', examDate: '2027-01-20' }), exam({ subject: 'French', examDate: '2027-01-15' })]

  it('matches the same language under its English or Dutch name', () => {
    expect(vocabDeadline('Dutch', exams)).toBe('2027-01-20')
    expect(vocabDeadline('Nederlands', exams)).toBe('2027-01-20')
    expect(vocabDeadline('Frans', exams)).toBe('2027-01-15')
  })

  it('returns null for a language without an exam', () => {
    expect(vocabDeadline('Spanish', exams)).toBeNull()
  })
})
