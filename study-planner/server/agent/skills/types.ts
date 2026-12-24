export interface AgentSkill {
  id: string
  /** One line in the system prompt's skill list: when to load it. */
  summary: string
  /** What Levi reads once the skill is active. */
  guidance: readonly string[]
  /** Longer texts Levi opens only when needed, by file name. */
  files?: Record<string, string>
  /** Domain tools that Levi only has while the skill is active. */
  toolNames?: readonly string[]
}
