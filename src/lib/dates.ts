// ------- Local date helpers -------
//
// The app stores whole local days only: `yyyy-mm-dd`. A date-only expiry is
// valid through the end of that day (`expiryEnd()` returns the next midnight).

import type { ShelfUnit } from "./types"

export const DAY = 86_400_000

const pad = (n: number): string => String(n).padStart(2, "0")
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseLocal(iso: string): Date {
  const clean = parseAnyDateToISO(iso) || (isValidLocal(iso) ? iso : todayISO())
  const [y, m, d] = clean.split("-").map(Number)
  return new Date(y, (m ?? 1) - 1, d ?? 1)
}

/** Strict `yyyy-mm-dd` check: rejects both bad shapes and impossible dates. */
export function isValidLocal(iso: unknown): iso is string {
  if (typeof iso !== "string") return false
  const match = DATE_RE.exec(iso)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)

  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  )
}

export function validateYMD(y: number, m: number, d: number): string | null {
  if (y < 100) y += y < 50 ? 2000 : 1900
  const date = new Date(y, m - 1, d)
  if (date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d) {
    return `${y}-${pad(m)}-${pad(d)}`
  }
  return null
}

export function parseAnyDateToISO(raw: unknown): string | null {
  if (!raw) return null
  // Strip trailing dots/whitespace (e.g. "06. 2028." or "30.06.2028.")
  const str = String(raw).trim().replace(/\.+$/, "").trim()
  if (!str) return null

  // 1. Delimited: DD[sep]MM[sep]YYYY or DD[sep]MM[sep]YY
  // Delimiters can be dot, comma, slash, dash, space (or any mix/repeat like ". ")
  const ruMatch = /^(\d{1,2})[.,/\s-]+(\d{1,2})[.,/\s-]+(\d{2,4})$/.exec(str)
  if (ruMatch) {
    const res = validateYMD(Number(ruMatch[3]), Number(ruMatch[2]), Number(ruMatch[1]))
    if (res) return res
  }

  // 2. ISO delimited: YYYY[sep]MM[sep]DD
  const isoMatch = /^(\d{4})[.,/\s-]+(\d{1,2})[.,/\s-]+(\d{1,2})$/.exec(str)
  if (isoMatch) {
    const res = validateYMD(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
    if (res) return res
  }

  // 3. Day + delimiter + MonthYear (e.g. 02,0126 or 02.0126 or 2,0126 or 02,012026)
  const dayDelimMonthYear = /^(\d{1,2})[.,/\s-]+(\d{2})(\d{2}|\d{4})$/.exec(str)
  if (dayDelimMonthYear) {
    const res = validateYMD(Number(dayDelimMonthYear[3]), Number(dayDelimMonthYear[2]), Number(dayDelimMonthYear[1]))
    if (res) return res
  }

  // 4. DayMonth + delimiter + Year (e.g. 0201,26 or 0201.26 or 0201,2026)
  const dayMonthDelimYear = /^(\d{2})(\d{2})[.,/\s-]+(\d{2}|\d{4})$/.exec(str)
  if (dayMonthDelimYear) {
    const res = validateYMD(Number(dayMonthDelimYear[3]), Number(dayMonthDelimYear[2]), Number(dayMonthDelimYear[1]))
    if (res) return res
  }

  // 5. Month + delimiter + Year only (e.g. 06.2028, 06-2028, 06. 2028, 12.26 -> last day of that month)
  const monthYearMatch = /^(\d{1,2})[.,/\s-]+(\d{2}|\d{4})$/.exec(str)
  if (monthYearMatch) {
    const m = Number(monthYearMatch[1])
    let y = Number(monthYearMatch[2])
    if (m >= 1 && m <= 12) {
      if (y < 100) y += y < 50 ? 2000 : 1900
      if (y >= 2020 && y <= 2050) {
        const lastDay = new Date(y, m, 0).getDate()
        const res = validateYMD(y, m, lastDay)
        if (res) return res
      }
    }
  }

  // 6. Year + delimiter + Month (e.g. 2028-06, 2028.06 -> last day of that month)
  const yearMonthMatch = /^(\d{4})[.,/\s-]+(\d{1,2})$/.exec(str)
  if (yearMonthMatch) {
    const y = Number(yearMonthMatch[1])
    const m = Number(yearMonthMatch[2])
    if (y >= 2020 && y <= 2050 && m >= 1 && m <= 12) {
      const lastDay = new Date(y, m, 0).getDate()
      const res = validateYMD(y, m, lastDay)
      if (res) return res
    }
  }

  // 7. Pure digits: DDMMYY (6 digits) or DDMMYYYY (8 digits)
  const compactDigits = /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(str)
  if (compactDigits) {
    const res = validateYMD(Number(compactDigits[3]), Number(compactDigits[2]), Number(compactDigits[1]))
    if (res) return res
  }

  // 8. Pure digits: MMYYYY (6 digits, e.g. 062028 -> 2028-06-30; cannot collide with DDMMYY because "20" is not a month)
  const compactMonthYear = /^(\d{2})(\d{4})$/.exec(str)
  if (compactMonthYear) {
    const m = Number(compactMonthYear[1])
    const y = Number(compactMonthYear[2])
    if (m >= 1 && m <= 12 && y >= 2020 && y <= 2050) {
      const lastDay = new Date(y, m, 0).getDate()
      const res = validateYMD(y, m, lastDay)
      if (res) return res
    }
  }

  // 9. Pure digits: YYYYMM (6 digits, e.g. 202806 -> 2028-06-30)
  const compactYearMonth = /^(\d{4})(\d{2})$/.exec(str)
  if (compactYearMonth) {
    const y = Number(compactYearMonth[1])
    const m = Number(compactYearMonth[2])
    if (y >= 2020 && y <= 2050 && m >= 1 && m <= 12) {
      const lastDay = new Date(y, m, 0).getDate()
      const res = validateYMD(y, m, lastDay)
      if (res) return res
    }
  }

  // 10. Pure digits ISO: YYYYMMDD (8 digits starting >= 1970)
  const compactIso = /^(\d{4})(\d{2})(\d{2})$/.exec(str)
  if (compactIso && Number(compactIso[1]) >= 1970) {
    const res = validateYMD(Number(compactIso[1]), Number(compactIso[2]), Number(compactIso[3]))
    if (res) return res
  }

  return null
}

export function toISODate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function todayISO(now = new Date()): string {
  return toISODate(now)
}

/** Add months keeping the day of month; clamped to the target month length. */
function addMonths(date: Date, months: number): Date {
  const day = date.getDate()
  const d = new Date(date.getFullYear(), date.getMonth(), 1)
  d.setMonth(d.getMonth() + months)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, last))
  return d
}

