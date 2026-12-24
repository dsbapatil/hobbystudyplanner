/**
 * Clears every piece of per-profile client state (planner useState keys + per-profile localStorage).
 * Lives apart from usePlanner so useApi can call it on a 401 without a circular import.
 * Keep the key list in sync with the useState keys in usePlanner.ts.
 */
const LOCAL_KEYS = ['val.checkinDismissedDate', 'val.madeProgressIds', 'val.lastCheckin', 'val.chatSession']

export function usePlannerReset() {
  const snapshot = useState<unknown>('planner.snapshot', () => null)
  const home = useState<unknown>('planner.home', () => null)
  const screen = useState<unknown>('planner.screen', () => null)
  const openTarget = useState<unknown>('planner.openTarget', () => null)
  const pendingDraft = useState<unknown>('planner.pendingDraft', () => null)
  const streak = useState<number>('planner.streak', () => 0)
  const profile = useState<unknown>('planner.profile', () => null)
  const today = useState<string>('planner.today', () => '')
  const status = useState<string>('planner.status', () => 'idle')
  const loadError = useState<string>('planner.error', () => '')
  const toast = useState<unknown>('planner.toast', () => null)
  const assistantOpen = useState<boolean>('planner.assistantOpen', () => false)
  const checkinDismissedDate = useState<string>('planner.checkinDismissed', () => '')
  const chatLog = useState<unknown[]>('planner.chatLog', () => [])
  const chatSessionId = useState<string | null>('planner.chatSessionId', () => null)
  const checkinReply = useState<unknown>('planner.checkinReply', () => null)
  const checkinInFlight = useState<boolean>('planner.checkinInFlight', () => false)
  const checkinDay = useState<string>('planner.checkinDay', () => '')
  const chatEpoch = useState<number>('planner.chatEpoch', () => 0)
  const madeProgressIds = useState<number[]>('planner.madeProgressIds', () => [])
  const activeProposal = useState<unknown>('planner.activeProposal', () => null)
  const chatProposal = useState<unknown>('planner.chatProposal', () => null)
  const handBusy = useState<boolean>('planner.handBusy', () => false)

  return function resetPlannerState() {
    // Bump first so in-flight chat / check-in replies from the old profile are dropped.
    chatEpoch.value++
    snapshot.value = null
    home.value = null
    screen.value = null
    openTarget.value = null
    pendingDraft.value = null
    streak.value = 0
    profile.value = null
    today.value = ''
    status.value = 'idle'
    loadError.value = ''
    toast.value = null
    assistantOpen.value = false
    checkinDismissedDate.value = ''
    chatLog.value = []
    chatSessionId.value = null
    checkinReply.value = null
    checkinInFlight.value = false
    checkinDay.value = ''
    madeProgressIds.value = []
    activeProposal.value = null
    chatProposal.value = null
    handBusy.value = false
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
