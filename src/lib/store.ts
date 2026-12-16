import { useEffect, useState } from "react"
import {
  useConvex,
  useMutation,
  useQuery,
} from "convex/react"
import type { OptimisticLocalStore } from "convex/browser"
import { api } from "../../convex/_generated/api"
import type { Doc, Id } from "../../convex/_generated/dataModel"
import {
  patchCachedLots,
  readCachedLots,
  readCachedPoints,
  subscribeOfflineCache,
  writeCachedLots,
  writeCachedPoints,
} from "./offline-cache"
import {
  enqueueOfflineOp,
  isOfflineTempId,
  makeOfflineTempId,
  useOfflineQueue,
} from "./offline-queue"
import type { Entry, EntryInput } from "./types"

// ---------------------------------------------------------------- local scan bus

/** Local scan bus: USB/camera scanners emit raw codes here. */
export interface ScanEvent {
  code: string
  name?: string
  category?: string
  barcode?: string
}

const scanListeners = new Set<(scan: ScanEvent) => void>()

/** Subscribe to scanned codes (USB scanner, camera button, phone). */
export function onScan(listener: (scan: ScanEvent) => void): () => void {
  scanListeners.add(listener)
  return () => scanListeners.delete(listener)
}

/** Emit a scanned code to all subscribers. */
export function dispatchScan(code: string): void {
  for (const listener of scanListeners) listener({ code })
}

// ---------------------------------------------------------------- device + point

const DEVICE_KEY = "runduk/device-id"

/** Per-device id for movement journal entries; never shown in UI. */
export function getDeviceId(): string {
  if (typeof window === "undefined") return "unknown"
  try {
    let id = window.localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = crypto.randomUUID()
      window.localStorage.setItem(DEVICE_KEY, id)
    }
    return id
  } catch {
    return "unknown"
  }
}

export const POINT_URL_EVENT = "runduk:pointchange"

/** Current point id from `?point=` (state is shared by link). */
export function getPointIdFromUrl(): string | null {
  if (typeof window === "undefined") return null
  return new URLSearchParams(window.location.search).get("point")
}

/**
 * Extract a point ID from a scanned QR code URL (e.g.
 * `https://inventory.example/scan?point=...` or `https://inventory.example/?point=...`).
 * Returns null if the scanned string is not a point QR link.
 */
export function parsePointQrUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const winLoc = typeof window !== "undefined" ? window.location : undefined
    const base = winLoc?.origin || "http://localhost"
    const url = /^https?:\/\//i.test(trimmed)
      ? new URL(trimmed)
      : trimmed.startsWith("/") || trimmed.startsWith("?")
        ? new URL(trimmed, base)
        : null
    if (!url) return null
    if (url.origin !== base) return null
    const pid = url.searchParams.get("point")?.trim()
    return pid || null
  } catch {
    return null
  }
}

/** Store the current point in the URL without a page reload. */
export function setPointIdInUrl(pointId: string): void {
  if (typeof window === "undefined") return
  const url = new URL(window.location.href)
  url.searchParams.set("point", pointId)
  window.history.replaceState({}, "", url)
  window.dispatchEvent(new Event(POINT_URL_EVENT))
}

/** Reactive current point id (follows URL + popstate). */
export function usePointId(): string | null {
  const [pointId, setPointId] = useState<string | null>(() =>
    getPointIdFromUrl(),
  )

  useEffect(() => {
    const sync = () => setPointId(getPointIdFromUrl())
    window.addEventListener("popstate", sync)
    window.addEventListener(POINT_URL_EVENT, sync)
    return () => {
      window.removeEventListener("popstate", sync)
      window.removeEventListener(POINT_URL_EVENT, sync)
    }
  }, [])

  return pointId
}

// ---------------------------------------------------------------- types

export interface Point {
  _id: string
  name: string
  createdAt: number
}

/** Convex `lots` document — generated type. */
export type LotDoc = Doc<"lots">

/** Table row: Entry-compatible plus quantity and owning point. */
export interface LotRow extends Entry {
  pointId: string
  qty: number
}

