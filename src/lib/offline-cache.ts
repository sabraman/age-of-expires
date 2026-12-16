// Persistent local snapshots for offline viewing & optimistic offline edits.
// Stores points, per-point lots, and a rolling cache of catalog products in
// localStorage so opening the app without network shows the latest data
// immediately instead of a blank loading state.

import type { Entry } from "./types"

const POINTS_KEY = "runduk/cache/points/v1"
const LOTS_PREFIX = "runduk/cache/lots/v1:"
const CATALOG_PREFIX = "runduk/cache/catalog/v2:"
const MAX_CACHED_CATALOG = 600

export interface CachedPoint {
  _id: string
  name: string
  createdAt: number
}

export interface CachedLot extends Entry {
  pointId: string
  qty: number
}

export interface CachedCatalogProduct {
  name: string
  category: string
  barcode: string
}

interface Snapshot<T> {
  savedAt: number
  data: T
}

const cacheListeners = new Set<() => void>()

export function subscribeOfflineCache(listener: () => void): () => void {
  cacheListeners.add(listener)
  return () => cacheListeners.delete(listener)
}

function notifyCache(): void {
  for (const listener of cacheListeners) listener()
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readJson<T>(key: string): T | null {
  const storage = getStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  const storage = getStorage()
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(value))
  } catch {
    // Quota exceeded or private browsing — skip silently.
  }
}

// ---------------------------------------------------------------- points

export function readCachedPoints(): CachedPoint[] | undefined {
  const snap = readJson<Snapshot<CachedPoint[]>>(POINTS_KEY)
  return Array.isArray(snap?.data) ? snap.data : undefined
}

export function writeCachedPoints(points: CachedPoint[]): void {
  writeJson(POINTS_KEY, { savedAt: Date.now(), data: points })
}

// ---------------------------------------------------------------- lots

export function readCachedLots(pointId: string): CachedLot[] | undefined {
  if (!pointId) return undefined
  const snap = readJson<Snapshot<CachedLot[]>>(`${LOTS_PREFIX}${pointId}`)
  return Array.isArray(snap?.data) ? snap.data : undefined
}

export function writeCachedLots(pointId: string, lots: CachedLot[]): void {
  if (!pointId) return
  writeJson(`${LOTS_PREFIX}${pointId}`, { savedAt: Date.now(), data: lots })
}

export function patchCachedLots(
  pointId: string,
  updater: (prev: CachedLot[]) => CachedLot[],
): void {
  if (!pointId) return
  const prev = readCachedLots(pointId) ?? []
  const next = updater(prev)
  next.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
  writeCachedLots(pointId, next)
  notifyCache()
}

// ---------------------------------------------------------------- catalog

function norm(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim()
}

export function rememberCatalogProducts(
  pointId: string,
  products: CachedCatalogProduct[],
): void {
  if (!pointId || products.length === 0) return
  const keyName = `${CATALOG_PREFIX}${pointId}`
  const existing = readJson<CachedCatalogProduct[]>(keyName) ?? []
  const byKey = new Map<string, CachedCatalogProduct>()
  // Put new ones first so recent hits stay within the rolling cap.
  for (const item of products) {
    const key = `${norm(item.name)}|${item.barcode.trim()}`
    if (key === "|") continue
    byKey.set(key, item)
  }
  for (const item of existing) {
    if (byKey.size >= MAX_CACHED_CATALOG) break
    const key = `${norm(item.name)}|${item.barcode.trim()}`
    if (!byKey.has(key)) byKey.set(key, item)
  }
  writeJson(keyName, Array.from(byKey.values()).slice(0, MAX_CACHED_CATALOG))
}

function cacheBarcodeVariants(code: string): string[] {
  const set = new Set<string>([code])
  if (code.length === 14 && code.startsWith("0")) {
    const ean13 = code.slice(1)
    set.add(ean13)
    if (ean13.startsWith("0")) set.add(ean13.slice(1))
  } else if (code.length === 13) {
    set.add(`0${code}`)
    if (code.startsWith("0")) set.add(code.slice(1))
  } else if (code.length === 12) {
    set.add(`0${code}`)
    set.add(`00${code}`)
  }
  return Array.from(set)
}

export function searchCachedCatalog(
  pointId: string,
  query: string,
  limit = 10,
): CachedCatalogProduct[] {
  if (!pointId) return []
  const needle = norm(query)
  if (!needle) return []
  const items = readJson<CachedCatalogProduct[]>(`${CATALOG_PREFIX}${pointId}`) ?? []
  const digitsOnly = /^\d{4,}$/.test(needle)

  if (digitsOnly) {
    const variants = cacheBarcodeVariants(needle)
    const variantSet = new Set(variants)
    const exact: CachedCatalogProduct[] = []
    const prefix: CachedCatalogProduct[] = []
    for (const item of items) {
      const tokens = item.barcode.split(/[\s,;]+/).filter(Boolean)
      if (tokens.some((t) => variantSet.has(t))) {
        exact.push(item)
      } else if (tokens.some((t) => variants.some((v) => t.startsWith(v)))) {
        prefix.push(item)
      }
      if (exact.length >= limit) break
    }
    return [...exact, ...prefix].slice(0, limit)
  }

  const matches: CachedCatalogProduct[] = []
  for (const item of items) {
    const nameNorm = norm(item.name)
    const catNorm = norm(item.category)
    if (
      nameNorm.includes(needle) ||
      catNorm.includes(needle) ||
      item.barcode.includes(needle)
    ) {
      matches.push(item)
    }
    if (matches.length >= limit) break
  }

  return matches
}
