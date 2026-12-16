// ------- Product catalog helpers -------
//
// Autofill answers from a catalog of products (name, barcode, category)
// stored in the `products` table on Convex (filled by XLSX/CSV copy,
// Saby sync, or hand-entered rows). The backend answers with a live
// search index over the table — see `products.suggestProducts`.

import { getConvexClient } from "./client"
import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import {
  rememberCatalogProducts,
  searchCachedCatalog,
} from "./offline-cache"
import {
  lookupBarcodeInstant,
  searchCatalogInstant,
} from "./catalog-index"

export interface CatalogProduct {
  name: string
  /** Codes joined into one string; separated by spaces or commas. */
  barcode: string
  /** Empty when the product was imported without a category. */
  category: string
  /** Server-shared shelf-life memory learned from previous lots on this point. */
  shelfAmount?: number
  shelfUnit?: "d" | "m" | "y"
  shelfDayOffset?: number
}

function limitText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : ""
}

/** Normalize barcode: replace commas, semicolons, tabs with single spaces. */
export function normalizeBarcodeString(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return ""
  return String(value)
    .replace(/[,;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** Extract list of individual barcode strings from a product's barcode field. */
export function splitBarcodes(barcode: string): string[] {
  return barcode
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Canonical barcode lookup variants across UPC-A (12), EAN-13 (13), and GTIN-14 (14).
 * Example: "038000284472" <-> "0038000284472" <-> "00038000284472".
 */
export function barcodeVariants(code: string): string[] {
  const clean = code.trim()
  if (!clean) return []
  const variants = new Set<string>([clean])
  if (/^\d+$/.test(clean)) {
    if (clean.length === 14 && clean.startsWith("0")) {
      const ean13 = clean.slice(1)
      variants.add(ean13)
      if (ean13.startsWith("0")) variants.add(ean13.slice(1))
    } else if (clean.length === 13) {
      variants.add(`0${clean}`)
      if (clean.startsWith("0")) variants.add(clean.slice(1))
    } else if (clean.length === 12) {
      variants.add(`0${clean}`)
      variants.add(`00${clean}`)
    }
  }
  return Array.from(variants)
}

/**
 * Strictly match a scanned barcode against catalog products, normalizing
 * UPC-A (12) / EAN-13 (13) / GTIN-14 (14) leading zeros. Never falls back to an
 * unrelated first item.
 */
export function matchCatalogByBarcode(
  products: CatalogProduct[],
  rawCode: string,
): CatalogProduct | null {
  const clean = rawCode.trim()
  if (!clean || products.length === 0) return null

  const wanted = new Set(barcodeVariants(clean))

  // 1. Exact token match on raw code first
  const direct = products.find((p) => splitBarcodes(p.barcode).includes(clean))
  if (direct) return direct

  // 2. Exact token match across UPC-A / EAN-13 / GTIN-14 variants
  const variantHit = products.find((p) =>
    splitBarcodes(p.barcode).some((token) =>
      barcodeVariants(token).some((v) => wanted.has(v)),
    ),
  )
  return variantHit ?? null
}

/** Validate one catalog row from any source: import, API, Saby payload. */
export function parseProduct(value: unknown): CatalogProduct | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>

  const name = limitText(raw.name)
  if (!name || name.length > 200) return null

  return {
    name,
    barcode: normalizeBarcodeString(raw.barcode).slice(0, 500),
    category: limitText(raw.category).slice(0, 100),
  }
}

/** Parsed GS1 DataMatrix (Честный Знак / маркировка) info */
export interface Gs1DataMatrixResult {
  barcode: string
  expiresAt?: string
  madeAt?: string
  raw: string
}

/**
 * Parses GS1 DataMatrix used in Honest Sign (Честный Знак).
 * Extracts GTIN (converted to 13-digit EAN if leading zero),
 * and dates: AI 17/15 (Expiration date) and AI 11/13 (Manufacture date).
 */
const GS = String.fromCharCode(0x1d)

function stripGs1Prefix(raw: string): string {
  let clean = raw.trim().replace(/^\]d2/i, "")
  while (clean.startsWith(GS)) clean = clean.slice(1)
  return clean.trim()
}

export function parseGs1DataMatrix(raw: string): Gs1DataMatrixResult | null {
  if (!raw) return null
  // BX scanners prefix codes with ]d2 (GS1 symbology identifier) or FNC1.
  const clean = stripGs1Prefix(raw)

  // Standard GS1 starts with (01) or 01, followed by 14-digit GTIN
  const gtinMatch = /^(?:\(01\)|01)(\d{14})/.exec(clean)
  if (!gtinMatch) return null

  const gtin14 = gtinMatch[1]
  const barcode = gtin14.startsWith("0") ? gtin14.slice(1) : gtin14
  const rest = clean.slice(gtinMatch[0].length)

  let expiresAt: string | undefined
  let madeAt: string | undefined

  function parseDate(yy: string, mm: string, dd: string): string | undefined {
    const year = 2000 + Number(yy)
    const month = Number(mm)
    let day = Number(dd)
    if (month >= 1 && month <= 12) {
      if (day === 0) day = new Date(year, month, 0).getDate()
      if (day >= 1 && day <= 31) {
        return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      }
    }
    return undefined
  }

  // 1. Parenthesized format e.g. (01)...(17)261231...(11)251231
  const expParen = /\(1[57]\)(\d{2})(\d{2})(\d{2})/.exec(clean)
  if (expParen) expiresAt = parseDate(expParen[1], expParen[2], expParen[3])

  const madeParen = /\(1[13]\)(\d{2})(\d{2})(\d{2})/.exec(clean)
  if (madeParen) madeAt = parseDate(madeParen[1], madeParen[2], madeParen[3])

  // 2. Stream format with or without FNC1 / group separator (0x1D)
  if (!expiresAt || !madeAt) {
    const parts = rest.split(GS)
    for (const part of parts) {
      let p = part
      while (p.length >= 8) {
        if (p.startsWith("17") || p.startsWith("15")) {
          const d = parseDate(p.slice(2, 4), p.slice(4, 6), p.slice(6, 8))
          if (d && !expiresAt) expiresAt = d
          p = p.slice(8)
        } else if (p.startsWith("11") || p.startsWith("13")) {
          const d = parseDate(p.slice(2, 4), p.slice(4, 6), p.slice(6, 8))
          if (d && !madeAt) madeAt = d
          p = p.slice(8)
        } else {
          break
        }
      }
    }
  }

  return { barcode, expiresAt, madeAt, raw: clean }
}

/** A value that reads like a typed or scanned barcode or DataMatrix mark, not a product name. */
export function looksLikeBarcode(value: string): boolean {
  const trimmed = stripGs1Prefix(value)
  if (/^\d{4,28}$/.test(trimmed)) return true
  // Check if it is a GS1 DataMatrix mark (starts with 01 or (01) followed by 14 digits)
  if (/^(?:\(01\)|01)\d{14}/.test(trimmed)) return true
  return false
}

type ProductDoc = {
  name: string
  barcode: string
  category: string
  shelfAmount?: number
  shelfUnit?: "d" | "m" | "y"
  shelfDayOffset?: number
}

function mapProductDoc(row: ProductDoc): CatalogProduct {
  return {
    name: row.name ?? "",
    barcode: row.barcode ?? "",
    category: row.category ?? "",
    ...(row.shelfAmount !== undefined ? { shelfAmount: row.shelfAmount } : {}),
    ...(row.shelfUnit !== undefined ? { shelfUnit: row.shelfUnit } : {}),
    ...(row.shelfDayOffset !== undefined
      ? { shelfDayOffset: row.shelfDayOffset }
      : {}),
  }
}

/** Client search. Live query against a point's product catalog with retry and offline fallback. */
export async function searchCatalog(
  query: string,
  pointId?: string | null,
): Promise<CatalogProduct[] | null> {
  const trimmed = query.trim()
  if (!trimmed || !pointId) return []

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return searchCachedCatalog(pointId, trimmed, 12)
  }

  const pid = pointId as Id<"points">
  const isBarcode = looksLikeBarcode(trimmed)

  // Fast path: 0ms in-memory lookup when the point's catalog is already synced to RAM/IDB.
  if (isBarcode) {
    const instant = lookupBarcodeInstant(pointId, trimmed)
    if (instant) return [instant]
  } else {
    const instantList = searchCatalogInstant(pointId, trimmed, 15)
    if (instantList && instantList.length > 0) return instantList
  }

  // Retry once on transient mobile network/wake hiccups
  // so the first scan after phone sleep doesn't falsely return an empty cache miss.
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = getConvexClient()
    if (!client) return searchCachedCatalog(pointId, trimmed, 12)

    try {
      const results = await client.query(api.products.suggestProducts, {
        pointId: pid,
        prefix: trimmed,
      })
      if (Array.isArray(results) && results.length > 0) {
        const mapped = (results as ProductDoc[]).map(mapProductDoc)
        rememberCatalogProducts(pointId, mapped)
        return mapped
      }

      // Never run fuzzy text Levenshtein on barcodes — a 4-digit edit distance on
      // an EAN-13 can return an unrelated product and wastes ~2s on every miss.
      if (isBarcode) {
        return []
      }

      // Text query with no prefix hits — tolerate typos («моллко» → «молоко»).
      const fuzzy = await client.query(api.products.suggestProductsFuzzy, {
        pointId: pid,
        prefix: trimmed,
      })
      const mapped = (fuzzy as ProductDoc[]).map(mapProductDoc)
      rememberCatalogProducts(pointId, mapped)
      return mapped
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 150))
        continue
      }
      return searchCachedCatalog(pointId, trimmed, 12)
    }
  }

  return searchCachedCatalog(pointId, trimmed, 12)
}