/**
 * Compute expiry from the manufacture date + shelf life.
 * Days/months/years use calendar arithmetic with month-end clamping, so
 * 31 January + 1 month becomes 28/29 February.
 * Optional `dayOffset` (e.g. -1 for inclusive expiry: 07.11.2025 + 15m - 1d = 06.02.2027).
 */
export function addShelfLife(
  madeAt: string,
  amount: number,
  unit: ShelfUnit,
  dayOffset = 0,
): string {
  const clean = parseAnyDateToISO(madeAt) || (isValidLocal(madeAt) ? madeAt : todayISO())
  const d = parseLocal(clean)
  let result: Date
  if (unit === "d") {
    d.setDate(d.getDate() + amount)
    result = d
  } else if (unit === "m") {
    result = addMonths(d, amount)
  } else {
    result = addMonths(d, amount * 12)
  }
  if (dayOffset !== 0) {
    result.setDate(result.getDate() + dayOffset)
  }
  return toISODate(result)
}

/** Exclusive end of the expiry: rows are valid through the whole day. */
export function expiryEnd(iso: string): Date {
  const d = parseLocal(iso)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
}

/** Calendar days between today and `iso` (negative = past). */
export function daysUntil(iso: string, now = new Date()): number {
  const clean = parseAnyDateToISO(iso) || (isValidLocal(iso) ? iso : null)
  if (!clean) return 0
  const target = parseLocal(clean)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const other = new Date(
    target.getFullYear(),
    target.getMonth(),
    target.getDate(),
  )
  return Math.round((other.getTime() - today.getTime()) / DAY)
}

export function formatDate(iso: string): string {
  const clean = parseAnyDateToISO(iso) || (isValidLocal(iso) ? iso : null)
  if (!clean) return iso || ""
  const d = parseLocal(clean)
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`
}

/** Correct Russian plural: pluralRu(5, "день", "дня", "дней") → «дней». */
export function pluralRu(
  n: number,
  one: string,
  few: string,
  many: string,
): string {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return many
  if (last === 1) return one
  if (last >= 2 && last <= 4) return few
  return many
}

const SHELF_FORMS: Record<ShelfUnit, [string, string, string]> = {
  d: ["день", "дня", "дней"],
  m: ["месяц", "месяца", "месяцев"],
  y: ["год", "года", "лет"],
}

/** 5 дней / 2 месяца / 3 года — shelf life in words. */
export function formatShelf(amount: number, unit: ShelfUnit): string {
  const [one, few, many] = SHELF_FORMS[unit]
  return `${amount} ${pluralRu(amount, one, few, many)}`
}
