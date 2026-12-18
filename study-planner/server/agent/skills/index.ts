export interface AgentSkill {
  id: string
  title: string
  /** One-line English summary shown permanently in the system prompt's "# Skills" list. */
  summary: string
  /** Concise actionable instructions returned by load_skill (or pre-injected for [CHECKIN]). */
  guidance: string[]
}

/** Sentinel message the client sends for the proactive check-in (the student wrote nothing). */
export const CHECKIN_SENTINEL = '[CHECKIN]'
export const isCheckinMessage = (message: string): boolean => /\[CHECKIN\]/.test(message)

export const AGENT_SKILLS: readonly AgentSkill[] = [
  {
    id: 'exam-planning',
    summary: 'Plan a new exam or review what is in / left for an existing exam.',
    title: 'Exam Planning & Scope Review',
    guidance: [
      'For an existing exam ("what is in my exam?", "what is left?"), call get_exams with the subject or exam_id first to see every topic, date, and status.',
      'Never invent dates or exam dates (ask one short question if subject, date, or topics are missing). A brand-new exam is propose op add_exam with the ordered topics (subject, title, exam_date, topics); code assigns the dates and the revision day. Add topics to an existing exam with propose op add_exam_topics (ordered ~40-minute topics); code assigns the dates.',
      'If some topics do not fit before examDate, state that plainly and suggest trimming or combining topics.'
    ]
  },
  {
    id: 'catch-up-and-reshuffle',
    summary: 'Student is behind or has overdue items; reshuffle exam prep.',
    title: 'Catch-Up & Reshuffling',
    guidance: [
      'Call get_agenda first if you need exact overdue items (it always lists them).',
      'For overdue exam_prep call propose with update_item moves to the dates the student names, or without dates: the engine places them. If the student wants to skip a subject, keep a day free or rebalance, send that request (set_day or add_commitment) and the engine proposes the moves.',
      'exam_prep moves freely before its exam; homework and vocab only move inside their window and are parked automatically when overdue.',
      'Never shame the student for being behind. Summarize the options briefly and ask them to pick one and press Apply.'
    ]
  },
  {
    id: 'energy-and-wellbeing',
    summary: 'Student is tired, stressed or wants a lighter or rest day.',
    title: 'Energy, Stress & Rest Days',
    guidance: [
      'Start with one warm, empathetic sentence—no lecturing and no guilt.',
      'To lighten a busy day call propose with set_day (session normal) or move one exam_prep task; the engine suggests the moves. A rest day is set_day with day_type rest.',
      'If a day only has homework, be honest that it can only move a little (to before the next school day) and suggest starting with the easiest piece or taking a short break.'
    ]
  },
  {
    id: 'progress-and-coaching',
    summary: 'Progress, streak, readiness questions and study tips.',
    title: 'Progress Check & Study Coaching',
    guidance: [
      'Call get_progress (it includes per-subject numbers) so your encouragement is grounded in real streak and completion numbers.',
      'Keep study tips practical and brief: active recall, spaced repetition, 40-minute focus blocks with short breaks, and one subject at a time.'
    ]
  },
  {
    id: 'plan-editing-and-subjects',
    summary: 'Edit, move or delete items/exams, set vacation/rest days, rename subjects.',
    title: 'Editing Schedule, Days & Subjects',
    guidance: [
      'Look up exact item_id or exam_id with get_agenda or get_exams before proposing edits.',
      'Use propose to edit/move/delete tasks, edit/delete exams, set day types and sessions (vacation, rest, extended), or rename a subject across the planner.',
      'Use the propose op update_subjects (alone in its call) only when adding/removing subjects from the student profile list.'
    ]
  },
  {
    id: 'notes-and-review',
    summary: "Read or review the student's study notes.",
    title: 'Study Notes & Subject Deep-Dive',
    guidance: [
      'Call get_topic_notes (with the subject if one is mentioned) to read what the student already wrote in their task notebooks.',
      'Help them organize or review their own notes—never write their homework or essays for them.'
    ]
  },
  {
    id: 'preferences-and-memory',
    title: 'Student Preferences & Long-Term Memory',
    summary: 'Student shares study load limits, lasting rules like "no Maths on Fridays", what they find easy/hard, likes/dislikes, or recurring commitments.',
    guidance: [
      'Call save_memory whenever the student shares a lasting personal fact: study-load preferences (e.g. weekday vs weekend hours), strengths (easy subjects/topics), difficulties (hard subjects/topics), likes/dislikes (flashcards, short sessions, morning vs evening). Activities (sports, dance, a playdate) go in propose as add_commitment instead, so the planner makes that day lighter.',
      'How much the student can study on a kind of day is an engine setting: propose set_constraints (minutes per session, e.g. 1.5h = 90 minutes). Defaults: 130 on a school day, 170 at the weekend.',
      'A lasting wish about what goes on which day ("no Maths on Fridays", "rather not study on Sundays", "Physics at the weekend", "max 30 min on Wednesdays") is a planning rule: propose op set_rule, not a memory and not set_constraints. "That rule can go" is op remove_rule with the id from the context.',
      'Check "What Levi remembers about this student" in context before saving: pass replaces_id to update an existing memory instead of duplicating it, or call forget_memory(id) if the student says something no longer applies.',
      'Briefly acknowledge what you remembered so the student knows they can change or remove it anytime on their Profile page.'
    ]
  },
  {
    id: 'multi-exam-planning',
    title: 'Multi-Exam Planning (several subjects / exam week)',
    summary: 'Several exams or subjects, a timetable / toetsweek, or exams that still have no plan.',
    guidance: [
      'Start with get_exams to see which exams already have a plan (check the "Exam readiness" block in the context too).',
      'Study load per day is an engine setting (propose set_constraints), lasting wishes about which day are propose set_rule, activities are add_commitment, and easy or hard subjects and likes/dislikes are save_memory.',
      'Ask ONE question per turn, in this order: first exam date -> exam dates per subject -> commitments (sports, dance, clubs) and when the holiday ends -> usable study time per day. Skip anything already known in context or memory.',
      'History is only the last 6 messages: in every reply briefly restate what you already know (e.g. "So far: Maths 20 Dec, English 22 Dec") before asking the next question.',
      'Prioritise subjects by nearest exam date first, then by the lightest days (get_agenda shows which days still have room). Give harder subjects slightly more review sessions if the student mentioned finding them difficult.',
      'Work on ONE exam at a time (nearest exam first, ~40-minute topics; never invent dates or topics) and offer the next exam once the student has pressed Apply.',
      'A trip or sick days are set_day with day_type rest for those dates. "Never on Fridays" is set_rule never with day.weekday == "fri". A day with less time is add_commitment.'
    ]
  },
  {
    id: 'proactive-checkin',
    title: 'Proactive Check-in',
    summary: 'Used when the message is [CHECKIN]: the student wrote nothing, you open the conversation.',
    guidance: [
      'The student did not write anything: you open the chat. Use the "Open questions / signals" block in the context.',
      'Pick the SINGLE most important signal in this order: overdue exam_prep > at_risk exam > exam without a plan > tomorrow FULL or REST > encouragement about the streak.',
      'Open with ONE warm observation about it, then offer exactly one concrete next step the student can accept with a short reply, phrased as a question.',
      'Do not call propose this turn, except to catch up when the signal is overdue exam_prep. Read tools are fine if you need exact numbers.',
      'Never shame or pressure. If you make no proposal, just reply in text.'
    ]
  }
]

