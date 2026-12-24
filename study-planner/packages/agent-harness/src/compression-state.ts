/** What is kept about compressed turns. Lives inside SessionState, so it is saved with every turn. */

export type Verdict = 'not_useful' | 'partial' | 'mostly'

export interface ResultRecord {
  /** Key for read_tool_result. */
  key: string
  tool: string
  verdict: Verdict
  /** The useful part, when the verdict is `partial`. */
  extract?: string
  /** `mostly` only: show the key instead of the full result. */
  pointer?: boolean
}

/** What survives of one compressed turn. The message texts are read from the stored turn when rendered. */
export interface TurnRecord {
  turn: number
  topic: string
  results: ResultRecord[]
}

export interface CompressionState {
  /** Turns before this index are records or part of the summary; the rest is replayed as real messages. */
  compressedThrough: number
  records: TurnRecord[]
  /** Topic label -> what it covers. */
  topics: Record<string, string>
  /** Baselines: compression starts when a threshold is crossed, not while the prompt stays above it. */
  prevFill: number
  prevRawTurns: number
}

export const emptyCompression = (): CompressionState => ({ compressedThrough: 0, records: [], topics: {}, prevFill: 0, prevRawTurns: 0 })
