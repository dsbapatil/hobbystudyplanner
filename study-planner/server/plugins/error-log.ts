// Logs unexpected Nitro errors that defineApiHandler did not already handle (middleware, SSR, ...).
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('error', (error, ctx) => {
    try {
      const event = ctx?.event as any
      if (event?.context?.errorLogged) return
      const status = (error as { statusCode?: number })?.statusCode ?? 500
      if (status < 500) return
      void logError(
        {
          source: 'api',
          route: event?.path ? String(event.path).split('?')[0] : null,
          method: event?.method ?? null,
          status,
          code: 'unhandled',
          message: error instanceof Error ? error.message : String(error),
          profileId: typeof event?.context?.profileId === 'number' ? event.context.profileId : null
        },
        { event }
      )
    } catch {
      // never break error handling
    }
  })
})
