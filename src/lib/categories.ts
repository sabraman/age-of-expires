// ------- Categories -------
//
// Categories are not a separate entity. They are derived from the entries, so
// typing a new one in the combobox is enough to create it: the next render
// includes it in the suggestion list. Comparisons are case- and ё-insensitive
// so "Молочное" and "молочное" do not become two categories.

import type { Entry } from "./types"

export function cleanCategory(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

export function categoryKey(value: string): string {
  return cleanCategory(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
}

/** Unique categories in their first-seen spelling, sorted for the selector. */
export function uniqueCategories(entries: Entry[]): string[] {
  const seen = new Map<string, string>()

  for (const entry of entries) {
    const name = cleanCategory(entry.category)
    if (!name) continue
    const key = categoryKey(name)
    if (!seen.has(key)) seen.set(key, name)
  }

  return [...seen.values()].sort((a, b) => a.localeCompare(b, "ru"))
}

/**
 * Prefer the spelling already used by an existing entry. This keeps the
 * suggestion list stable when the user types the same category in another case.
 */
export function canonicalCategory(entries: Entry[], value: string): string {
  const name = cleanCategory(value)
  if (!name) return ""

  const key = categoryKey(name)
  const existing = entries.find(
    (entry) => entry.category && categoryKey(entry.category) === key,
  )

  return existing?.category ?? name
}
