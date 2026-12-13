import type { IsoDate, UiText } from '#shared/types/planner'

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/

/** Translates UiText ({key, params} or {text}) and formats dates for the current language. */
export function useUiText() {
  const { t, te, locale } = useI18n()
  const today = useState<string>('planner.today', () => '')

  function formatDate(iso: IsoDate, style: 'short' | 'long' = 'short'): string {
    const opts: Intl.DateTimeFormatOptions =
      style === 'long'
        ? { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }
        : { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }
    return new Intl.DateTimeFormat(locale.value, opts).format(new Date(`${iso}T00:00:00Z`))
  }

  /** "Today" / "Tomorrow" (translated) or a long date. */
  function relativeDate(iso: IsoDate): string {
    if (today.value) {
      const diff = Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today.value}T00:00:00Z`)) / 86_400_000)
      if (diff === 0) return t('ui.today')
      if (diff === 1) return t('ui.tomorrow')
      if (diff === -1) return t('ui.yesterday')
    }
    return formatDate(iso, 'long')
  }

  function tt(ui: UiText | null | undefined): string {
    if (!ui) return ''
    if ('text' in ui) return ui.text
    const params: Record<string, string | number> = {}
    for (const [k, v] of Object.entries(ui.params ?? {})) {
      params[k] = typeof v === 'string' && ISO_RE.test(v) ? formatDate(v) : v
    }
    return t(ui.key, params)
  }

  /** Message for an API error code, with a generic fallback. */
  function errorText(code: string, params: Record<string, string | number> = {}): string {
    return te(`error.${code}`) ? t(`error.${code}`, params) : t('error.generic')
  }

  return { tt, formatDate, relativeDate, errorText }
}
