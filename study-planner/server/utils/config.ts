// Server-only secrets from runtimeConfig, falling back to the plain env names (Vercel + Neon integration).
export function serverConfig() {
  const cfg = useRuntimeConfig()
  return {
    databaseUrl: cfg.databaseUrl || process.env.DATABASE_URL || '',
    geminiApiKey: cfg.geminiApiKey || process.env.GEMINI_API_KEY || '',
    appPin: cfg.appPin || process.env.APP_PIN || '',
    sessionSecret: cfg.sessionSecret || process.env.SESSION_SECRET || ''
  }
}
