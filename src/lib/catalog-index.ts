// ------- Instant In-Memory + IndexedDB Catalog Index -------
//
// Syncs a point's full product catalog (~5-10k items, ~100KB gzipped) once into
// IndexedDB and builds an in-memory Map<barcodeVariant, CatalogProduct> so
// barcode scans resolve in <0.1ms with zero network round-trip and full offline support.

import { getConvexClient } from "./client"
import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import {
  barcodeVariants,
  splitBarcodes,
  type CatalogProduct,
} from "./products"

const IDB_NAME = "runduk-catalog-v1"
const IDB_STORE = "catalogs"
const PAGE_SIZE = 2000
const MAX_PAGES = 30
const REFRESH_TTL_MS = 10 * 60 * 1000 // background refresh if stale >10 min

interface StoredCatalog {
  pointId: string
  syncedAt: number
  count: number
  items: CatalogProduct[]
}

interface IndexedEntry {
  product: CatalogProduct
  nameNorm: string
  catNorm: string
  barcode: string
}

interface PointCatalogIndex {
  pointId: string
  syncedAt: number
  count: number
  /** Exact lookup by every individual barcode token and its 12/13/14-digit variants. */
  byBarcode: Map<string, CatalogProduct>
  entries: IndexedEntry[]
}

const memoryIndexes = new Map<string, PointCatalogIndex>()
const inflightSync = new Map<string, Promise<PointCatalogIndex | null>>()
const listeners = new Set<() => void>()

export function subscribeCatalogIndex(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notifyIndexListeners(): void {
  for (const listener of listeners) listener()
}

function normText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim()
}

function buildIndex(
  pointId: string,
  items: CatalogProduct[],
  syncedAt: number,
): PointCatalogIndex {
  const byBarcode = new Map<string, CatalogProduct>()
  const entries: IndexedEntry[] = []

  // First pass: exact tokens take priority over zero-padded variants.
  for (let i = 0; i < items.length; i++) {
    const product = items[i]
    entries.push({
      product,
      nameNorm: normText(product.name),
      catNorm: normText(product.category),
      barcode: product.barcode,
    })
    if (!product.barcode) continue
    for (const token of splitBarcodes(product.barcode)) {
      if (!byBarcode.has(token)) {
        byBarcode.set(token, product)
      }
    }
  }

  // Second pass: register 12<->13<->14 leading-zero variants without overriding exact tokens.
  for (let i = 0; i < items.length; i++) {
    const product = items[i]
    if (!product.barcode) continue
    for (const token of splitBarcodes(product.barcode)) {
      for (const variant of barcodeVariants(token)) {
        if (!byBarcode.has(variant)) {
          byBarcode.set(variant, product)
        }
      }
    }
  }

  return {
    pointId,
    syncedAt,
    count: items.length,
    byBarcode,
    entries,
  }
}