function toLotRow(doc: LotDoc): LotRow {
  return {
    id: doc._id,
    pointId: doc.pointId,
    name: doc.name,
    category: doc.category ?? "",
    madeAt: doc.madeAt ?? "",
    expiresAt: doc.expiresAt,
    barcode: doc.barcode ?? "",
    createdAt: doc.createdAt ?? 0,
    qty: doc.qty ?? 1,
  }
}

// ---------------------------------------------------------------- queries

function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  )
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])
  return online
}

function useOfflineCacheVersion(): number {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    return subscribeOfflineCache(() => setVersion((v) => v + 1))
  }, [])
  return version
}

/** All points. Falls back to the last cached snapshot while offline/loading. */
export function usePoints(): Point[] | undefined {
  const data = useQuery(api.points.listPoints, {}) as Point[] | undefined
  useEffect(() => {
    if (data !== undefined) writeCachedPoints(data)
  }, [data])
  if (data !== undefined) return data
  return readCachedPoints()
}

/** All lots of a point, sorted by `expiresAt` ascending (with offline snapshot fallback). */
export function useLots(pointId: string | null): LotRow[] | undefined {
  const cacheVersion = useOfflineCacheVersion()
  const { items: queued } = useOfflineQueue()
  const data = useQuery(
    api.lots.listLotsByPoint,
    pointId ? { pointId: pointId as Id<"points"> } : "skip",
  ) as LotDoc[] | undefined

  const hasPendingForPoint =
    pointId !== null && queued.some((entry) => entry.op.pointId === pointId)

  useEffect(() => {
    if (!pointId || data === undefined || hasPendingForPoint) return
    writeCachedLots(pointId, data.map(toLotRow))
  }, [pointId, data, hasPendingForPoint])

  if (!pointId) return undefined
  if (hasPendingForPoint) {
    // While offline edits for this point are waiting to flush, show the local
    // patched snapshot so edits remain visible even across reconnect ticks.
    void cacheVersion
    return readCachedLots(pointId) ?? (data ? data.map(toLotRow) : undefined)
  }
  if (data !== undefined) return data.map(toLotRow)
  void cacheVersion
  return readCachedLots(pointId)
}

// ---------------------------------------------------------------- optimistic helpers

let tempSeq = 0

function tempLotId(): string {
  return `optimistic-${Date.now()}-${(tempSeq += 1)}`
}

function patchLots(
  local: OptimisticLocalStore,
  pointId: string,
  fn: (prev: LotDoc[]) => LotDoc[],
): void {
  const pid = pointId as Id<"points">
  const prev = local.getQuery(api.lots.listLotsByPoint, { pointId: pid }) as
    | LotDoc[]
    | undefined
  if (prev === undefined) return
  local.setQuery(api.lots.listLotsByPoint, { pointId: pid }, fn(prev))
}

function sameKey(
  a: Pick<LotDoc, "name" | "barcode" | "expiresAt">,
  b: Pick<LotDoc, "name" | "barcode" | "expiresAt">,
): boolean {
  return (
    a.name === b.name &&
    (a.barcode ?? "") === (b.barcode ?? "") &&
    a.expiresAt === b.expiresAt
  )
}

// ---------------------------------------------------------------- actions

export interface LotActions {
  add: (input: EntryInput & { qty?: number }) => Promise<void>
  addMany: (inputs: EntryInput[]) => Promise<void>
  update: (id: string, input: EntryInput) => Promise<void>
  /** Write off the whole lot (delete row). */
  remove: (id: string, qty: number) => Promise<void>
  writeOff: (id: string, qty: number, reason?: string) => Promise<void>
  transfer: (id: string, toPointId: string, qty: number) => Promise<void>
  /** Move `qty` units of the lot to a new lot on the same point with another expiry. */
  split: (id: string, qty: number, expiresAt: string, madeAt?: string) => Promise<void>
  /** Bulk-receive parsed lots in chunks (Excel import, round-trip of export). */
  importLots: (
    inputs: (EntryInput & { qty?: number })[],
    meta: { fileHash: string; fileName: string },
  ) => Promise<{ imported: number; skipped: number }>
}

function useConvexSocketConnected(): boolean {
  const convex = useConvex()
  const [connected, setConnected] = useState(true)
  useEffect(() => {
    // Only touch connectionState() on the client (Node 20 SSR has no global WebSocket).
    setConnected(convex.connectionState().isWebSocketConnected)
    return convex.subscribeToConnectionState((state) => {
      setConnected(state.isWebSocketConnected)
    })
  }, [convex])
  return connected
}

