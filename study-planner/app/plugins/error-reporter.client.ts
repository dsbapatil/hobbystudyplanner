import { reportClientError } from '~/utils/report-error'

// Reports uncaught browser errors to the developer log.
// Uses Nuxt's hooks and leaves vueApp.config.errorHandler alone: Nuxt removes its own startup handler once the page is up,
// and wrapping it would keep it, so that any later small error replaced the whole app with the error page.
export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('vue:error', (err) => reportClientError('vue', err))
  nuxtApp.hook('app:error', (err) => {
    // "Page not found" and the like are not crashes.
    const status = (err as { statusCode?: number } | null)?.statusCode ?? 500
    if (status >= 500) reportClientError('vue', err)
  })
  window.addEventListener('unhandledrejection', (e) => reportClientError('unhandledrejection', e.reason))
  window.addEventListener('error', (e) => {
    // A harmless browser notice, not an error.
    if (e.message?.startsWith('ResizeObserver loop')) return
    reportClientError('error', e.error ?? e.message)
  })
})