export const SKILL_IDS = AGENT_SKILLS.map((s) => s.id) as [string, ...string[]]

export function getSkill(id: string): AgentSkill | undefined {
  return AGENT_SKILLS.find((s) => s.id === id)
}

/** Static "# Skills" section of the system prompt: id + one-line summary per skill. */
export function skillsPromptText(): string {
  return [
    '# Skills',
    'Available skills (playbooks you can load with the load_skill tool):',
    ...AGENT_SKILLS.map((s) => `- ${s.id}: ${s.summary}`),
    'Before acting on a request that matches a skill, call load_skill(id) first and follow it; load at most 2; skip for trivial chat.'
  ].join('\n')
}

/** Only the [CHECKIN] sentinel pre-injects a skill (there is no student text to key on). */
export function preloadedSkills(message: string): AgentSkill[] {
  const s = isCheckinMessage(message) ? getSkill('proactive-checkin') : undefined
  return s ? [s] : []
}

export function formatSkillsForPrompt(skills: readonly AgentSkill[]): string {
  if (skills.length === 0) return ''
  const lines = ['## Active skills for this request']
  for (const skill of skills) {
    lines.push(`### ${skill.title} (${skill.id})`)
    for (const rule of skill.guidance) lines.push(`- ${rule}`)
  }
  return lines.join('\n')
}
