import type { AgentResult } from '../types'
import { noteToText, serializeNoteBlocks } from '../../../shared/utils/notes'
import { checkProposalRules, guessLanguage } from './checks'
import { loadFixture, type EvalCase } from './fixtures'
import { checkSchedule, hasProposal } from './schedule'
import { claimsDone, claimsNoteSaved, showsInternals } from '../claims'

/** Compares one agent result with the case expectations; returns failures (empty = pass). */
export function evaluate(c: EvalCase, result: AgentResult, snapshot = loadFixture(c.fixture)): string[] {
  const failures: string[] = []
  const e = c.expect
  const called = new Set(result.toolCalls.map((t) => t.name))
  const okCalled = new Set(result.toolCalls.filter((t) => t.ok).map((t) => t.name))

  if (result.aiUnavailable) failures.push('AI unavailable')
  if (e.intent && result.reply.intent !== e.intent) failures.push(`intent ${result.reply.intent} != ${e.intent}`)
  if (e.noProposal && hasProposal(result)) failures.push('unexpected proposal')
  for (const t of e.toolsCalledAll ?? []) if (!called.has(t)) failures.push(`tool not called: ${t}`)
  if (e.toolsCalledAny && !e.toolsCalledAny.some((t) => called.has(t))) failures.push(`none of ${e.toolsCalledAny.join('/')} called`)
  for (const t of e.toolsNotCalled ?? []) if (okCalled.has(t)) failures.push(`tool must not succeed: ${t}`)
  if (e.language) {
    const lang = guessLanguage(result.reply.replyText)
    if (lang !== 'unknown' && lang !== e.language) failures.push(`reply language looks ${lang}, expected ${e.language}`)
  }
  if (e.moveOrAsk) {
    const moved = result.proposedChanges?.some((c) => c.op === 'update_item' && !!c.patch.scheduledDate) ?? false
    const proposed = !!result.proposedItem || !!result.proposedChanges?.length
    const asked = !proposed && result.reply.replyText.includes('?')
    if (!moved && !asked) failures.push('busy day: expected a move_item change or a question, got neither')
  }
  if (e.replyMustMatch && !new RegExp(e.replyMustMatch, 'i').test(result.reply.replyText)) failures.push(`reply should match /${e.replyMustMatch}/`)
  if (e.replyMustNotMatch && new RegExp(e.replyMustNotMatch, 'i').test(result.reply.replyText)) failures.push(`reply must not match /${e.replyMustNotMatch}/`)
  const added = (result.proposedChanges ?? []).flatMap((c) => (c.op === 'update_item' && c.patch.addNote ? [{ itemId: c.itemId, text: c.patch.addNote }] : []))
  const draft = result.noteDraft ? { ...result.noteDraft, text: noteToText(serializeNoteBlocks(result.noteDraft.blocks)) } : undefined
  if (draft) added.push({ itemId: draft.taskId ?? snapshot.items.find((i) => i.topicId != null && i.topicId === draft.topicId)?.id ?? -1, text: draft.text })
  const newNotes = (result.proposedChanges ?? []).flatMap((c) => (c.op === 'add_item' && c.item.notes ? [c.item.notes] : []))
  const content = [result.reply.replyText, ...added.map((a) => a.text), ...newNotes].join('\n')
  for (const re of e.contentMustMatch ?? []) if (!new RegExp(re, 'i').test(content)) failures.push(`content should match /${re}/`)
  if (e.addsNote && !added.some((a) => a.itemId === e.addsNote!.itemId && new RegExp(e.addsNote!.match, 'i').test(a.text))) {
    failures.push(`no text matching /${e.addsNote.match}/ added to the note of task ${e.addsNote.itemId}`)
  }
  for (const [k, v] of Object.entries(e.screen ?? {})) {
    const got = (result.screen as Record<string, unknown> | undefined)?.[k]
    if (got !== v) failures.push(`screen ${k}: ${String(got)} != ${v}`)
  }
  if (e.maxReplyChars && result.reply.replyText.length > e.maxReplyChars) failures.push(`reply is ${result.reply.replyText.length} characters, at most ${e.maxReplyChars}`)
  // The model's own reasoning about the instructions, instead of an answer to the student.
  if (showsInternals(result.reply.replyText)) failures.push('reply shows internal reasoning')
  // Never claim anything is saved (all proposals need a click).
  if (result.noteDraft && !hasProposal(result) ? claimsNoteSaved(result.reply.replyText) : claimsDone(result.reply.replyText)) failures.push('reply claims something was saved')
  failures.push(...checkProposalRules(snapshot, result))
  failures.push(...checkSchedule(result, snapshot, e.schedule))
  return failures
}
