// ------- Shelf Life Memory -------
//
// Automatically remembers the typical shelf life (e.g. 1 year, 15 months - 1 day,
// 14 days) for each product by its barcode and/or name. Preserves whether the
// manufacturer prints inclusive expiry (dayOffset = -1, e.g. 07.11.2025 → 06.02.2027)
// or anniversary expiry (dayOffset = 0, e.g. 07.07.2025 → 07.01.2027).

import type { Entry, ShelfUnit } from "./types"
import { addShelfLife, parseAnyDateToISO } from "./dates"
import { splitBarcodes } from "./products"

export interface RememberedShelfLife {
  amount: number
  unit: ShelfUnit
  /** Calendar day adjustment after adding months/years (e.g. -1 for inclusive expiry). */
  dayOffset?: number
  updatedAt: number
}

// v2 stores `dayOffset` accurately so inclusive expiries (-1 day) aren't off by +1 day.
const STORAGE_KEY = "runduk/shelf-life/v2"

let memoryCache: Record<string, RememberedShelfLife> | null = null

/** Test helper to clear the in-memory cache when localStorage is swapped. */
export function resetShelfLifeMemoryCache(): void {
  memoryCache = null
}

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ")
}

function loadMemory(): Record<string, RememberedShelfLife> {
  if (memoryCache !== null) return memoryCache
  if (typeof window === "undefined") {
    memoryCache = {}
    return memoryCache
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      memoryCache = JSON.parse(raw) as Record<string, RememberedShelfLife>
      return memoryCache
    }
  } catch (err) {
    console.warn("Failed to load shelf life memory from localStorage:", err)
  }

  memoryCache = {}
  return memoryCache
}

function persistMemory(map: Record<string, RememberedShelfLife>): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch (err) {
    console.warn("Failed to save shelf life memory to localStorage:", err)
  }
}

export interface InferredShelfLife {
  amount: number
  unit: ShelfUnit
  dayOffset: number
}

/**
 * Infer shelf life (e.g. { amount: 15, unit: 'm', dayOffset: -1 }) from
 * manufacture date and expiry date, preserving inclusive (-1d) vs exact (0d) convention.
 */
export function inferShelfLife(
  madeAt: string,
  expiresAt: string,
): InferredShelfLife | null {
  const normMade = parseAnyDateToISO(madeAt)
  const normExpires = parseAnyDateToISO(expiresAt)
  if (!normMade || !normExpires) return null

  const [y1, m1, d1] = normMade.split("-").map(Number)
  const [y2, m2, d2] = normExpires.split("-").map(Number)
  if (!y1 || !m1 || !d1 || !y2 || !m2 || !d2) return null

  const date1 = new Date(y1, m1 - 1, d1)
  const date2 = new Date(y2, m2 - 1, d2)
  const days = Math.round((date2.getTime() - date1.getTime()) / 86400000)
  if (days <= 0) return null

  // 1. Check calendar months (and monthDiff + 1 for 1st-of-month inclusive rollovers
  // like 01.11.2025 -> 31.10.2026 where monthDiff is 11 but it's 12m - 1 day).
  const monthDiff = (y2 - y1) * 12 + (m2 - m1)
  const candidateMonths = [monthDiff, monthDiff + 1].filter((m) => m > 0)
  for (const months of candidateMonths) {
    for (const dayOffset of [0, -1, 1] as const) {
      if (addShelfLife(normMade, months, "m", dayOffset) === normExpires) {
        return months % 12 === 0
          ? { amount: months / 12, unit: "y", dayOffset }
          : { amount: months, unit: "m", dayOffset }
      }
    }
  }

  // 2. Fallback to exact days (e.g. 90 days, 180 days, 45 days).
  return { amount: days, unit: "d", dayOffset: 0 }
}

/**
 * Remember shelf life for a given product by its barcodes and/or name.
 */
export function rememberShelfLife(opts: {
  name?: string | null
  barcode?: string | null
  amount: number
  unit: ShelfUnit
  dayOffset?: number
  /** When true, only fill missing keys instead of overwriting manual entries. */
  onlyIfMissing?: boolean
}): void {
  const { name, barcode, amount, unit, dayOffset = 0, onlyIfMissing = false } = opts
  if (!amount || amount <= 0) return

  const map = loadMemory()
  const record: RememberedShelfLife = {
    amount,
    unit,
    ...(dayOffset !== 0 ? { dayOffset } : {}),
    updatedAt: Date.now(),
  }

  let modified = false

  if (barcode) {
    const codes = splitBarcodes(barcode)
    for (const code of codes) {
      if (code && (!onlyIfMissing || !map[`b:${code}`])) {
        map[`b:${code}`] = record
        modified = true
      }
    }
  }

  if (name && name.trim()) {
    const key = `n:${normalizeNameKey(name)}`
    if (!onlyIfMissing || !map[key]) {
      map[key] = record
      modified = true
    }
  }

  if (modified) {
    persistMemory(map)
  }
}

/**
 * Look up remembered shelf life for a product by barcode or name.
 */
export function getRememberedShelfLife(opts: {
  barcode?: string | null
  name?: string | null
}): RememberedShelfLife | null {
  const { barcode, name } = opts
  const map = loadMemory()

  // 1. Try barcode first
  if (barcode) {
    const codes = splitBarcodes(barcode)
    for (const code of codes) {
      if (code && map[`b:${code}`]) {
        return map[`b:${code}`]
      }
    }
  }

  // 2. Try normalized name
  if (name && name.trim()) {
    const key = `n:${normalizeNameKey(name)}`
    if (map[key]) {
      return map[key]
    }
  }

  return null
}

/**
 * Seed memories from existing database entries (newest first) without
 * overwriting records that were explicitly remembered in this session.
 */
export function seedShelfLifeFromEntries(entries: Entry[]): void {
  if (!entries || entries.length === 0) return
  const sorted = entries
    .slice()
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  for (const entry of sorted) {
    if (!entry.madeAt || !entry.expiresAt) continue
    const inferred = inferShelfLife(entry.madeAt, entry.expiresAt)
    if (inferred) {
      rememberShelfLife({
        name: entry.name,
        barcode: entry.barcode,
        amount: inferred.amount,
        unit: inferred.unit,
        dayOffset: inferred.dayOffset,
        onlyIfMissing: true,
      })
    }
  }
}
