"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useConvexConnectionState, useMutation } from "convex/react"
import { CloudOffIcon, RefreshCwIcon, WifiOffIcon } from "lucide-react"
import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  flushOfflineQueue,
  useOfflineQueue,
  type OfflineOp,
} from "@/lib/offline-queue"
import { toast } from "@/lib/toast"

/**
 * Compact network + offline queue banner mounted under AppNav.
 * Completely invisible when online, connected, and queue is empty.
 * Also drives automatic FIFO sync of queued offline mutations upon reconnect.
 */
export function ConnectionStatus() {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  if (!mounted) return null
  return <ConnectionStatusClient />
}

function ConnectionStatusClient() {
  const [browserOnline, setBrowserOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  )
  const connection = useConvexConnectionState()
  const { items, flushing } = useOfflineQueue()

  const receiveGoods = useMutation(api.lots.receiveGoods)
  const editLot = useMutation(api.lots.editLot)
  const writeOffLot = useMutation(api.lots.writeOffLot)
  const transferManual = useMutation(api.lots.transferManual)
  const splitLot = useMutation(api.lots.splitLot)

  const wasOfflineRef = useRef(false)

  useEffect(() => {
    const on = () => setBrowserOnline(true)
    const off = () => setBrowserOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])

  const executeOp = useCallback(
    async (op: OfflineOp) => {
      switch (op.kind) {
        case "receiveGoods":
          await receiveGoods({
            pointId: op.pointId as Id<"points">,
            lines: op.lines,
            deviceId: op.deviceId,
          })
          return
        case "editLot":
          await editLot({
            lotId: op.lotId as Id<"lots">,
            patch: op.patch,
          })
          return
        case "writeOffLot":
          await writeOffLot({
            lotId: op.lotId as Id<"lots">,
            qty: op.qty,
            reason: op.reason,
            deviceId: op.deviceId,
          })
          return
        case "transferManual":
          await transferManual({
            lotId: op.lotId as Id<"lots">,
            toPointId: op.toPointId as Id<"points">,
            qty: op.qty,
            deviceId: op.deviceId,
          })
          return
        case "splitLot":
          await splitLot({
            lotId: op.lotId as Id<"lots">,
            qty: op.qty,
            expiresAt: op.expiresAt,
            ...(op.madeAt ? { madeAt: op.madeAt } : {}),
          })
          return
      }
    },
    [receiveGoods, editLot, writeOffLot, transferManual, splitLot],
  )

  const triggerSync = useCallback(async () => {
    const result = await flushOfflineQueue(executeOp)
    if (result.synced > 0) {
      toast.success(
        result.synced === 1
          ? "Офлайн-изменение отправлено на сервер"
          : `Синхронизировано изменений: ${result.synced}`,
      )
    }
    for (const drop of result.dropped) {
      toast.error(`Не удалось синхронизировать: ${drop.label}`, {
        description: drop.reason,
      })
    }
  }, [executeOp])

  const connected = browserOnline && connection.isWebSocketConnected

  useEffect(() => {
    if (!connected) {
      wasOfflineRef.current = true
      return
    }
    if (items.length > 0) {
      const timer = window.setTimeout(() => {
        void triggerSync()
      }, 250)
      return () => window.clearTimeout(timer)
    }
    if (wasOfflineRef.current) {
      wasOfflineRef.current = false
      toast.success("Связь восстановлена")
    }
  }, [connected, items.length, triggerSync])

  // Nothing to show when healthy and synced.
  if (connected && items.length === 0 && !flushing) return null

  // Avoid flashing "reconnecting" during the very first initial socket handshake
  // unless the browser itself is offline or there are queued changes.
  if (
    browserOnline &&
    !connection.hasEverConnected &&
    connection.connectionRetries === 0 &&
    items.length === 0
  ) {
    return null
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto w-full max-w-4xl px-3 pt-3 sm:px-6 lg:max-w-6xl"
    >
      <Alert variant="warning" className="py-2.5">
        {!browserOnline ? (
          <WifiOffIcon />
        ) : flushing ? (
          <RefreshCwIcon className="animate-spin" />
        ) : !connection.isWebSocketConnected ? (
          <CloudOffIcon />
        ) : (
          <RefreshCwIcon />
        )}

        <AlertTitle className="text-xs sm:text-sm">
          {!browserOnline
            ? "Офлайн — показана сохранённая копия, правки отправятся при появлении сети"
            : flushing
              ? `Синхронизация изменений (${items.length})…`
              : !connection.isWebSocketConnected
                ? "Нет связи с сервером — переподключаемся…"
                : `Ожидают отправки: ${items.length}`}
        </AlertTitle>

        {items.length > 0 && (
          <AlertAction className="items-center gap-2">
            <Badge variant="warning" size="sm" className="tabular-nums">
              в очереди: {items.length}
            </Badge>
            {connected && !flushing && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void triggerSync()}
              >
                Отправить
              </Button>
            )}
          </AlertAction>
        )}
      </Alert>
    </div>
  )
}
