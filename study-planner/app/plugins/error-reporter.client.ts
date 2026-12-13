// Reports uncaught browser errors to the developer log. Max 5 per page load, deduped.
// Sends only the error message and the route path (never page content or user input).
export default defineNuxtPlugin((nuxtApp) => {
  const seen = new Set<string>()
  let sent = 0

  function report(kind: 'vue' | 'unhandledrejection' | 'error', err: unknown) {
    try {
      const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
      const message = (raw || 'unknown error').slice(0, 300)
      if (sent >= 5 || seen.has(message)) return
      seen.add(message)
      sent++
      void $fetch('/api/errors/client', {
        method: 'POST',
        body: { message, kind, route: window.location.pathname.slice(0, 128) }
      }).catch(() => {})
    } catch {
      // reporting must never throw
    }
  }

  const previous = nuxtApp.vueApp.config.errorHandler
  nuxtApp.vueApp.config.errorHandler = (err, instance, info) => {
    report('vue', err)
    if (previous) previous(err, instance, info)
    else console.error(err)
  }
  window.addEventListener('unhandledrejection', (e) => report('unhandledrejection', e.reason))
})
