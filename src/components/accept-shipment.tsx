"use client"

import { Fragment, useMemo, useState } from "react"
import { useMutation, useQuery } from "convex/react"
import {
  PackageCheckIcon,
  PackageSearchIcon,
  SplitIcon,
  TruckIcon,
  XIcon,
} from "lucide-react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { DateInput } from "@/components/date-input"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatDate, isValidLocal } from "@/lib/dates"
import { getDeviceId } from "@/lib/store"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"

export interface ShipmentLineDoc {
  name: string
  barcode: string
  category?: string
  expiresAt: string
  qty: number
}

export interface ShipmentDoc {
  _id: Id<"shipments">
  fromPointId: Id<"points">
  fromPointName: string
  toPointId: Id<"points">
  toPointName: string
  status: "in_transit" | "accepted" | "cancelled"
  windowDays: number
  lines: ShipmentLineDoc[]
  createdAt: number
}

function shipmentTotals(shipment: ShipmentDoc) {
  return {
    lines: shipment.lines.length,
    qty: shipment.lines.reduce((acc, l) => acc + l.qty, 0),
  }
}

function InboundBanner({ pointId }: { pointId: string }) {
  const shipments = useQuery(api.shipments.listInTransit, {
    pointId: pointId as Id<"points">,
  }) as ShipmentDoc[] | undefined
  const [openShipmentId, setOpenShipmentId] = useState<string | null>(null)
  if (!shipments || shipments.length === 0) return null

  return (
    <div className="mb-3">
      <Alert variant="info">
        <TruckIcon />
        <AlertTitle>
          В пути: {shipments.length}{" "}
          {shipments.length === 1 ? "накладная" : "накладных"},{" "}
          {shipments.reduce((acc, s) => acc + shipmentTotals(s).qty, 0)} шт
        </AlertTitle>
        <AlertAction className="flex-wrap gap-1.5">
          {shipments.map((shipment) => {
            const totals = shipmentTotals(shipment)
            return (
              <Button
                key={shipment._id}
                variant="outline"
                size="xs"
                onClick={() => setOpenShipmentId(shipment._id)}
              >
                <PackageCheckIcon />
                {formatDate(
                  new Date(shipment.createdAt).toISOString().slice(0, 10),
                )}{" "}
                · {totals.lines} поз. — Принять
              </Button>
            )
          })}
        </AlertAction>
      </Alert>

      {shipments.map((shipment) => (
        <AcceptDialog
          key={shipment._id}
          shipment={shipment}
          open={openShipmentId === shipment._id}
          onOpenChange={(open) => {
            if (!open) setOpenShipmentId(null)
          }}
        />
      ))}
    </div>
  )
}

