// ------- Expiry state + human labels -------
//
// Expiry is a whole day, valid through the end of that date. Statuses
// intentionally stay coarse: four filters are enough for a small fridge or
// pantry list.

import { daysUntil, pluralRu } from "./dates"

export type Tier = "expired" | "urgent" | "soon" | "month" | "ok"

export const TIER_ORDER: Tier[] = [
  "expired",
  "urgent",
  "soon",
  "month",
  "ok",
]

export const TIER_LABEL: Record<Tier, string> = {
  expired: "Просрочено",
  urgent: "Сегодня",
  soon: "≤ 7 дней",
  month: "≤ 30 дней",
  ok: "В порядке",
}

export function tierOf(expiresAt: string, now = Date.now()): Tier {
  const days = daysUntil(expiresAt, new Date(now))
  if (days < 0) return "expired"
  if (days === 0) return "urgent"
  if (days <= 7) return "soon"
  if (days <= 30) return "month"
  return "ok"
}

/** Short human distance: «через 3 дня», «просрочено 2 мес.», «сегодня». */
export function relativeExpiry(expiresAt: string, now = Date.now()): string {
  const days = daysUntil(expiresAt, new Date(now))
  if (days === -1) return "просрочено вчера"
  if (days < 0) return `просрочено ${humanDays(-days)}`
  if (days === 0) return "сегодня"
  if (days === 1) return "завтра"
  return `через ${humanDays(days)}`
}

function humanDays(days: number): string {
  if (days >= 730) return `${Math.floor(days / 365)} г.`
  if (days >= 60) return `${Math.floor(days / 30)} мес.`
  return `${days} ${pluralRu(days, "день", "дня", "дней")}`
}
