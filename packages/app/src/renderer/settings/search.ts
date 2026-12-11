// Settings' search: the words typed, and what of a section they find.
import type { SectionInfo, SettingInfo } from '@superegotools/protocol'

/** A query's words, lower-cased: none for a blank one. */
export const searchWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean)

/** Settings with no row of their own in Settings (drawn by their section's component, or not at all). */
const ROWLESS = new Set<SettingInfo['type']>(['pins', 'ids', 'models'])

const has = (words: string[], ...texts: (string | undefined)[]) => {
  const text = texts.filter(Boolean).join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

/** The last answer for each section, so a section found again is the same object (and Section isn't drawn again). */
const found = new WeakMap<SectionInfo, { key: string; result: SectionInfo | undefined }>()

/**
 * What of `section` (on the page `page`) `words` find: all of it, found by its title, description or id (or its
 * page's name); else the settings found by their title, description or key (or with the section's title), without
 * its component; else nothing.
 */
export function searchSection(section: SectionInfo, words: string[], page: string): SectionInfo | undefined {
  const key = `${page}\u0000${words.join(' ')}`
  const kept = found.get(section)
  if (kept?.key === key) return kept.result
  let result: SectionInfo | undefined
  if (has(words, section.title, section.description, section.id, page)) result = section
  else {
    const settings = section.settings.filter((s) => !s.hidden && !ROWLESS.has(s.type) && has(words, section.title, s.title, s.description, s.key))
    if (settings.length) {
      const { ui: _ui, value: _value, data: _data, ...rest } = section
      result = { ...rest, settings }
    }
  }
  found.set(section, { key, result })
  return result
}