// ---------------------------------------------------------------- IndexedDB

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "pointId" })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function readStoredCatalog(pointId: string): Promise<StoredCatalog | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly")
      const req = tx.objectStore(IDB_STORE).get(pointId)
      req.onsuccess = () => {
        const val = req.result as StoredCatalog | undefined
        resolve(val && Array.isArray(val.items) ? val : null)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function writeStoredCatalog(record: StoredCatalog): Promise<void> {
  const db = await openDb()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite")
      tx.objectStore(IDB_STORE).put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

// ---------------------------------------------------------------- public API

/**
 * Synchronous 0ms barcode lookup in RAM index.
 * Returns `null` if the index isn't loaded yet or the code isn't in the index.
 */
export function lookupBarcodeInstant(
  pointId: string | null | undefined,
  rawCode: string,
): CatalogProduct | null {
  if (!pointId) return null
  const idx = memoryIndexes.get(pointId)
  if (!idx) return null
  const clean = rawCode.trim()
  if (!clean) return null

  const direct = idx.byBarcode.get(clean)
  if (direct) return direct

  for (const variant of barcodeVariants(clean)) {
    const hit = idx.byBarcode.get(variant)
    if (hit) return hit
  }
  return null
}

/**
 * Synchronous (~1ms) local text or barcode prefix search over the loaded catalog.
 * Returns `null` if the point's catalog is not loaded in memory yet.
 */
export function searchCatalogInstant(
  pointId: string | null | undefined,
  query: string,
  limit = 15,
): CatalogProduct[] | null {
  if (!pointId) return null
  const idx = memoryIndexes.get(pointId)
  if (!idx) return null
  const needle = normText(query)
  if (!needle) return []

  if (/^\d{4,28}$/.test(needle)) {
    const exact = lookupBarcodeInstant(pointId, needle)
    if (exact) return [exact]
    const hits: CatalogProduct[] = []
    for (const entry of idx.entries) {
      if (entry.barcode.includes(needle)) {
        hits.push(entry.product)
        if (hits.length >= limit) break
      }
    }
    return hits
  }

  const tokens = needle.split(" ").filter(Boolean)
  const prefixHits: CatalogProduct[] = []
  const substringHits: CatalogProduct[] = []

  for (const entry of idx.entries) {
    let allMatch = true
    for (const tok of tokens) {
      if (
        !entry.nameNorm.includes(tok) &&
        !entry.catNorm.includes(tok) &&
        !entry.barcode.includes(tok)
      ) {
        allMatch = false
        break
      }
    }
    if (!allMatch) continue
    if (entry.nameNorm.startsWith(needle)) {
      prefixHits.push(entry.product)
    } else {
      substringHits.push(entry.product)
    }
    if (prefixHits.length >= limit) break
  }

  return [...prefixHits, ...substringHits].slice(0, limit)
}

/** Current local index status for a point (for subtle UI status or tests). */
export function getCatalogIndexCount(pointId: string | null | undefined): number | null {
  if (!pointId) return null
  return memoryIndexes.get(pointId)?.count ?? null
}

/**
 * Optimistically insert or update a single product in the point's RAM & IDB index
 * (e.g. right after saving a lot with a newly learned barcode or shelf life).
 */
export function upsertCatalogIndexItem(
  pointId: string | null | undefined,
  product: CatalogProduct,
): void {
  if (!pointId || !product.name.trim()) return
  const existing = memoryIndexes.get(pointId)
  if (!existing) return

  const cleanName = product.name.trim()
  const nameKey = normText(cleanName)
  const wantedCodes = product.barcode
    ? new Set(
        splitBarcodes(product.barcode).flatMap((c) => barcodeVariants(c)),
      )
    : null

  const items = existing.entries.map((e) => e.product)
  const matchIdx = items.findIndex((item) => {
    if (wantedCodes && item.barcode) {
      const hit = splitBarcodes(item.barcode).some((tok) =>
        barcodeVariants(tok).some((v) => wantedCodes.has(v)),
      )
      if (hit) return true
    }
    return normText(item.name) === nameKey
  })

  if (matchIdx >= 0) {
    const prev = items[matchIdx]
    const codes = new Set(splitBarcodes(prev.barcode))
    for (const c of splitBarcodes(product.barcode)) codes.add(c)
    items[matchIdx] = {
      ...prev,
      name: prev.name || cleanName,
      category: prev.category || product.category,
      barcode: Array.from(codes).slice(0, 8).join(" "),
      ...(product.shelfAmount !== undefined
        ? {
            shelfAmount: product.shelfAmount,
            shelfUnit: product.shelfUnit,
            shelfDayOffset: product.shelfDayOffset,
          }
        : {}),
    }
  } else {
    items.unshift(product)
  }

  const now = Date.now()
  const next = buildIndex(pointId, items, now)
  memoryIndexes.set(pointId, next)
  notifyIndexListeners()
  void writeStoredCatalog({
    pointId,
    syncedAt: now,
    count: items.length,
    items,
  })
}

/** Test / manual helper: hydrate a point's RAM catalog directly. */
export function setCatalogIndexForPoint(
  pointId: string,
  items: CatalogProduct[],
): void {
  memoryIndexes.set(pointId, buildIndex(pointId, items, Date.now()))
  notifyIndexListeners()
}

/** Clear in-memory indexes (useful in unit tests). */
export function clearCatalogMemoryIndexes(): void {
  memoryIndexes.clear()
  inflightSync.clear()
}

/**
 * Hydrate RAM from IndexedDB immediately (~15ms), and sync from server in the
 * background if IndexedDB is empty, count changed, or cache is stale.
 */
export async function syncPointCatalog(
  pointId: string,
  options?: { expectedCount?: number; force?: boolean },
): Promise<PointCatalogIndex | null> {
  if (!pointId) return null

  const existing = memoryIndexes.get(pointId)
  const expectedCount = options?.expectedCount
  const force = options?.force ?? false

  // 1. Hydrate from IndexedDB first if RAM doesn't have this point yet.
  let current = existing
  if (!current) {
    const stored = await readStoredCatalog(pointId)
    if (stored && stored.items.length > 0) {
      current = buildIndex(pointId, stored.items, stored.syncedAt)
      memoryIndexes.set(pointId, current)
      notifyIndexListeners()
    }
  }

  // Decide whether a network sync is needed.
  const countMatches =
    expectedCount === undefined ||
    (current !== undefined && current.count === expectedCount)
  const freshEnough =
    current !== undefined && Date.now() - current.syncedAt < REFRESH_TTL_MS

  if (!force && current && countMatches && freshEnough) {
    return current
  }

  // If server explicitly reports 0 products for this point, don't fetch pages.
  if (!force && expectedCount === 0) {
    const empty = buildIndex(pointId, [], Date.now())
    memoryIndexes.set(pointId, empty)
    notifyIndexListeners()
    return empty
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return current ?? null
  }

  const running = inflightSync.get(pointId)
  if (running) return running

  const promise = (async () => {
    const client = getConvexClient()
    if (!client) return current ?? null
    const pid = pointId as Id<"points">
    const collected: CatalogProduct[] = []
    let cursor: string | null = null

    try {
      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
        const res: {
          page: CatalogProduct[]
          isDone: boolean
          continueCursor: string
        } = await client.query(api.products.listCatalogPage, {
          pointId: pid,
          paginationOpts: { numItems: PAGE_SIZE, cursor },
        })
        if (Array.isArray(res.page)) {
          collected.push(...res.page)
        }
        if (res.isDone || !res.continueCursor) break
        cursor = res.continueCursor
      }

      const now = Date.now()
      const idx = buildIndex(pointId, collected, now)
      memoryIndexes.set(pointId, idx)
      notifyIndexListeners()
      void writeStoredCatalog({
        pointId,
        syncedAt: now,
        count: collected.length,
        items: collected,
      })
      return idx
    } catch (err) {
      console.warn("Background catalog sync failed:", err)
      return current ?? null
    } finally {
      inflightSync.delete(pointId)
    }
  })()

  inflightSync.set(pointId, promise)
  return promise
}
