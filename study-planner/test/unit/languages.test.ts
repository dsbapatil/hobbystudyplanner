import { describe, expect, it } from 'vitest'
import { languageCode } from '../../shared/utils/languages'

describe('languageCode', () => {
  it('uses the codes the kids know, for English and Dutch names', () => {
    expect(['English', 'Dutch', 'French', 'Spanish', 'Chinese'].map(languageCode)).toEqual(['EN', 'NL', 'FR', 'SP', 'CH'])
    expect(languageCode(' frans ')).toBe('FR')
  })
  it('falls back to the first two letters', () => {
    expect(languageCode('Italian')).toBe('IT')
  })
})
