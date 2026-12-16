// ------- Waybill draft matching -------
//
// Pure function: match parsed waybill lines against the source point's lots
// and propose greedy picks. No I/O, no framework deps — `bun test` friendly.

import { parseLocal, toISODate } from "./dates"

export interface WaybillLineInput {
  nameRaw: string
  barcode?: string
  qty: number
}

export interface LotInput {
  /**
   * Lot id. Convex docs use `_id`; plain callers may pass `id`.
   * `id` wins when both are present.
   */
  id?: string
  _id?: string
  name: string
  barcode: string
  expiresAt: string // yyyy-mm-dd
  qty: number
}

export interface DraftPick {
  lotId: string
  name: string
  barcode: string
  expiresAt: string
  qty: number
}

export type DraftStatus = "ok" | "partial" | "unmatched"

export interface DraftLine {
  lineIndex: number // 0-based index into the input lines
  nameRaw: string
  barcode?: string
  qty: number // requested quantity
  picks: DraftPick[] // greedy picks, soonest expiry first
  pickedQty: number
  status: DraftStatus
  /** Qty on matching lots excluded by the expiry window (for UX hint). */
  excludedQty: number
}

/** Lowercase, ё→е, запятая вместо точки («3,2%» == «3.2%»), trim. */
export function normalizeWaybillName(value: string): string {
  return value
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/,/g, ".")
    .replace(/\s+/g, " ")
    .trim()
}

/** Inclusive expiry window limit: `today + windowDays`, yyyy-mm-dd. */
export function expiryWindowLimit(today: string, windowDays: number): string {
  const d = parseLocal(today)
  d.setDate(d.getDate() + windowDays)
  return toISODate(d)
}

function compareLots(a: { expiresAt: string; lotId: string }, b: { expiresAt: string; lotId: string }): number {
  const byExpiry = a.expiresAt.localeCompare(b.expiresAt)
  return byExpiry !== 0 ? byExpiry : a.lotId.localeCompare(b.lotId)
}

/**
 * Build a draft for `lines` against `lots` of the source point.
 *
 * Matching — strict barcode first; normalized name only when the waybill
 * line has no barcode. Only lots with `expiresAt <= today + windowDays`
 * are candidates. Picks are greedy by ascending `expiresAt`; a lot's
 * quantity is consumed across lines in order (no double-counting).
 */
interface NormalizedLot extends Omit<LotInput, "id" | "_id"> {
  lotId: string
}

function lotIdOf(lot: LotInput): string {
  return lot.id ?? lot._id ?? ""
}

/** Token-subset fallback: «молоко 3,2%» matches «молоко 3,2% 1л». */
function tokenSubsetMatch(lineName: string, lotName: string): boolean {
  const a = new Set(normalizeWaybillName(lineName).split(" ").filter(Boolean))
  const b = new Set(normalizeWaybillName(lotName).split(" ").filter(Boolean))
  if (a.size === 0 || b.size === 0) return false
  const small = a.size <= b.size ? a : b
  const big = a.size <= b.size ? b : a
  for (const token of small) {
    if (!big.has(token)) return false
  }
  return true
}

export function buildDraft(
  lines: WaybillLineInput[],
  lots: LotInput[],
  windowDays: number,
  today: string,
): DraftLine[] {
  const limit = expiryWindowLimit(today, windowDays)
  const normalized: NormalizedLot[] = lots
    .map((lot) => ({ ...lot, lotId: lotIdOf(lot) }))
    .filter((lot) => lot.lotId !== "")
  const remaining = new Map<string, number>()
  for (const lot of normalized) remaining.set(lot.lotId, lot.qty)

  const candidates = normalized.filter((lot) => lot.expiresAt <= limit).sort(compareLots)
  const outOfWindow = normalized.filter((lot) => lot.expiresAt > limit)

  return lines.map((line, lineIndex) => {
    const barcode = (line.barcode ?? "").trim()
    let matched: NormalizedLot[]
    let excludedQty = 0
    if (barcode) {
      matched = candidates.filter((lot) => (lot.barcode ?? "").trim() === barcode)
      excludedQty = outOfWindow
        .filter((lot) => (lot.barcode ?? "").trim() === barcode)
        .reduce((sum, lot) => sum + lot.qty, 0)
    } else {
      const key = normalizeWaybillName(line.nameRaw)
      matched = candidates.filter((lot) => normalizeWaybillName(lot.name) === key)
      if (matched.length === 0) {
        // «Молоко 3,2% 1л» vs «Молоко 3,2%» — exact match is too strict
        // for SBIS exports, fall back to token-subset.
        matched = candidates.filter((lot) => tokenSubsetMatch(line.nameRaw, lot.name))
      }
      excludedQty = outOfWindow
        .filter((lot) => normalizeWaybillName(lot.name) === key)
        .reduce((sum, lot) => sum + lot.qty, 0)
    }

    const picks: DraftPick[] = []
    let pickedQty = 0
    const needed = line.qty
    if (needed > 0) {
      for (const lot of matched) {
        if (pickedQty >= needed) break
        const left = remaining.get(lot.lotId) ?? 0
        if (left <= 0) continue
        const take = Math.min(left, needed - pickedQty)
        remaining.set(lot.lotId, left - take)
        picks.push({
          lotId: lot.lotId,
          name: lot.name,
          barcode: lot.barcode,
          expiresAt: lot.expiresAt,
          qty: take,
        })
        pickedQty += take
      }
    }

    const status: DraftStatus =
      needed > 0 && pickedQty >= needed
        ? "ok"
        : pickedQty > 0
          ? "partial"
          : "unmatched"

    return {
      lineIndex,
      nameRaw: line.nameRaw,
      ...(barcode ? { barcode } : {}),
      qty: needed,
      picks,
      pickedQty,
      status,
      excludedQty,
    }
  })
}