function OutboundBanner({ pointId }: { pointId: string }) {
  const shipments = useQuery(api.shipments.listOutTransit, {
    pointId: pointId as Id<"points">,
  }) as ShipmentDoc[] | undefined
  const cancelShipment = useMutation(api.shipments.cancelShipment)
  const [busy, setBusy] = useState(false)

  if (!shipments || shipments.length === 0) return null

  async function cancel(shipment: ShipmentDoc) {
    setBusy(true)
    try {
      await cancelShipment({ shipmentId: shipment._id, deviceId: getDeviceId() })
      toast.success("Накладная отменена — товар возвращён на точку-отправителя")
    } catch (error) {
      console.error("Cancel failed:", error)
      toast.error("Не удалось отменить накладную")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-3">
      <Alert>
        <PackageSearchIcon />
        <AlertTitle>
          Отправлено и ждёт приёмки: {shipments.length}{" "}
          {shipments.length === 1 ? "накладная" : "накладных"},{" "}
          {shipments.reduce((acc, s) => acc + shipmentTotals(s).qty, 0)} шт
        </AlertTitle>
        <AlertDescription>
          Товар уже снят с этой точки и появится на получателе после приёмки.
          <div className="flex flex-wrap gap-2 pt-1">
            {shipments.map((shipment) => (
              <div
                key={shipment._id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-xs"
              >
                <span className="font-medium text-foreground">
                  → «{shipment.toPointName}»
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {formatDate(
                    new Date(shipment.createdAt).toISOString().slice(0, 10),
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-destructive-foreground hover:bg-destructive/10"
                  disabled={busy}
                  onClick={() => void cancel(shipment)}
                >
                  Отменить
                </Button>
              </div>
            ))}
          </div>
        </AlertDescription>
      </Alert>
    </div>
  )
}

function AcceptDialog({
  shipment,
  open,
  onOpenChange,
}: {
  shipment: ShipmentDoc
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const acceptShipment = useMutation(api.shipments.acceptShipment)
  const cancelShipment = useMutation(api.shipments.cancelShipment)
  const [actualQty, setActualQty] = useState<Record<number, number>>({})
  const [actualExpiry, setActualExpiry] = useState<Record<number, string>>({})
  const [extras, setExtras] = useState<
    { id: number; lineIndex: number; qty: number; expiresAt: string }[]
  >([])
  const [saving, setSaving] = useState(false)

  const initial = useMemo(() => {
    const record: Record<number, number> = {}
    shipment.lines.forEach((line, i) => {
      record[i] = line.qty
    })
    return record
  }, [shipment._id]) // eslint-disable-line react-hooks/exhaustive-deps

  const effectiveQty = (i: number) => actualQty[i] ?? initial[i] ?? 0
  const effectiveExpiry = (i: number) =>
    actualExpiry[i] ?? shipment.lines[i]?.expiresAt ?? ""
  const extrasOf = (i: number) => extras.filter((e) => e.lineIndex === i)
  const changed = useMemo(
    () =>
      shipment.lines.some(
        (line, i) =>
          (actualQty[i] !== undefined && actualQty[i] !== line.qty) ||
          (actualExpiry[i] !== undefined &&
            actualExpiry[i] !== line.expiresAt),
      ) || extras.length > 0,
    [actualQty, actualExpiry, extras, shipment.lines],
  )

  function addExtra(lineIndex: number) {
    const line = shipment.lines[lineIndex]
    if (!line) return
    const alreadyAllocated =
      effectiveQty(lineIndex) +
      extrasOf(lineIndex).reduce((sum, extra) => sum + extra.qty, 0)
    const rest = line.qty - alreadyAllocated
    if (rest <= 0) {
      toast.error(
        `«${line.name}»: всё заявленное количество уже распределено — уменьшите строку, чтобы выделить ещё партию`,
      )
      return
    }
    setExtras((prev) => [
      ...prev,
      {
        id: Date.now() + prev.length,
        lineIndex,
        qty: rest,
        expiresAt: line.expiresAt,
      },
    ])
  }

  function removeExtra(id: number) {
    setExtras((prev) => prev.filter((e) => e.id !== id))
  }

  function patchExtra(
    id: number,
    patch: Partial<{ qty: number; expiresAt: string }>,
  ) {
    setExtras((prev) =>
      prev.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    )
  }

  function validate(): string | null {
    for (let i = 0; i < shipment.lines.length; i++) {
      const line = shipment.lines[i]
      if (!line) continue
      const expiry = effectiveExpiry(i)
      if (effectiveQty(i) > 0 && !isValidLocal(expiry)) {
        return `«${line.name}»: укажите срок годности`
      }
      let sum = effectiveQty(i)
      for (const extra of extrasOf(i)) {
        if (extra.qty > 0 && !isValidLocal(extra.expiresAt)) {
          return `«${line.name}»: укажите срок годности для второй партии`
        }
        sum += extra.qty
      }
      if (sum < 0)
        return `«${line.name}»: количество не может быть отрицательным`
      if (sum > line.qty) {
        return `«${line.name}»: принято ${sum} из ${line.qty} заявленных — больше заявленного нельзя`
      }
    }
    return null
  }

  async function accept() {
    const problem = validate()
    if (problem) {
      toast.error(problem)
      return
    }
    setSaving(true)
    try {
      const actual: ShipmentLineDoc[] = shipment.lines
        .map((line, i) => ({
          name: line.name,
          barcode: line.barcode,
          ...(line.category ? { category: line.category } : {}),
          expiresAt: effectiveExpiry(i),
          qty: effectiveQty(i),
        }))
        .filter((line) => line.qty > 0)
      for (const extra of extras) {
        if (extra.qty <= 0) continue
        const source = shipment.lines[extra.lineIndex]
        if (!source) continue
        actual.push({
          name: source.name,
          barcode: source.barcode,
          ...(source.category ? { category: source.category } : {}),
          expiresAt: extra.expiresAt,
          qty: extra.qty,
        })
      }
      await acceptShipment({
        shipmentId: shipment._id,
        actual,
        deviceId: getDeviceId(),
      })
      const diffs = actual.filter((l) => {
        const claimed = shipment.lines.find(
          (c) => c.name === l.name && c.barcode === l.barcode,
        )
        return claimed
          ? l.qty !== claimed.qty || l.expiresAt !== claimed.expiresAt
          : false
      })
      toast.success(
        diffs.length > 0
          ? `Принято (расхождение: ${diffs.length} поз.)`
          : "Накладная принята",
      )
      onOpenChange(false)
    } catch (error) {
      console.error("Accept failed:", error)
      toast.error("Не удалось принять накладную")
    } finally {
      setSaving(false)
    }
  }

  async function cancel() {
    setSaving(true)
    try {
      await cancelShipment({ shipmentId: shipment._id, deviceId: getDeviceId() })
      toast.success("Накладная отменена — товар возвращён на точку-отправителя")
      onOpenChange(false)
    } catch (error) {
      console.error("Cancel failed:", error)
      toast.error("Не удалось отменить накладную")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Принять с «{shipment.fromPointName}»</DialogTitle>
          <DialogDescription>
            Накладная от{" "}
            {formatDate(new Date(shipment.createdAt).toISOString().slice(0, 10))}.
            Проверьте фактическое количество и срок — расхождение запишется в
            журнал.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Товар</TableHead>
                <TableHead className="text-xs">Годен до</TableHead>
                <TableHead className="text-xs">Заявлено</TableHead>
                <TableHead className="text-xs">Принято</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shipment.lines.map((line, i) => {
                const expiryChanged = effectiveExpiry(i) !== line.expiresAt
                return (
                  <Fragment key={`${i}-${line.barcode}-${line.expiresAt}`}>
                    <TableRow>
                      <TableCell className="max-w-52 whitespace-normal font-medium">
                        <span className="mr-1.5 text-xs tabular-nums text-muted-foreground">
                          {i + 1}.
                        </span>
                        {line.name}
                      </TableCell>
                      <TableCell>
                        <DateInput
                          size="sm"
                          value={effectiveExpiry(i)}
                          onChange={(iso) =>
                            setActualExpiry((prev) => ({ ...prev, [i]: iso }))
                          }
                          ariaLabel={`Срок годности «${line.name}»`}
                          className={cn(
                            "w-32 bg-background",
                            expiryChanged && "border-primary",
                          )}
                        />
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary" size="sm" className="tabular-nums">
                          ×{line.qty}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Input
                            type="number"
                            size="sm"
                            min={0}
                            max={line.qty}
                            value={effectiveQty(i)}
                            onChange={(e) => {
                              const value = Number(e.target.value)
                              setActualQty((prev) => ({
                                ...prev,
                                [i]: Number.isNaN(value) ? 0 : value,
                              }))
                            }}
                            className={cn(
                              "w-20 bg-background [&_input]:text-right [&_input]:tabular-nums",
                              effectiveQty(i) !== line.qty && "border-primary",
                            )}
                          />
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            title="Добавить вторую партию с другим сроком"
                            aria-label={`Разделить «${line.name}» на две партии`}
                            onClick={() => addExtra(i)}
                          >
                            <SplitIcon />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {extrasOf(i).map((extra) => (
                      <TableRow key={extra.id} className="bg-muted/30">
                        <TableCell className="pl-6 text-xs text-muted-foreground">
                          вторая партия · тот же товар
                        </TableCell>
                        <TableCell>
                          <DateInput
                            size="sm"
                            value={extra.expiresAt}
                            onChange={(iso) =>
                              patchExtra(extra.id, { expiresAt: iso })
                            }
                            ariaLabel={`Срок второй партии «${line.name}»`}
                            className="w-32 bg-background"
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          —
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Input
                              type="number"
                              size="sm"
                              min={0}
                              max={line.qty}
                              value={extra.qty}
                              onChange={(e) => {
                                const value = Number(e.target.value)
                                patchExtra(extra.id, {
                                  qty: Number.isNaN(value) ? 0 : value,
                                })
                              }}
                              className="w-20 bg-background [&_input]:text-right [&_input]:tabular-nums"
                            />
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              title="Убрать вторую партию"
                              aria-label="Убрать вторую партию"
                              onClick={() => removeExtra(extra.id)}
                            >
                              <XIcon />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>

          {changed && (
            <p className="text-xs text-muted-foreground">
              Есть изменения фактических количеств — расхождение запишется в
              журнал.
            </p>
          )}
        </DialogPanel>

        <DialogFooter className="sm:justify-between">
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={saving}
            onClick={() => void cancel()}
          >
            Отменить поставку
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogClose render={<Button variant="ghost" disabled={saving} />}>
              Позже
            </DialogClose>
            <Button loading={saving} onClick={() => void accept()}>
              <PackageCheckIcon />
              Принять одной кнопкой
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

export function AcceptBanner({ pointId }: { pointId: string }) {
  return (
    <>
      <InboundBanner key={pointId} pointId={pointId} />
      <OutboundBanner key={`out-${pointId}`} pointId={pointId} />
    </>
  )
}
