/**
 * Clears every piece of per-profile client state (planner useState keys + per-profile localStorage).
 * Lives apart from usePlanner so useApi can call it on a 401 without a circular import.
 * Keep the key list in sync with the useState keys in usePlanner.ts.
 */
const LOCAL_KEYS = ['val.checkinDismissedDate', 'val.madeProgressIds', 'val.lastCheckin']

export function usePlannerReset() {
  const snapshot = useState<unknown>('planner.snapshot', () => null)
  const surface = useState<unknown>('planner.surface', () => null)
  const streak = useState<number>('planner.streak', () => 0)
  const profile = useState<unknown>('planner.profile', () => null)
  const today = useState<string>('planner.today', () => '')
  const status = useState<string>('planner.status', () => 'idle')
  const loadError = useState<string>('planner.error', () => '')
  const toast = useState<unknown>('planner.toast', () => null)
  const assistantOpen = useState<boolean>('planner.assistantOpen', () => false)
  const checkinDismissedDate = useState<string>('planner.checkinDismissed', () => '')
  const chatLog = useState<unknown[]>('planner.chatLog', () => [])
  const checkinReply = useState<unknown>('planner.checkinReply', () => null)
  const checkinInFlight = useState<boolean>('planner.checkinInFlight', () => false)
  const chatEpoch = useState<number>('planner.chatEpoch', () => 0)
  const activeTaskId = useState<number | null>('planner.activeTaskId', () => null)
  const activeBookScope = useState<string>('planner.activeBookScope', () => 'subject')
  const madeProgressIds = useState<number[]>('planner.madeProgressIds', () => [])

  return function resetPlannerState() {
    // Bump first so in-flight chat / check-in replies from the old profile are dropped.
    chatEpoch.value++
    snapshot.value = null
    surface.value = null
    streak.value = 0
    profile.value = null
    today.value = ''
    status.value = 'idle'
    loadError.value = ''
    toast.value = null
    assistantOpen.value = false
    checkinDismissedDate.value = ''
    chatLog.value = []
    checkinReply.value = null
    checkinInFlight.value = false
    activeTaskId.value = null
    activeBookScope.value = 'subject'
    madeProgressIds.value = []
    if (import.meta.client) {
      for (const k of LOCAL_KEYS) {
        try {
          window.localStorage.removeItem(k)
        } catch {
          // ignore storage errors
        }
      }
    }
  }
}
