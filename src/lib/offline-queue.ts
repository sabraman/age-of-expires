// Persistent FIFO offline mutation queue for floor operations.
// When the device is offline, mutations are stored in localStorage and applied
// to the local lot cache immediately so the user can keep working without
// interruption. Once Convex reconnects, the queue flushes automatically.

import { useSyncExternalStore } from "react"

const QUEUE_KEY = "runduk/offline-queue/v1"
const OFFLINE_ID_PREFIX = "offline-"

export function isOfflineTempId(id: string): boolean {
  return id.startsWith(OFFLINE_ID_PREFIX)
}

export function makeOfflineTempId(): string {
  return `${OFFLINE_ID_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export type OfflineOp =
  | {
      kind: "receiveGoods"
      pointId: string
      lines: Array<{
        name: string
        category: string
        barcode: string
        madeAt: string
        expiresAt: string
        qty: number
      }>
      deviceId: string
    }
  | {
      kind: "editLot"
      pointId: string
      lotId: string
      patch: {
        name?: string
        category?: string
        madeAt?: string
        expiresAt?: string
      }
    }
  | {
      kind: "writeOffLot"
      pointId: string
      lotId: string
      qty: number
      reason: string
      deviceId: string
    }
  | {
      kind: "transferManual"
      pointId: string
      lotId: string
      toPointId: string
      qty: number
      deviceId: string
    }
  | {
      kind: "splitLot"
      pointId: string
      lotId: string
      qty: number
      expiresAt: string
      madeAt?: string
    }

export interface QueuedOfflineOp {
  id: string
  createdAt: number
  label: string
  op: OfflineOp
}

export interface OfflineQueueSnapshot {
  items: QueuedOfflineOp[]
  flushing: boolean
}

const EMPTY_SNAPSHOT: OfflineQueueSnapshot = { items: [], flushing: false }

let flushingState = false
let cachedSnapshot: OfflineQueueSnapshot | null = null
const listeners = new Set<() => void>()

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readOfflineQueue(): QueuedOfflineOp[] {
  const storage = getStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(QUEUE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as QueuedOfflineOp[]) : []
  } catch {
    return []
  }
}

function writeOfflineQueue(items: QueuedOfflineOp[]): void {
  const storage = getStorage()
  if (storage) {
    try {
      if (items.length === 0) {
        storage.removeItem(QUEUE_KEY)
      } else {
        storage.setItem(QUEUE_KEY, JSON.stringify(items))
      }
    } catch {
      // storage full or unavailable
    }
  }
  cachedSnapshot = { items, flushing: flushingState }
  for (const listener of listeners) listener()
}

function setFlushing(next: boolean): void {
  if (flushingState === next) return
  flushingState = next
  cachedSnapshot = { items: readOfflineQueue(), flushing: flushingState }
  for (const listener of listeners) listener()
}

export function enqueueOfflineOp(op: OfflineOp, label: string): QueuedOfflineOp {
  const item: QueuedOfflineOp = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    label,
    op,
  }
  const next = [...readOfflineQueue(), item]
  writeOfflineQueue(next)
  return item
}

export function clearOfflineQueue(): void {
  writeOfflineQueue([])
}

function subscribeQueue(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getQueueSnapshot(): OfflineQueueSnapshot {
  if (!cachedSnapshot) {
    cachedSnapshot = { items: readOfflineQueue(), flushing: flushingState }
  }
  return cachedSnapshot
}

export function useOfflineQueue(): OfflineQueueSnapshot {
  return useSyncExternalStore(
    subscribeQueue,
    getQueueSnapshot,
    () => EMPTY_SNAPSHOT,
  )
}

export interface FlushResult {
  synced: number
  dropped: Array<{ label: string; reason: string }>
  remaining: number
}

function isRetryableError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true
  }
  const msg = error instanceof Error ? error.message : String(error)
  return /network|fetch|offline|timeout|socket|disconnect|load failed|Требуется вход/i.test(
    msg,
  )
}

let inFlightFlush: Promise<FlushResult> | null = null

/**
 * Flush queued offline operations in FIFO order.
 * - Stops immediately on network errors (keeping remaining items safe).
 * - Drops items that fail with a server business error (e.g. deleted lot)
 *   so one stale item cannot block the rest of the queue.
 */
export function flushOfflineQueue(
  execute: (op: OfflineOp) => Promise<void>,
): Promise<FlushResult> {
  if (inFlightFlush) return inFlightFlush

  inFlightFlush = (async () => {
    const initial = readOfflineQueue()
    if (initial.length === 0) {
      return { synced: 0, dropped: [], remaining: 0 }
    }

    setFlushing(true)
    let synced = 0
    const dropped: Array<{ label: string; reason: string }> = []

    try {
      while (true) {
        const current = readOfflineQueue()
        const head = current[0]
        if (!head) break

        try {
          await execute(head.op)
          synced += 1
          writeOfflineQueue(readOfflineQueue().filter((entry) => entry.id !== head.id))
        } catch (error) {
          if (isRetryableError(error)) {
            break
          }
          const reason = error instanceof Error ? error.message : String(error)
          dropped.push({ label: head.label, reason })
          writeOfflineQueue(readOfflineQueue().filter((entry) => entry.id !== head.id))
        }
      }
      return {
        synced,
        dropped,
        remaining: readOfflineQueue().length,
      }
    } finally {
      setFlushing(false)
      inFlightFlush = null
    }
  })()

  return inFlightFlush
}
