"use client"

import { useEffect, useMemo, useState } from "react"
import { InfoIcon } from "lucide-react"

import { DateInput } from "@/components/date-input"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
import { Label } from "@/components/ui/label"
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "@/components/ui/number-field"
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatDate, isValidLocal, parseAnyDateToISO } from "@/lib/dates"
import { usePoints, type LotActions, type LotRow } from "@/lib/store"
import { toast } from "@/lib/toast"

// ---------------------------------------------------------------- transfer

export function TransferDialog({
  lot,
  actions,
  open,
  onOpenChange,
}: {
  lot: LotRow
  actions: LotActions
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const points = usePoints()
  const [toPointId, setToPointId] = useState<string | null>(null)
  const [qty, setQty] = useState(lot.qty)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setQty(lot.qty)
      setToPointId(null)
    }
  }, [open, lot.qty])

  const targets = useMemo(
    () => (points ?? []).filter((point) => point._id !== lot.pointId),
    [points, lot.pointId],
  )
  const targetItems = useMemo(
    () => targets.map((point) => ({ value: point._id, label: point.name })),
    [targets],
  )

  async function submit() {
    if (!toPointId) {
      toast.error("Выберите точку назначения")
      return
    }
    if (!Number.isInteger(qty) || qty <= 0 || qty > lot.qty) {
      toast.error(`Количество — от 1 до ${lot.qty}`)
      return
    }
    setSaving(true)
    try {
      await actions.transfer(lot.id, toPointId, qty)
      toast.success(
        `Перемещено: ${qty} шт «${lot.name}» на «${targets.find((p) => p._id === toPointId)?.name ?? "точку"}»`,
      )
      onOpenChange(false)
    } catch (error) {
      console.error("Transfer failed:", error)
      toast.error("Не удалось переместить")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Переместить</DialogTitle>
          <DialogDescription>
            «{lot.name}» · на точке {lot.qty} шт · до {formatDate(lot.expiresAt)}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-4">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Точка назначения
            </Label>
            <Select
              items={targetItems}
              value={toPointId}
              onValueChange={setToPointId}
              disabled={targets.length === 0}
            >
              <SelectTrigger className="w-full bg-background">
                <SelectValue placeholder="Выберите точку" />
              </SelectTrigger>
              <SelectPopup>
                {targetItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Количество</Label>
            <NumberField
              value={qty}
              min={1}
              max={lot.qty}
              onValueChange={(next) => setQty(next ?? 1)}
            >
              <NumberFieldGroup className="bg-background">
                <NumberFieldDecrement aria-label="Уменьшить" />
                <NumberFieldInput aria-label="Количество" />
                <NumberFieldIncrement aria-label="Увеличить" />
              </NumberFieldGroup>
            </NumberField>
          </div>

          {targets.length === 0 && (
            <Alert>
              <InfoIcon />
              <AlertDescription>
                Других точек пока нет — создайте на странице «Точки».
              </AlertDescription>
            </Alert>
          )}
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={saving} />}>
            Отмена
          </DialogClose>
          <Button
            loading={saving}
            disabled={targets.length === 0}
            onClick={() => void submit()}
          >
            Переместить
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

// ---------------------------------------------------------------- write-off

export function WriteOffDialog({
  lot,
  actions,
  open,
  onOpenChange,
}: {
  lot: LotRow
  actions: LotActions
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [qty, setQty] = useState(lot.qty)
  const [reason, setReason] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setQty(lot.qty)
      setReason("")
    }
  }, [open, lot.qty])

  async function submit() {
    if (!Number.isInteger(qty) || qty <= 0 || qty > lot.qty) {
      toast.error(`Количество — от 1 до ${lot.qty}`)
      return
    }
    setSaving(true)
    try {
      await actions.writeOff(lot.id, qty, reason.trim() || "списание")
      toast.success(`Списано: ${qty} шт «${lot.name}»`)
      onOpenChange(false)
    } catch (error) {
      console.error("Write-off failed:", error)
      toast.error("Не удалось списать")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Списать</DialogTitle>
          <DialogDescription>
            «{lot.name}» · на точке {lot.qty} шт · до {formatDate(lot.expiresAt)}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-4">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">Количество</Label>
            <NumberField
              value={qty}
              min={1}
              max={lot.qty}
              onValueChange={(next) => setQty(next ?? 1)}
            >
              <NumberFieldGroup className="bg-background">
                <NumberFieldDecrement aria-label="Уменьшить" />
                <NumberFieldInput aria-label="Количество" />
                <NumberFieldIncrement aria-label="Увеличить" />
              </NumberFieldGroup>
            </NumberField>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="writeoff-reason" className="text-xs text-muted-foreground">
              Причина (попадёт в журнал)
            </Label>
            <Input
              id="writeoff-reason"
              value={reason}
              placeholder="Просрочка, бой, порча…"
              onChange={(e) => setReason(e.target.value)}
              className="bg-background"
            />
          </div>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={saving} />}>
            Отмена
          </DialogClose>
          <Button
            variant="destructive"
            loading={saving}
            onClick={() => void submit()}
          >
            Списать
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

// ---------------------------------------------------------------- split

export type LotDialogKind = "transfer" | "writeoff" | "split" | null

export function LotDialogs({
  kind,
  lot,
  actions,
  onClose,
}: {
  kind: LotDialogKind
  lot: LotRow
  actions: LotActions
  onClose: () => void
}) {
  const open = kind !== null
  const onOpenChange = (next: boolean) => {
    if (!next) onClose()
  }
  return (
    <>
      {kind === "transfer" && (
        <TransferDialog
          lot={lot}
          actions={actions}
          open={open}
          onOpenChange={onOpenChange}
        />
      )}
      {kind === "writeoff" && (
        <WriteOffDialog
          lot={lot}
          actions={actions}
          open={open}
          onOpenChange={onOpenChange}
        />
      )}
      {kind === "split" && (
        <SplitDialog
          lot={lot}
          actions={actions}
          open={open}
          onOpenChange={onOpenChange}
        />
      )}
    </>
  )
}

export function SplitDialog({
  lot,
  actions,
  open,
  onOpenChange,
}: {
  lot: LotRow
  actions: LotActions
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [qty, setQty] = useState(1)
  const [expiresAt, setExpiresAt] = useState("")
  const [madeAt, setMadeAt] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setQty(1)
      setExpiresAt("")
      setMadeAt(lot.madeAt || "")
    }
  }, [open, lot.madeAt])

  const disabled = lot.qty < 2

  async function submit() {
    if (!Number.isInteger(qty) || qty < 1 || qty >= lot.qty) {
      toast.error(`Количество — от 1 до ${lot.qty - 1}`)
      return
    }
    const parsedExp =
      parseAnyDateToISO(expiresAt) || (isValidLocal(expiresAt) ? expiresAt : null)
    if (!parsedExp) {
      toast.error("Укажите новый срок годности")
      return
    }
    if (parsedExp === lot.expiresAt) {
      toast.error("Срок совпадает с текущим — ничего не разделится")
      return
    }
    setSaving(true)
    try {
      await actions.split(lot.id, qty, parsedExp, madeAt || undefined)
      toast.success(
        `«${lot.name}» разделён: ${lot.qty - qty} шт до ${formatDate(lot.expiresAt)}, ${qty} шт до ${formatDate(parsedExp)}`,
      )
      onOpenChange(false)
    } catch (error) {
      console.error("Split failed:", error)
      toast.error("Не удалось разделить партию")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Разделить по срокам</DialogTitle>
          <DialogDescription>
            «{lot.name}» · на точке {lot.qty} шт · до {formatDate(lot.expiresAt)}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-4">
          {disabled && (
            <Alert variant="warning">
              <InfoIcon />
              <AlertDescription>
                Разделить можно только партию от 2 шт.
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">
                В новую партию
              </Label>
              <NumberField
                value={qty}
                min={1}
                max={Math.max(lot.qty - 1, 1)}
                disabled={disabled}
                onValueChange={(next) => setQty(next ?? 1)}
              >
                <NumberFieldGroup className="bg-background">
                  <NumberFieldDecrement aria-label="Уменьшить" />
                  <NumberFieldInput aria-label="Количество в новую партию" />
                  <NumberFieldIncrement aria-label="Увеличить" />
                </NumberFieldGroup>
              </NumberField>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">
                Новый срок
              </Label>
              <DateInput
                value={expiresAt}
                onChange={setExpiresAt}
                ariaLabel="Новый срок годности"
                className="bg-background"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">
              Изготовлено (необязательно)
            </Label>
            <DateInput
              value={madeAt}
              onChange={setMadeAt}
              ariaLabel="Дата изготовления"
              className="bg-background"
            />
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground">
            Остаток партии останется с прежним сроком. Если партия с таким
            сроком уже есть — количество прибавится к ней.
          </p>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button variant="ghost" disabled={saving} />}>
            Отмена
          </DialogClose>
          <Button
            loading={saving}
            disabled={disabled}
            onClick={() => void submit()}
          >
            Разделить
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
