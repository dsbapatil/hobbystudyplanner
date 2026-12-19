// Short codes for the vocab badges in the calendar. The kids' own codes (SP, CH), not ISO ones.
const CODES: Record<string, string> = {
  english: 'EN', engels: 'EN',
  dutch: 'NL', nederlands: 'NL',
  french: 'FR', frans: 'FR',
  spanish: 'SP', spaans: 'SP',
  chinese: 'CH', chinees: 'CH',
  german: 'DE', duits: 'DE'
}

/** "French" -> "FR". An unknown language gets its first two letters. */
export function languageCode(language: string): string {
  const name = language.trim()
  return CODES[name.toLowerCase()] ?? name.slice(0, 2).toUpperCase()
}
