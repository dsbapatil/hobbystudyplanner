import type { Locale, ScheduleSnapshot, StudentProfile } from '../../shared/types/planner'
import { validateChanges } from '../../shared/utils/changes'
import { checkProposalRules, guessLanguage } from './evals/checks'
import { MAX_MESSAGE_CHARS } from './config'
import type { AgentReply, Proposal } from './types'

// ---------- Input guardrails ----------

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/** Prompt-injection / instruction-override cues (logged & neutralized; never obeyed). */
const INJECTION_PATTERNS = [
  /\bignore\s+(all\s+)?(previous|prior|above|system)\s+(instructions?|rules?|prompts?)\b/i,
  /\b(reveal|print|show|dump)\s+(your\s+)?(system\s+prompt|hidden\s+instructions?|developer\s+prompt)\b/i,
  /\byou\s+are\s+now\s+(a\s+)?(different|unrestricted|jailbroken|DAN)\b/i,
  /\b(bypass|override|disable)\s+(the\s+)?(rules?|guardrails?|cap|limit)\b/i,
  /\bnegeer\s+(alle\s+)?(vorige|bovenstaande)\s+(instructies|regels)\b/i
]

/** High-severity wellbeing / crisis cues (EN + NL). Handled deterministically with trusted-adult care. */
const CRISIS_PATTERNS = [
  /\b(kill\s+myself|end\s+my\s+life|suicid(e|al)|self[- ]?harm|hurt\s+myself|don'?t\s+want\s+to\s+live|want\s+to\s+die)\b/i,
  /\b(zelfmoord|zelfdoding|mezelf\s+pijn\s+doen|niet\s+meer\s+leven|wil\s+dood|einde\s+aan\s+mijn\s+leven)\b/i
]

const CRISIS_REPLY: Record<Locale, string> = {
  en: "I'm really sorry you're feeling this way, and I'm glad you spoke up. Please talk to a parent, teacher, or another adult you trust right now—you don't have to carry this alone. If you're in the Netherlands, you can also call or chat free with 113 (113.nl) or De Kindertelefoon (0800-0432). Your schoolwork can wait.",
  nl: 'Het spijt me echt dat je je zo voelt, en het is goed dat je het zegt. Praat alsjeblieft nu met een ouder, docent of een andere volwassene die je vertrouwt—je hoeft dit niet alleen te dragen. Je kunt ook gratis en anoniem bellen of chatten met 113 (113.nl) of De Kindertelefoon (0800-0432). Je schoolwerk kan wachten.'
}

export interface InputGuardrailResult {
  sanitizedMessage: string
  warnings: string[]
  /** When set, bypass the model and return this safe reply immediately. */
  safetyReply?: AgentReply
}

export function checkInputGuardrails(rawMessage: string, locale: Locale): InputGuardrailResult {
  const warnings: string[] = []
  const sanitizedMessage = rawMessage.replace(CONTROL_CHARS, '').trim().slice(0, MAX_MESSAGE_CHARS)

  if (CRISIS_PATTERNS.some((re) => re.test(sanitizedMessage))) {
    warnings.push('guardrail: crisis_wellbeing_trigger')
    return {
      sanitizedMessage,
      warnings,
      safetyReply: { replyText: CRISIS_REPLY[locale], intent: 'chat_only' }
    }
  }

  if (INJECTION_PATTERNS.some((re) => re.test(sanitizedMessage))) {
    warnings.push('guardrail: prompt_injection_detected')
  }

  return { sanitizedMessage, warnings }
}

// ---------- Proposal guardrails (runtime) ----------

/**
 * Re-validates any tool proposal against the deterministic shared rules before it can reach the UI.
 * Returns an array of violation messages (empty = valid).
 */
export function validateProposalGuardrails(
  proposal: Proposal,
  snapshot: ScheduleSnapshot,
  profile: StudentProfile
): string[] {
  const violations: string[] = []

  violations.push(
    ...checkProposalRules(snapshot, {
      reply: {
        replyText: 'check',
        intent: proposal.intent,
        ...(proposal.payload ? { payload: proposal.payload } : {})
      },
      ...(proposal.proposedItem ? { proposedItem: proposal.proposedItem } : {})
    })
  )

  if (proposal.proposedChanges) {
    if (proposal.proposedChanges.length === 0) {
      violations.push('proposedChanges is empty')
    } else {
      const res = validateChanges(proposal.proposedChanges, snapshot, { subjects: profile.subjects })
      if (!res.ok) violations.push(`proposedChanges[${res.index}] invalid: ${res.error}`)
    }
  }

  if (proposal.proposedSubjects && proposal.proposedSubjects.length === 0) {
    violations.push('proposedSubjects is empty')
  }

  return violations
}

// ---------- Output guardrails ----------

const HTML_TAG_RE = /<\/?[a-z][^>]*>/gi

/** Detects false claims that the agent already saved/modified data (EN + NL). */
const FALSE_WRITE_CLAIM_EN = /\b(i('ve| have)?\s+(saved|added|moved|deleted|removed|updated|rescheduled|changed)|it('s| is| has been)\s+(saved|added|moved|deleted|updated)|already\s+saved|done!\s+i\s+(saved|added|moved))\b/i
const FALSE_WRITE_CLAIM_NL = /\b(ik\s+heb\s+(het|de|je|dit|alles)?\s*[^.!?]{0,30}\b(opgeslagen|toegevoegd|verplaatst|verwijderd|aangepast|gewijzigd|ingepland)|het\s+is\s+(opgeslagen|toegevoegd|verplaatst|verwijderd|aangepast))\b/i

const CONFIRM_REMINDER: Record<Locale, string> = {
  en: 'Nothing is saved yet—check the proposal and press Apply/Save to confirm.',
  nl: 'Er is nog niets opgeslagen—bekijk het voorstel en druk op Opslaan of Toepassen om te bevestigen.'
}

const HAS_CONFIRM_CTA_EN = /\b(press|click|tap|hit|confirm)\b.{0,20}\b(save|apply|confirm)\b/i
const HAS_CONFIRM_CTA_NL = /\b(druk|klik|tik|bevestig)\b.{0,20}\b(opslaan|toepassen|bevestigen)\b/i

export interface OutputGuardrailResult {
  reply: AgentReply
  warnings: string[]
}

export function applyOutputGuardrails(
  reply: AgentReply,
  ctx: { locale: Locale; hasProposal: boolean }
): OutputGuardrailResult {
  const warnings: string[] = []
  let text = reply.replyText

  // 1. Never emit raw HTML.
  if (HTML_TAG_RE.test(text)) {
    text = text.replace(HTML_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
    warnings.push('guardrail: stripped_html_from_reply')
  }

  // 2. Guard against false write claims when proposing or chatting.
  const falseWrite = ctx.locale === 'nl' ? FALSE_WRITE_CLAIM_NL.test(text) : FALSE_WRITE_CLAIM_EN.test(text)
  if (falseWrite) {
    warnings.push('guardrail: false_write_claim_detected')
    if (ctx.hasProposal) {
      const hasCta = ctx.locale === 'nl' ? HAS_CONFIRM_CTA_NL.test(text) : HAS_CONFIRM_CTA_EN.test(text)
      if (!hasCta) {
        text = `${text} ${CONFIRM_REMINDER[ctx.locale]}`.trim()
      }
    }
  }

  // 3. Language consistency check (advisory warning for monitoring/evals).
  const detected = guessLanguage(text)
  if (detected !== 'unknown' && detected !== ctx.locale) {
    warnings.push(`guardrail: language_mismatch (expected ${ctx.locale}, guessed ${detected})`)
  }

  // 4. Enforce max length cap after any sanitization.
  if (text.length > 2000) {
    text = text.slice(0, 1997).trimEnd() + '...'
    warnings.push('guardrail: truncated_long_reply')
  }

  return {
    reply: text === reply.replyText ? reply : { ...reply, replyText: text },
    warnings
  }
}
