import type { Locale } from '../../shared/types/planner'

/**
 * Levi only proposes: nothing changes until the student taps Apply. These detect replies that say it already happened.
 */
const DONE_EN = 'saved|added|adjusted|moved|deleted|removed|updated|rescheduled|changed|cleared|shifted|rearranged|taken|put(?!\\s+together)|set(?!\\s+(?:up|aside))'
const DONE_NL = 'opgeslagen|toegevoegd|verplaatst|verwijderd|aangepast|gewijzigd|ingepland|doorgeschoven|verschoven|geschoven|gezet|weggehaald|bijgewerkt|lichter gemaakt|vrijgemaakt'

const PATTERNS = [
  new RegExp(`\\bi(?:['’]ve| have)?\\s+(?:just\\s+|already\\s+)?(?:${DONE_EN})\\b(?!\\s+(?:the\\s+|your\\s+)?(?:options?|suggestions?|ideas?)\\b)`, 'i'),
  new RegExp(`\\bi(?:['’]ve| have)\\b(?![^.!?]*\\b(?:not|nothing)\\b)[^.!?]{0,80}\\band\\s+(?:${DONE_EN})\\b`, 'i'),
  new RegExp(`\\b(?:it(?:['’]s| is| has been)|has been|have been)\\s+(?:${DONE_EN})\\b`, 'i'),
  /\balready\s+saved\b/i,
  new RegExp(`\\b(?:ik heb|heb ik)\\b(?![^.!?]*\\b(?:niets|niks|niet|geen)\\b)[^.!?]{0,80}\\b(?:${DONE_NL})\\b`, 'i'),
  new RegExp(`\\b(?:het|dit|alles) is (?:${DONE_NL})\\b`, 'i')
]

export function claimsDone(text: string): boolean {
  return PATTERNS.some((re) => re.test(text))
}

/** "Saving that now" is only true when the schedule tool succeeded this turn. */
export function claimsSaving(text: string): boolean {
  return /\b(?:i['’]?m\s+)?saving\s+(?:that|it|this)\b|\bik sla\s+(?:het|dit|dat|hem|'m)\s+(?:nu\s+)?op\b/i.test(text)
}

/** After a yes the app saves right after the reply, so "it is done" is too early. */
export function claimsApplied(text: string): boolean {
  return claimsDone(text) || /(?:^|[.!?]\s+)(?:done|all set|klaar|geregeld|gelukt)\b|\ball (?:done|set)\b|\bis geregeld\b/i.test(text)
}

export const SAVING_NOW: Record<Locale, string> = {
  en: 'Saving that now.',
  nl: 'Ik sla het nu op.'
}

export const REWRITE_AS_SAVING =
  'Your message says it is already done. The app only saves it right after your message. Write the message again saying you are saving it now ("Saving that now" / "Ik sla het nu op"). Same language, one short sentence. Reply with the message only.'

export const REWRITE_AS_OFFER =
  'Your message says something was already done. Nothing has happened yet: the student still has to tap the button. Write the message again as an offer ("I can move...", "How about..." / "Ik kan...", "Zal ik..."). Same language, same length. Reply with the message only.'

/** Shown when there is no proposal and the model insists it changed something. */
export const NOTHING_CHANGED: Record<Locale, string> = {
  en: "I haven't changed anything yet. Can you tell me once more what you'd like me to do?",
  nl: 'Ik heb nog niets veranderd. Kun je nog een keer zeggen wat je wilt dat ik doe?'
}
