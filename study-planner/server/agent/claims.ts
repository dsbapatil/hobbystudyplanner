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

/** The model's own reasoning or our instructions, instead of an answer to the student. */
export function showsInternals(text: string): boolean {
  return /\[(?:REVIEW|FINAL STEP|ACTIVE SKILLS|FOR THIS MESSAGE)\]|<\s*\/?\s*runtime\b|\(continue\)/i.test(text)
    || /\bthe (?:student|user)(?:['’]s (?:latest |last )?message| (?:(?:just|has|clearly|only|simply) )*(?:said|says|asked|asks|wants|typed|wrote|is asking))\b/i.test(text)
    || /\bde (?:leerling|student|gebruiker) (?:zegt|zei|vraagt|vroeg|wil|heeft gezegd)\b/i.test(text)
    || /\b(?:the|my) (?:system )?(?:prompt|instructions?) (?:says?|tells?)\b|\byour (?:last answer|message) (?:was not accepted|says something was)/i.test(text)
}

export const REWRITE_FOR_STUDENT =
  'Your message talks about the student or about your instructions. Write only what you want to say to the student, in their language, in one or two short sentences.'

/** "Saving that now" is only true when the schedule tool succeeded this turn. */
export function claimsSaving(text: string): boolean {
  return /\b(?:i['’]?m\s+)?saving\s+(?:that|it|this)\b|\bik sla\s+(?:het|dit|dat|hem|'m)\s+(?:nu\s+)?op\b/i.test(text)
}

/** With a draft in the open note: "I put a draft in your note, press Save" is true; "I've added it, press Save" is not. */
export function claimsNoteSaved(text: string): boolean {
  return claimsDone(text) && !/\b(?:draft|concept)\b/i.test(text)
}

export const DRAFT_READY: Record<Locale, string> = {
  en: "Here's a draft in your note. Happy with it? Press Save. If not, press Undo.",
  nl: 'Er staat een concept in je aantekening. Tevreden? Druk op Opslaan. Zo niet, maak het ongedaan.'
}

/** Points at a card or its Apply button. Only true when there is a card: one made this turn, or one still open. */
export function promisesCard(text: string): boolean {
  return /\b(?:check|see|look at|review|on|bekijk|kijk|zie|op)\b[^.!?]{0,30}\b(?:card|kaart(?:je)?)\b/i.test(text)
    || /\b(?:press|tap|hit|click|druk|tik|klik)\b[^.!?]{0,20}\b(?:apply|toepassen)\b/i.test(text)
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

export const REWRITE_WITHOUT_CARD =
  'Your message points at a card or an Apply button, but there is no card: no proposal was made. Write the message again without them. If something is missing, ask for it in one short question; if it could not be planned, say why in plain words. Same language. Reply with the message only.'

/** Shown when there is no card and the model keeps pointing at one. */
export const NO_CARD: Record<Locale, string> = {
  en: "I couldn't make a plan for that yet. Can you tell me once more what you'd like?",
  nl: 'Ik kon daar nog geen plan voor maken. Kun je nog een keer zeggen wat je wilt?'
}

/** Shown when there is no proposal and the model insists it changed something. */
export const NOTHING_CHANGED: Record<Locale, string> = {
  en: "I haven't changed anything yet. Can you tell me once more what you'd like me to do?",
  nl: 'Ik heb nog niets veranderd. Kun je nog een keer zeggen wat je wilt dat ik doe?'
}
