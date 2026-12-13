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
      'For an existing exam ("what is in my exam?", "what is left?"), call get_exam_scope first to see every topic, date, and status, and optionally show_widget(view:"exams") or show_widget(view:"calendar", exam_id) so the student sees it on screen.',
      'For a NEW exam, if the student mentions a weekday/weekend study load preference or easy/hard subjects, call save_memory first (with default_slots when a general daily load is given) so the plan respects it.',
      'Call propose_exam_plan with ordered ~40-minute topics; never invent dates or exam dates (ask one short question if subject, date, or topics are missing).',
      'If some topics do not fit before examDate, state that plainly and suggest trimming or combining topics.'
    ]
  },
  {
    id: 'catch-up-and-reshuffle',
    summary: 'Student is behind or has overdue items; reshuffle exam prep.',
    title: 'Catch-Up & Reshuffling',
    guidance: [
      'Call get_overdue first if you need exact overdue items.',
      'Only exam_prep can be rescheduled via propose_reshuffle; homework and next_day_prep are fixed and auto-parked when overdue.',
      'Never shame the student for being behind. Summarize the reshuffle options briefly and ask them to pick one and press Apply.'
    ]
  },
  {
    id: 'energy-and-wellbeing',
    summary: 'Student is tired, stressed or wants a lighter or rest day.',
    title: 'Energy, Stress & Rest Days',
    guidance: [
      'Start with one warm, empathetic sentence—no lecturing and no guilt.',
      'To lighten a busy day with exam_prep, call propose_lighten_day(date). If the student wants a light day (1 slot) or streak-safe rest day (0 slots), use propose_changes with set_day.',
      'If a day only has fixed homework, be honest that homework cannot be moved and suggest starting with the easiest piece or taking a short break.'
    ]
  },
  {
    id: 'progress-and-coaching',
    summary: 'Progress, streak, readiness questions and study tips.',
    title: 'Progress Check & Study Coaching',
    guidance: [
      'Call get_progress (and get_subject_details if a specific subject is mentioned) so your encouragement is grounded in real streak and completion numbers.',
      'Keep study tips practical and brief: active recall, spaced repetition, 40-minute focus blocks with short breaks, and one subject at a time.'
    ]
  },
  {
    id: 'plan-editing-and-subjects',
    summary: 'Edit, move or delete items/exams, set vacation/rest days, rename subjects.',
    title: 'Editing Schedule, Days & Subjects',
    guidance: [
      'Look up exact item_id or exam_id with get_schedule, get_exams, or get_subject_details before proposing edits.',
      'Use propose_changes (intent: edit_plan) to edit/move/delete items, edit/delete exams, set day types/capacities (vacation/rest/light days), or rename a subject across the planner.',
      'Use propose_update_subjects only when adding/removing subjects from the student profile list.'
    ]
  },
  {
    id: 'notes-and-review',
    summary: "Read, open or review the student's study notes.",
    title: 'Study Notes & Subject Deep-Dive',
    guidance: [
      'Call get_item_notes or get_subject_details to read what the student already wrote in their task notebooks.',
      'Use show_widget(view:"notes", subject) or show_widget(task_id) when the student wants to open their notes on screen.',
      'Help them organize or review their own notes—never write their homework or essays for them.'
    ]
  },
  {
    id: 'preferences-and-memory',
    title: 'Student Preferences & Long-Term Memory',
    summary: 'Student shares study load limits, what they find easy/hard, likes/dislikes, or recurring commitments.',
    guidance: [
      'Call save_memory whenever the student shares a lasting personal fact: study-load preferences (e.g. weekday vs weekend hours), strengths (easy subjects/topics), difficulties (hard subjects/topics), likes/dislikes (flashcards, short sessions, morning vs evening), or recurring commitments (sports, dance, holiday dates).',
      'When the student mentions a general weekday/weekend/vacation study time limit, convert hours to ~40-minute slots (e.g. 1.5h ≈ 2 slots, 2h ≈ 3 slots, 3h ≈ 4 slots) and pass default_slots in save_memory so future plans and free-slot checks apply it automatically.',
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
      'Whenever the student mentions study load per day (e.g. 1.5h weekdays / 3h weekends), easy or hard subjects, likes/dislikes, or recurring commitments, call save_memory (including default_slots for weekday/weekend load) so it persists across turns and sessions.',
      'Call show_widget(view:"calendar", focus_date:...) when discussing or planning specific dates so the student can see their calendar alongside your reply.',
      'Ask ONE question per turn, in this order: first exam date -> exam dates per subject -> commitments (sports, dance, clubs) and when the holiday ends -> usable study time per day. Skip anything already known in context or memory.',
      'History is only the last 6 messages: in every reply briefly restate what you already know (e.g. "So far: Maths 20 Dec, English 22 Dec") before asking the next question.',
      'Prioritise subjects by nearest exam date first, then by fewest free slots (find_free_slots helps). Give harder subjects slightly more review sessions if the student mentioned finding them difficult.',
      'Propose ONE exam plan at a time with propose_exam_plan (nearest exam first, ~40-minute topics; never invent dates or topics) and offer to do the next exam once the student has pressed Save.',
      'Recurring light days (e.g. every Tue/Thu) can be set for specific dates via propose_changes with set_day (max_slots 1 for light, 0 for rest). Offer to do this for the relevant dates.'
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
      'Do not call propose_* tools this turn, except propose_reshuffle when the signal is overdue exam_prep. Read tools are fine if you need exact numbers.',
      'Never shame or pressure. If you make no proposal, use intent chat_only.'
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