/** Mutations against the current point, with optimistic patches. */
export function useLotActions(pointId: string | null): LotActions {
  const receiveGoods = useMutation(api.lots.receiveGoods).withOptimisticUpdate(
    (local, args) => {
      const pid = args.pointId as string | undefined
      if (!pid) return
      const pidId = pid as Id<"points">
      const prev = local.getQuery(api.lots.listLotsByPoint, {
        pointId: pidId,
      }) as LotDoc[] | undefined
      if (prev === undefined) return
      const next = [...prev]
      for (const line of (args.lines ?? []) as LotDoc[]) {
        const idx = next.findIndex((lot) => sameKey(lot, line))
        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            qty: (next[idx].qty || 0) + (line.qty || 1),
          }
        } else {
          next.push({
            _id: tempLotId() as never,
            _creationTime: Date.now(),
            pointId: pidId,
            name: line.name,
            category: line.category ?? "",
            barcode: line.barcode ?? "",
            madeAt: line.madeAt,
            expiresAt: line.expiresAt,
            qty: line.qty || 1,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
        }
      }
      next.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
      local.setQuery(api.lots.listLotsByPoint, { pointId: pidId }, next)
    },
  )

  const editLot = useMutation(api.lots.editLot).withOptimisticUpdate(
    (local, args) => {
      if (!pointId) return
      patchLots(local, pointId, (prev) =>
        prev.map((lot) =>
          lot._id === (args.lotId as string)
            ? { ...lot, ...(args.patch as Partial<LotDoc>) }
            : lot,
        ),
      )
    },
  )

  const writeOffLot = useMutation(api.lots.writeOffLot).withOptimisticUpdate(
    (local, args) => {
      if (!pointId) return
      const lotId = args.lotId as string
      const qty = (args.qty as number | undefined) ?? 1
      patchLots(local, pointId, (prev) =>
        prev
          .map((lot) =>
            lot._id === lotId ? { ...lot, qty: lot.qty - qty } : lot,
          )
          .filter((lot) => lot.qty > 0),
      )
    },
  )

  const transferManual = useMutation(
    api.lots.transferManual,
  ).withOptimisticUpdate((local, args) => {
    if (!pointId) return
    const lotId = args.lotId as string
    const qty = (args.qty as number | undefined) ?? 1
    patchLots(local, pointId, (prev) =>
      prev
        .map((lot) =>
          lot._id === lotId ? { ...lot, qty: lot.qty - qty } : lot,
        )
        .filter((lot) => lot.qty > 0),
    )
  })

  const splitLot = useMutation(api.lots.splitLot).withOptimisticUpdate(
    (local, args) => {
      if (!pointId) return
      const lotId = args.lotId as string
      const qty = (args.qty as number | undefined) ?? 1
      const expiresAt = args.expiresAt as string
      patchLots(local, pointId, (prev) => {
        const lot = prev.find((entry) => entry._id === lotId)
        if (!lot) return prev
        const probe: LotDoc = {
          ...(lot as object),
          expiresAt,
        } as LotDoc
        const next = prev
          .map((entry) =>
            entry._id === lotId ? { ...entry, qty: entry.qty - qty } : entry,
          )
          .filter((entry) => entry.qty > 0)
        const idx = next.findIndex((entry) => sameKey(entry, probe))
        if (idx >= 0) {
          next[idx] = { ...next[idx], qty: next[idx].qty + qty }
        } else {
          next.push({
            ...lot,
            _id: tempLotId() as never,
            expiresAt,
            madeAt: (args.madeAt as string | undefined) ?? lot.madeAt,
            qty,
            updatedAt: Date.now(),
          })
        }
        next.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
        return next
      })
    },
  )

  const importLotsMutation = useMutation(api.lots.importLots)
  const browserOnline = useBrowserOnline()
  const socketConnected = useConvexSocketConnected()
  const isOffline = !browserOnline || !socketConnected

  function needPoint(): Id<"points"> {
    if (!pointId) throw new Error("Точка не выбрана")
    return pointId as Id<"points">
  }

  return {
    async add(input) {
      const pid = needPoint()
      const line = {
        name: input.name,
        category: input.category,
        barcode: input.barcode ?? "",
        madeAt: input.madeAt,
        expiresAt: input.expiresAt,
        qty: input.qty ?? 1,
      }
      const deviceId = getDeviceId()
      if (isOffline) {
        enqueueOfflineOp(
          { kind: "receiveGoods", pointId: pid, lines: [line], deviceId },
          `Добавить «${line.name}»`,
        )
        patchCachedLots(pid, (prev) => {
          const next = [...prev]
          const idx = next.findIndex(
            (lot) =>
              lot.name === line.name &&
              (lot.barcode ?? "") === line.barcode &&
              lot.expiresAt === line.expiresAt,
          )
          if (idx >= 0) {
            next[idx] = { ...next[idx], qty: next[idx].qty + line.qty }
          } else {
            next.push({
              id: makeOfflineTempId(),
              pointId: pid,
              name: line.name,
              category: line.category,
              barcode: line.barcode,
              madeAt: line.madeAt,
              expiresAt: line.expiresAt,
              qty: line.qty,
              createdAt: Date.now(),
            })
          }
          return next
        })
        return
      }
      await receiveGoods({
        pointId: pid,
        lines: [line],
        deviceId,
      })
    },

    async addMany(inputs) {
      if (inputs.length === 0) return
      const pid = needPoint()
      const lines = inputs.map((input) => ({
        name: input.name,
        category: input.category,
        barcode: input.barcode ?? "",
        madeAt: input.madeAt,
        expiresAt: input.expiresAt,
        qty: 1,
      }))
      const deviceId = getDeviceId()
      if (isOffline) {
        enqueueOfflineOp(
          { kind: "receiveGoods", pointId: pid, lines, deviceId },
          `Добавить ${lines.length} поз.`,
        )
        patchCachedLots(pid, (prev) => {
          const next = [...prev]
          for (const line of lines) {
            const idx = next.findIndex(
              (lot) =>
                lot.name === line.name &&
                (lot.barcode ?? "") === line.barcode &&
                lot.expiresAt === line.expiresAt,
            )
            if (idx >= 0) {
              next[idx] = { ...next[idx], qty: next[idx].qty + line.qty }
            } else {
              next.push({
                id: makeOfflineTempId(),
                pointId: pid,
                name: line.name,
                category: line.category,
                barcode: line.barcode,
                madeAt: line.madeAt,
                expiresAt: line.expiresAt,
                qty: line.qty,
                createdAt: Date.now(),
              })
            }
          }
          return next
        })
        return
      }
      await receiveGoods({
        pointId: pid,
        lines,
        deviceId,
      })
    },

    async update(id, input) {
      const pid = needPoint()
      const patch = {
        name: input.name,
        category: input.category,
        madeAt: input.madeAt,
        expiresAt: input.expiresAt,
      }
      if (isOffline) {
        if (isOfflineTempId(id)) {
          throw new Error("Запись ещё не синхронизирована — дождитесь сети")
        }
        enqueueOfflineOp(
          { kind: "editLot", pointId: pid, lotId: id, patch },
          `Изменить «${input.name}»`,
        )
        patchCachedLots(pid, (prev) =>
          prev.map((lot) => (lot.id === id ? { ...lot, ...patch } : lot)),
        )
        return
      }
      await editLot({
        lotId: id as Id<"lots">,
        patch,
      })
    },

    async remove(id, qty) {
      const pid = needPoint()
      const deviceId = getDeviceId()
      if (isOffline) {
        if (isOfflineTempId(id)) {
          throw new Error("Запись ещё не синхронизирована — дождитесь сети")
        }
        enqueueOfflineOp(
          {
            kind: "writeOffLot",
            pointId: pid,
            lotId: id,
            qty,
            reason: "удалено из списка",
            deviceId,
          },
          `Удалить ${qty} шт`,
        )
        patchCachedLots(pid, (prev) =>
          prev
            .map((lot) => (lot.id === id ? { ...lot, qty: lot.qty - qty } : lot))
            .filter((lot) => lot.qty > 0),
        )
        return
      }
      await writeOffLot({
        lotId: id as Id<"lots">,
        qty,
        reason: "удалено из списка",
        deviceId,
      })
    },

    async writeOff(id, qty, reason) {
      const pid = needPoint()
      const deviceId = getDeviceId()
      const finalReason = reason ?? "списание"
      if (isOffline) {
        if (isOfflineTempId(id)) {
          throw new Error("Запись ещё не синхронизирована — дождитесь сети")
        }
        enqueueOfflineOp(
          {
            kind: "writeOffLot",
            pointId: pid,
            lotId: id,
            qty,
            reason: finalReason,
            deviceId,
          },
          `Списать ${qty} шт`,
        )
        patchCachedLots(pid, (prev) =>
          prev
            .map((lot) => (lot.id === id ? { ...lot, qty: lot.qty - qty } : lot))
            .filter((lot) => lot.qty > 0),
        )
        return
      }
      await writeOffLot({
        lotId: id as Id<"lots">,
        qty,
        reason: finalReason,
        deviceId,
      })
    },

    async transfer(id, toPointId, qty) {
      const pid = needPoint()
      const deviceId = getDeviceId()
      if (isOffline) {
        if (isOfflineTempId(id)) {
          throw new Error("Запись ещё не синхронизирована — дождитесь сети")
        }
        enqueueOfflineOp(
          {
            kind: "transferManual",
            pointId: pid,
            lotId: id,
            toPointId,
            qty,
            deviceId,
          },
          `Переместить ${qty} шт`,
        )
        patchCachedLots(pid, (prev) =>
          prev
            .map((lot) => (lot.id === id ? { ...lot, qty: lot.qty - qty } : lot))
            .filter((lot) => lot.qty > 0),
        )
        return
      }
      await transferManual({
        lotId: id as Id<"lots">,
        toPointId: toPointId as Id<"points">,
        qty,
        deviceId,
      })
    },

    async split(id, qty, expiresAt, madeAt) {
      const pid = needPoint()
      if (isOffline) {
        if (isOfflineTempId(id)) {
          throw new Error("Запись ещё не синхронизирована — дождитесь сети")
        }
        enqueueOfflineOp(
          {
            kind: "splitLot",
            pointId: pid,
            lotId: id,
            qty,
            expiresAt,
            ...(madeAt ? { madeAt } : {}),
          },
          `Разделить ${qty} шт`,
        )
        patchCachedLots(pid, (prev) => {
          const lot = prev.find((entry) => entry.id === id)
          if (!lot) return prev
          const next = prev
            .map((entry) =>
              entry.id === id ? { ...entry, qty: entry.qty - qty } : entry,
            )
            .filter((entry) => entry.qty > 0)
          next.push({
            ...lot,
            id: makeOfflineTempId(),
            expiresAt,
            madeAt: madeAt ?? lot.madeAt,
            qty,
          })
          return next
        })
        return
      }
      await splitLot({
        lotId: id as Id<"lots">,
        qty,
        expiresAt,
        ...(madeAt ? { madeAt } : {}),
      })
    },

    async importLots(inputs, meta) {
      const point = needPoint()
      let skipped = 0
      const cleaned = inputs
        .map((input) => ({
          name: input.name.trim(),
          category: input.category ?? "",
          barcode: input.barcode ?? "",
          madeAt: input.madeAt || "",
          expiresAt: input.expiresAt,
          qty: Math.max(1, Math.floor(input.qty ?? 1) || 1),
        }))
        .filter((input) => {
          const ok = input.name && input.expiresAt
          if (!ok) skipped += 1
          return ok
        })
      if (cleaned.length === 0) return { imported: 0, skipped }
      // Chunked: one mutation for 5k rows can blow Convex arg limits.
      // Per-chunk fileHash suffix — re-import still fails on chunk 0.
      const CHUNK = 500
      let total = 0
      for (let i = 0; i < cleaned.length; i += CHUNK) {
        const slice = cleaned.slice(i, i + CHUNK)
        const part = await importLotsMutation({
          pointId: point,
          lines: slice,
          deviceId: getDeviceId(),
          fileHash: `${meta.fileHash}:${i / CHUNK}`,
          fileName: meta.fileName,
        })
        total += (part as unknown as number) || slice.length
      }
      return { imported: total, skipped }
    },
  }
}

// ----------------------------------------------------------------
