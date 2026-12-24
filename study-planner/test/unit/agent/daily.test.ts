import { describe, expect, it } from 'vitest'
import { checkinReason, saidRecently } from '../../../server/agent/checkin'
import { CHECKIN_MARKER, runLevi } from '../../../server/agent/levi'
import { failedTools, nothingToReview, reviewPrompt, writeReview, type ReviewData } from '../../../server/agent/review'
import { appHelp } from '../../../server/agent/skills/app-help'
import { redactText } from '../../../server/utils/agent-issues'
import { dutchDay } from '../../../server/utils/daily'
import { exam, item, snap } from '../helpers'
import { mockLlm, textTurn } from './mock-llm'

describe('the day in the Netherlands', () => {
  it('changes at Dutch midnight, in winter and summer', () => {
    expect(dutchDay(new Date('2026-12-23T22:59:00Z'))).toBe('2026-12-23')
    expect(dutchDay(new Date('2026-12-23T23:01:00Z'))).toBe('2026-12-24')
    expect(dutchDay(new Date('2026-07-01T22:01:00Z'))).toBe('2026-07-02')
  })
})

describe('daily check-in: is there something to say?', () => {
  const prep = (p = {}) => item({ kind: 'exam_prep', examId: 1, ...p })

  it('says nothing when all is well, without exams, or for an exam that is over', () => {
    expect(checkinReason(snap())).toBeNull()
    expect(checkinReason(snap({ exams: [exam()], items: [prep()] }))).toBeNull()
    expect(checkinReason(snap({ exams: [exam({ examDate: '2026-12-10' })], items: [prep({ scheduledDate: '2026-12-08' })] }))).toBeNull()
  })

  it('puts work that was not done first, then an exam without topics that is close', () => {
    const behind = snap({ exams: [exam(), exam({ id: 2, subject: 'Biology', examDate: '2026-12-18' })], items: [prep({ scheduledDate: '2026-12-10' })] })
    expect(checkinReason(behind)?.key).toBe('overdue:1')
    expect(checkinReason(snap({ exams: [exam({ id: 2 })] }))?.key).toBe('no_plan:2')
    expect(checkinReason(snap({ exams: [exam({ id: 2, examDate: '2027-03-01' })] }))).toBeNull()
  })

  it('does not repeat the same thing every day', () => {
    const reason = { key: 'overdue:1', about: '' }
    const said = { key: 'overdue:1', saidOn: '2026-12-14' }
    expect(saidRecently(reason, said, '2026-12-16')).toBe(true)
    expect(saidRecently(reason, said, '2026-12-17')).toBe(false)
    expect(saidRecently({ ...reason, key: 'no_plan:2' }, said, '2026-12-15')).toBe(false)
    expect(saidRecently(reason, {}, '2026-12-15')).toBe(false)
  })

  it('tells Levi which one thing to talk about', async () => {
    const { client, requests } = mockLlm([textTurn('Hi! Shall we find a new day for maths?')])
    await runLevi({ message: '[CHECKIN]', checkinAbout: 'maths is late', snapshot: snap(), profile: { name: 'Sam', schoolYear: '', locale: 'en', subjects: [], notes: '' }, client })
    expect(JSON.stringify(requests[0])).toContain('maths is late')
  })
})

describe('app help', () => {
  it('uses the real button texts, in both languages, without placeholders', () => {
    const text = appHelp.guidance.join('\n')
    for (const s of ['"Past exams" (nl "Oude toetsen")', '"Tidy up what I wrote" (nl "Maak mijn aantekening netjes")', '"Change PIN" (nl "Pincode wijzigen")', '"What Levi remembers" (nl "Wat Levi onthoudt")', '"Settings" (nl "Profiel")']) expect(text).toContain(s)
    expect(text).not.toMatch(/\{\w+\}|undefined/)
  })
})

describe('daily review of Levi', () => {
  const failed = [
    { role: 'user', parts: [{ text: 'x' }] },
    { role: 'model', parts: [{ functionCall: { id: '1', name: 'propose', args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { id: '1', name: 'propose', response: { ok: false, error: 'x' } } }] }
  ]
  const data = (p: Partial<ReviewData> = {}): ReviewData => ({
    since: '2026-12-22', until: '2026-12-23', chats: 1, messages: 2, checkins: 1, issueCounts: [], errorCounts: [], issues: [],
    turns: [{ user_text: CHECKIN_MARKER, reply: 'Hi', contents: [] }, { user_text: 'Noor wants maths', reply: 'Sure Noor', contents: failed }], ...p
  })
  const redact = (t: string) => redactText(t, ['Noor'], 2000)

  it('needs no model when nobody chatted and nothing was reported', () => {
    expect(nothingToReview(data({ messages: 0, turns: [] }))).toBe(true)
    expect(nothingToReview(data())).toBe(false)
  })

  it('sends no names, puts failures first and stays within its size', () => {
    const prompt = reviewPrompt(data(), redact)
    expect(prompt).not.toContain('Noor')
    expect(prompt.indexOf('failed tools: propose')).toBeLessThan(prompt.indexOf('(opened the app'))
    const many = Array.from({ length: 500 }, () => ({ user_text: 'q'.repeat(900), reply: 'a'.repeat(900), contents: [] }))
    expect(reviewPrompt(data({ turns: many }), redact).length).toBeLessThanOrEqual(40_100)
    expect(failedTools(data().turns)).toEqual([{ tool: 'propose', count: 1 }])
  })

  it('makes one call and cleans up the answer; without a summary it fails, so it is tried again', async () => {
    const answer = { summary: 'Noor had one problem.', findings: [{ title: 'Plans fail', area: 'planning', times: 'x', example: 'e', suggestion: 's' }, {}], goingWell: ['Friendly', 3] }
    const { client, requests } = mockLlm([textTurn(JSON.stringify(answer))])
    const r = await writeReview(client, data(), redact)
    expect(requests).toHaveLength(1)
    expect(r.summary).toBe('[name] had one problem.')
    expect(r.findings).toEqual([{ title: 'Plans fail', area: 'planning', times: 1, example: 'e', suggestion: 's' }])
    expect(r.goingWell).toEqual(['Friendly'])
    expect(r.stats).toMatchObject({ messages: 2, read: 2 })
    await expect(writeReview(mockLlm([textTurn('{}')]).client, data(), redact)).rejects.toThrow()
  })
})
