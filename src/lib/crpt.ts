// ------- Honest Sign (Честный ЗНАК / ЦРПТ) client-side lookup -------
//
// Calls the public mobile check endpoints directly from the user's browser
// (CORS-enabled on mobile.api.crpt.ru) to fetch exact batch dates
// (`producedDate`, `expireDate`) for GS1 DataMatrix codes and fallback
// product names from Нацкаталог for unknown barcodes.
//
// All calls have strict timeouts and silent fallback: if CRPT is unreachable,
// returns 403/451, times out, or the user is offline, the app seamlessly
// continues with local catalog + shelf-life memory + manual entry.

import { isValidLocal } from "./dates"

const CRPT_V2_URL = "https://mobile.api.crpt.ru/v2/mobile/check"
const CRPT_V1_URL = "https://mobile.api.crpt.ru/mobile/check"
const CRPT_TIMEOUT_MS = 4500
const MSK_OFFSET_MS = 3 * 3600 * 1000
const GS = String.fromCharCode(0x1d)

export interface CrptLookupResult {
  found: boolean
  productName?: string
  category?: string
  madeAt?: string
  expiresAt?: string
  isBlocked?: boolean
  status?: string
}

const sessionCache = new Map<string, CrptLookupResult | null>()

export function clearCrptCache(): void {
  sessionCache.clear()
}

/**
 * Convert CRPT epoch-ms date (stored at UTC or MSK midnight) into local `yyyy-mm-dd`.
 * Shifting by UTC+3 handles both 00:00:00Z and 21:00:00Z (MSK midnight) accurately.
 */
export function crptTimestampToISO(ms: unknown): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined
  const iso = new Date(ms + MSK_OFFSET_MS).toISOString().slice(0, 10)
  return isValidLocal(iso) ? iso : undefined
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim().replace(/\s+/g, " ")
  return trimmed || undefined
}

function stripLeadingControl(raw: string): string {
  let clean = raw.trim().replace(/^\]d2/i, "")
  while (clean.startsWith(GS)) clean = clean.slice(1)
  return clean.trim()
}

export function parseCrptV2Response(payload: unknown): CrptLookupResult | null {
  if (!payload || typeof payload !== "object") return null
  const data = payload as Record<string, unknown>
  if (data.codeFounded !== true) return { found: false }

  return {
    found: true,
    productName: cleanText(data.productName),
    madeAt: crptTimestampToISO(data.producedDate),
    expiresAt: crptTimestampToISO(data.expireDate),
    isBlocked: data.isBlocked === true,
    status: cleanText(data.statusV2) ?? cleanText(data.status),
  }
}

export function parseCrptV1Response(payload: unknown): CrptLookupResult | null {
  if (!payload || typeof payload !== "object") return null
  const data = payload as Record<string, unknown>
  if (data.codeFounded !== true) return { found: false }

  const catalog = Array.isArray(data.catalogData) ? data.catalogData : []
  const first =
    catalog[0] && typeof catalog[0] === "object"
      ? (catalog[0] as Record<string, unknown>)
      : null
  const cats = first && Array.isArray(first.categories) ? first.categories : []
  const firstCat =
    cats[0] && typeof cats[0] === "object"
      ? cleanText((cats[0] as Record<string, unknown>).cat_name)
      : undefined

  return {
    found: true,
    productName:
      cleanText(data.productName) ??
      (first ? cleanText(first.good_name) : undefined),
    category: firstCat,
  }
}

async function postCrptJson(
  url: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown | null> {
  if (typeof fetch !== "function") return null
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null

  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) return null
    signal.addEventListener("abort", onParentAbort, { once: true })
  }

  const timer = globalThis.setTimeout(() => controller.abort(), CRPT_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    globalThis.clearTimeout(timer)
    signal?.removeEventListener("abort", onParentAbort)
  }
}

/**
 * Look up exact batch dates (`madeAt`, `expiresAt`) and product name for a
 * scanned GS1 DataMatrix via `mobile.api.crpt.ru/v2/mobile/check`.
 * Never throws; returns `null` if unavailable or unfound.
 */
export async function lookupCrptDataMatrix(
  rawDataMatrix: string,
  opts?: { signal?: AbortSignal },
): Promise<CrptLookupResult | null> {
  const code = stripLeadingControl(rawDataMatrix)
  if (!code) return null

  const cacheKey = `dm:${code}`
  if (sessionCache.has(cacheKey)) {
    return sessionCache.get(cacheKey) ?? null
  }

  const payload = await postCrptJson(
    CRPT_V2_URL,
    { code, codeType: "datamatrix", context: "scan" },
    opts?.signal,
  )
  const parsed = parseCrptV2Response(payload)
  if (parsed?.found) {
    sessionCache.set(cacheKey, parsed)
    return parsed
  }
  return null
}

/**
 * Fallback product name lookup for an unknown retail barcode (EAN-13 / EAN-8 / UPC)
 * via `mobile.api.crpt.ru/mobile/check` (Национальный каталог).
 * Never throws; returns `null` if unavailable or unfound.
 */
export async function lookupCrptBarcode(
  barcode: string,
  opts?: { signal?: AbortSignal },
): Promise<CrptLookupResult | null> {
  const digits = barcode.trim()
  if (!/^\d{8,14}$/.test(digits)) return null

  const normalized =
    digits.length === 12
      ? `0${digits}`
      : digits.length === 14 && digits.startsWith("0")
        ? digits.slice(1)
        : digits
  const codeType = normalized.length === 8 ? "ean8" : "ean13"

  const cacheKey = `ean:${normalized}`
  if (sessionCache.has(cacheKey)) {
    return sessionCache.get(cacheKey) ?? null
  }

  const payload = await postCrptJson(
    CRPT_V1_URL,
    { code: normalized, codeType, context: "scan" },
    opts?.signal,
  )
  const parsed = parseCrptV1Response(payload)
  if (parsed?.found && parsed.productName) {
    sessionCache.set(cacheKey, parsed)
    return parsed
  }
  return null
}
