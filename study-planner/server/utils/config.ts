// Server-only secrets from runtimeConfig, falling back to the plain env names (Vercel + Neon integration).
export function serverConfig() {
  const cfg = useRuntimeConfig()
  return {
    databaseUrl: cfg.databaseUrl || process.env.DATABASE_URL || '',
    geminiApiKey: cfg.geminiApiKey || process.env.GEMINI_API_KEY || '',
    sessionSecret: cfg.sessionSecret || process.env.SESSION_SECRET || '',
    // Plain env only: runtimeConfig would turn a PIN such as 0123 into a number.
    adminPin: (process.env.ADMIN_PIN ?? '').trim()
  }
}
