"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery } from "convex/react"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  FileSpreadsheetIcon,
  Loader2Icon,
  PencilLineIcon,
  PlusIcon,
  SendIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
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
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatDate, todayISO } from "@/lib/dates"
import { tierOf } from "@/lib/expiry"
import {
  matchWarehouseToPoint,
  parseSbisFile,
  type SbisDoc,
  type SbisFlowHint,
} from "@/lib/sbis-parse"
import { getDeviceId } from "@/lib/store"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import {
  buildDraft,
  normalizeWaybillName,
  type DraftLine,
  type DraftStatus,
  type LotInput,
} from "@/lib/waybill-match"
import { parseWaybillFile, type WaybillMapping } from "@/lib/waybill-parse"

export interface WaybillLine {
  nameRaw: string
  barcode?: string
  code?: string
  qty: number
  qtyUncertain?: boolean
}

export interface DraftPickView {
  lotId: string
  lotName: string
  barcode: string
  expiresAt: string
  qty: number
  pickQty: number
}

export interface DraftRowView {
  line: WaybillLine
  status: DraftStatus
  matches: DraftPickView[]
  excludedQty: number
}

export interface LotDoc {
  _id: string
  name: string
  barcode: string
  expiresAt: string
  qty: number
  category?: string
}

export interface PointDoc {
  _id: string
  name: string
}

export interface ColumnMapping {
  nameCol: string
  barcodeCol?: string
  qtyCol?: string
}

export interface SendPick {
  lotId: string
  qty: number
}

export interface WaybillDialogProps {
  pointId: string
  toPointId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

const MAPPING_KEY = "waybill:column-mapping"
const MAX_FILE_BYTES = 10 * 1024 * 1024
const ACCEPT = ".xlsx,.xls,.csv,.tsv,.zip,.xml"
const SBIS_EXT = /\.(zip|xml)$/i
const NO_COLUMN = "__none__"

const STATUS_LABEL: Record<DraftStatus, string> = {
  ok: "Набрано",
  partial: "Частично",
  unmatched: "Не найдено",
}

const STATUS_VARIANT: Record<DraftStatus, NonNullable<BadgeProps["variant"]>> = {
  ok: "success",
  partial: "warning",
  unmatched: "error",
}

function loadMapping(): ColumnMapping | null {
  try {
    const raw = localStorage.getItem(MAPPING_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ColumnMapping
    if (parsed && typeof parsed.nameCol === "string") return parsed
    return null
  } catch {
    return null
  }
}

function saveMapping(mapping: ColumnMapping) {
  try {
    localStorage.setItem(MAPPING_KEY, JSON.stringify(mapping))
  } catch {
    // ignore storage errors
  }
}

function parseQtyInput(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const value = Number(raw.trim())
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function matchKey(pick: DraftPickView): string {
  return pick.lotId
}

function tierFrameClass(expiresAt: string | null): string {
  if (!expiresAt) return "border-border/60 border-dashed"
  const tier = tierOf(expiresAt)
  if (tier === "expired") return "border-destructive/70"
  if (tier === "urgent" || tier === "soon") return "border-warning/70"
  if (tier === "month") return "border-info/60"
  return "border-success/50"
}

interface RowEdit {
  skipped: boolean
  picks: Record<string, number>
  manualLotId: string | null
}

interface ManualRow {
  id: string
  name: string
  barcode: string
  qty: string
}

function newManualRow(): ManualRow {
  return { id: crypto.randomUUID(), name: "", barcode: "", qty: "1" }
}

function plural(n: number): string {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return "позиций"
  if (last === 1) return "позиция"
  if (last >= 2 && last <= 4) return "позиции"
  return "позиций"
}

type Step = "upload" | "mapping" | "manual" | "draft"

function invoiceHash(
  from: string,
  to: string,
  windowDays: number,
  ownLines: WaybillLine[],
  docKey?: string,
): string {
  const canon = [...ownLines]
    .map(
      (l) =>
        `${normalizeWaybillName(l.nameRaw)}|${(l.barcode ?? "").trim()}|${l.qty}`,
    )
    .sort()
  const key = [from, to, String(windowDays), docKey ?? "", ...canon].join("~")
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `inv-${(hash >>> 0).toString(16)}`
}

interface SbisMeta {
  number: string
  date: string
  note?: string
  kind: SbisDoc["kind"]
  fromWarehouse?: string
  toWarehouse?: string
  warehouse?: string
  xmlName: string
}

export function WaybillDialog({
  pointId,
  toPointId,
  open,
  onOpenChange,
}: WaybillDialogProps) {
  const sendShipment = useMutation(api.shipments.sendShipment)
  const receiveGoods = useMutation(api.lots.receiveGoods)
  const lots = useQuery(api.lots.listLotsByPoint, {
    pointId: pointId as Id<"points">,
  }) as LotDoc[] | undefined
  const points = useQuery(api.points.listPoints, {}) as PointDoc[] | undefined

  const [step, setStep] = useState<Step>("upload")
  const [waybillFile, setWaybillFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [parsing, setParsing] = useState(false)
  const [unmappedColumns, setUnmappedColumns] = useState<string[]>([])
  const [mapping, setMapping] = useState<ColumnMapping | null>(null)
  const [mappingMessage, setMappingMessage] = useState<string | null>(null)

  const [lines, setLines] = useState<WaybillLine[]>([])
  const [sbisMeta, setSbisMeta] = useState<SbisMeta | null>(null)
  const [flow, setFlow] = useState<SbisFlowHint>("ship")
  const [recvExpires, setRecvExpires] = useState<Record<number, string>>({})
  const [windowDays, setWindowDays] = useState(30)
  const [destinationId, setDestinationId] = useState<string | null>(null)
  const [edits, setEdits] = useState<Record<number, RowEdit>>({})
  const [manualRows, setManualRows] = useState<ManualRow[]>(() => [
    newManualRow(),
  ])
  const [manualError, setManualError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setStep("upload")
      setWaybillFile(null)
      setFileName(null)
      setUnmappedColumns([])
      setMappingMessage(null)
      setLines([])
      setSbisMeta(null)
      setFlow("ship")
      setRecvExpires({})
      setWindowDays(30)
      setDestinationId(null)
      setEdits({})
      setManualRows([newManualRow()])
      setManualError(null)
      setSendError(null)
      setMapping(loadMapping())
    }
  }, [open])

  useEffect(() => {
    if (toPointId || !points || destinationId) return
    const mall = points.find((p) => p.name.toLowerCase() === "молл")
    const fallback = points.find((p) => p._id !== pointId)
    setDestinationId((mall ?? fallback ?? points[0] ?? null)?._id ?? null)
  }, [points, toPointId, pointId, destinationId])

  const lotById = useMemo(() => {
    const map = new Map<string, LotDoc>()
    for (const lot of lots ?? []) map.set(lot._id, lot)
    return map
  }, [lots])

  const pointItems = useMemo(
    () => (points ?? []).map((p) => ({ value: p._id, label: p.name })),
    [points],
  )

  const colItems = useMemo(
    () => unmappedColumns.map((col) => ({ value: col, label: col })),
    [unmappedColumns],
  )

  const colItemsWithNone = useMemo(
    () => [{ value: NO_COLUMN, label: "Нет" }, ...colItems],
    [colItems],
  )

  const colItemsWithNoneQty = useMemo(
    () => [{ value: NO_COLUMN, label: "Нет (по 1 шт)" }, ...colItems],
    [colItems],
  )

  const manualLotItems = useMemo(
    () => [
      { value: NO_COLUMN, label: "Не привязывать" },
      ...(lots ?? []).map((lot) => ({
        value: lot._id,
        label: `${lot.name} · до ${formatDate(lot.expiresAt)} · ×${lot.qty}`,
      })),
    ],
    [lots],
  )

  const draft: DraftRowView[] | null = useMemo(() => {
    if (lines.length === 0 || lots === undefined) return null
    const inputs: LotInput[] = lots.map((lot) => ({
      id: lot._id,
      name: lot.name,
      barcode: lot.barcode,
      expiresAt: lot.expiresAt,
      qty: lot.qty,
    }))
    const result: DraftLine[] = buildDraft(
      lines,
      inputs,
      windowDays,
      todayISO(),
    )
    return result.map((row) => ({
      line: {
        nameRaw: row.nameRaw,
        ...(row.barcode ? { barcode: row.barcode } : {}),
        qty: row.qty,
        ...(lines[row.lineIndex]?.qtyUncertain ? { qtyUncertain: true } : {}),
        ...(lines[row.lineIndex]?.code
          ? { code: lines[row.lineIndex]?.code }
          : {}),
      },
      status: row.status,
      excludedQty: row.excludedQty,
      matches: row.picks.map((pick) => ({
        lotId: pick.lotId,
        lotName: pick.name,
        barcode: pick.barcode,
        expiresAt: pick.expiresAt,
        qty: lotById.get(pick.lotId)?.qty ?? pick.qty,
        pickQty: pick.qty,
      })),
    }))
  }, [lines, lots, lotById, windowDays])

  function editFor(index: number): RowEdit {
    return edits[index] ?? { skipped: false, picks: {}, manualLotId: null }
  }

  function patchEdit(index: number, patch: Partial<RowEdit>) {
    setEdits((current) => ({
      ...current,
      [index]: { ...editFor(index), ...patch },
    }))
  }

  function effectiveMatches(index: number, row: DraftRowView): DraftPickView[] {
    const edit = editFor(index)
    const matches: DraftPickView[] = row.matches.map((match) => ({
      ...match,
      pickQty: edit.picks[matchKey(match)] ?? match.pickQty,
    }))
    if (edit.manualLotId) {
      const lot = lotById.get(edit.manualLotId)
      if (lot && !matches.some((m) => m.lotId === lot._id)) {
        matches.push({
          lotId: lot._id,
          lotName: lot.name,
          barcode: lot.barcode,
          expiresAt: lot.expiresAt,
          qty: lot.qty,
          pickQty: Math.min(row.line.qty, lot.qty),
        })
      }
    }
    return matches
  }

  function rowStatus(index: number, row: DraftRowView): DraftStatus {
    if (editFor(index).skipped) return row.status
    const matches = effectiveMatches(index, row).filter((m) => m.pickQty > 0)
    if (matches.length === 0) return "unmatched"
    const picked = matches.reduce((sum, m) => sum + m.pickQty, 0)
    return picked >= row.line.qty ? "ok" : "partial"
  }

  const validation = useMemo(() => {
    const problems: string[] = []
    const picks: SendPick[] = []
    if (!draft) return { problems, picks }
    const perLot = new Map<string, number>()
    draft.forEach((row, index) => {
      const edit = editFor(index)
      if (edit.skipped) return
      if (row.line.qtyUncertain && Object.keys(edit.picks).length === 0) {
        problems.push(
          `«${row.line.nameRaw}»: кол-во в файле не распознано (поставлено 1) — проверьте и измените количество партии`,
        )
      }
      const matches = effectiveMatches(index, row)
      for (const match of matches) {
        if (!Number.isInteger(match.pickQty) || match.pickQty <= 0) {
          problems.push(
            `«${row.line.nameRaw}»: количество должно быть целым и больше нуля`,
          )
          continue
        }
        perLot.set(match.lotId, (perLot.get(match.lotId) ?? 0) + match.pickQty)
      }
      if (matches.length === 0) {
        problems.push(
          `«${row.line.nameRaw}»: не привязано к партии — привяжите вручную или пропустите`,
        )
      }
    })
    for (const [lotId, sum] of perLot) {
      const lot = lotById.get(lotId)
      if (!lot) continue
      if (sum > lot.qty) {
        problems.push(
          `«${lot.name}» (до ${formatDate(lot.expiresAt)}): выбрано ${sum} шт, на точке ×${lot.qty}`,
        )
      } else {
        picks.push({ lotId, qty: sum })
      }
    }
    return { problems, picks }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, edits, lotById])

  const effectiveTo = toPointId ?? destinationId

  function autoDestination(
    warehouses: (string | undefined)[],
    currentId: string,
  ): string | null {
    const list = points ?? []
    for (const warehouse of warehouses) {
      if (!warehouse) continue
      const matched = matchWarehouseToPoint(warehouse, list)
      if (matched && matched !== currentId) return matched
    }
    return null
  }

  async function runSbisParse(file: File) {
    setParsing(true)
    try {
      const { doc, flow: hint } = await parseSbisFile(file)
      const parsed: WaybillLine[] = doc.lines.map((line) => ({
        nameRaw: line.nameRaw,
        ...(line.barcode ? { barcode: line.barcode } : {}),
        ...(line.code ? { code: line.code } : {}),
        qty: line.qty,
        ...(line.qtyUncertain ? { qtyUncertain: true } : {}),
      }))
      if (parsed.length === 0) {
        toast.error("В документе СБИС нет строк с товарами")
        return
      }
      const meta: SbisMeta = {
        number: doc.number,
        date: doc.date,
        ...(doc.note ? { note: doc.note } : {}),
        kind: doc.kind,
        ...(doc.fromWarehouse ? { fromWarehouse: doc.fromWarehouse } : {}),
        ...(doc.toWarehouse ? { toWarehouse: doc.toWarehouse } : {}),
        ...(doc.warehouse ? { warehouse: doc.warehouse } : {}),
        xmlName: file.name,
      }
      setLines(parsed)
      setSbisMeta(meta)
      setFlow(hint)
      setRecvExpires({})
      setEdits({})
      const dest =
        doc.kind === "movement"
          ? autoDestination([doc.toWarehouse], pointId)
          : hint === "receive"
            ? autoDestination([doc.warehouse], pointId)
            : null
      if (dest) setDestinationId(dest)
      setUnmappedColumns([])
      setMappingMessage(null)
      setStep("draft")
      const pieces = parsed.reduce((sum, l) => sum + l.qty, 0)
      toast.success(
        `СБИС №${doc.number || "б/н"}: ${parsed.length} ${plural(parsed.length)}, ${pieces} шт`,
      )
    } catch (error) {
      console.error("SBIS parse failed:", error)
      toast.error("Не удалось разобрать документ СБИС", {
        description:
          error instanceof Error
            ? error.message
            : "Проверьте файл и попробуйте снова.",
      })
    } finally {
      setParsing(false)
    }
  }

  async function runParse(file: File, map?: ColumnMapping) {
    setParsing(true)
    try {
      const mapped: WaybillMapping | undefined = map
        ? {
            name: map.nameCol,
            ...(map.barcodeCol ? { barcode: map.barcodeCol } : {}),
            ...(map.qtyCol ? { qty: map.qtyCol } : {}),
          }
        : undefined
      const result = await parseWaybillFile(file, mapped)
      const resultLines = result?.lines ?? []
      const unmapped = result?.unmappedColumns ?? []
      if (resultLines.length > 0) {
        setLines(
          resultLines.map((line) => ({
            nameRaw: line.nameRaw,
            ...(line.barcode ? { barcode: line.barcode } : {}),
            qty: line.qty,
            ...(line.qtyUncertain ? { qtyUncertain: true } : {}),
          })),
        )
        setUnmappedColumns([])
        setMappingMessage(null)
        setStep("draft")
        toast.success(
          `Накладная разобрана: ${resultLines.length} ${plural(resultLines.length)}`,
        )
      } else if (unmapped.length > 0) {
        setUnmappedColumns(unmapped)
        setMappingMessage(
          "Не удалось автоматически сопоставить колонки — укажите вручную.",
        )
        setStep("mapping")
      } else {
        toast.error("В файле не найдено ни одной строки")
      }
    } catch (error) {
      console.error("Waybill parse failed:", error)
      toast.error("Не удалось разобрать накладную", {
        description: "Проверьте формат файла (XLSX/CSV) и попробуйте снова.",
      })
    } finally {
      setParsing(false)
    }
  }

  async function onFile(file: File) {
    if (file.size > MAX_FILE_BYTES) {
      toast.error("Файл больше 10 МБ")
      return
    }
    if (!/\.(xlsx|xls|csv|tsv|zip|xml)$/i.test(file.name)) {
      toast.error("Поддерживаются .xlsx, .xls, .csv, .tsv, .zip и .xml (СБИС)")
      return
    }
    setFileName(file.name)
    setWaybillFile(file)
    if (SBIS_EXT.test(file.name)) {
      void runSbisParse(file)
      return
    }
    setMapping(loadMapping())
    void runParse(file, loadMapping() ?? undefined)
  }

  async function onApplyMapping() {
    if (!waybillFile || !mapping?.nameCol) return
    const taken = [mapping.nameCol, mapping.barcodeCol, mapping.qtyCol].filter(
      (c): c is string => Boolean(c) && c !== NO_COLUMN,
    )
    if (new Set(taken).size !== taken.length) {
      setMappingMessage(
        "Колонки «наименование», «штрихкод» и «кол-во» должны быть разными.",
      )
      return
    }
    const next: ColumnMapping = {
      nameCol: mapping.nameCol,
      ...(mapping.barcodeCol && mapping.barcodeCol !== NO_COLUMN
        ? { barcodeCol: mapping.barcodeCol }
        : {}),
      ...(mapping.qtyCol && mapping.qtyCol !== NO_COLUMN
        ? { qtyCol: mapping.qtyCol }
        : {}),
    }
    saveMapping(next)
    void runParse(waybillFile, next)
  }

  async function onSend() {
    if (!effectiveTo) {
      setSendError("Выберите точку-получателя")
      return
    }
    if (effectiveTo === pointId) {
      setSendError("Получатель не может быть текущей точкой")
      return
    }
    if (
      !draft ||
      validation.problems.length > 0 ||
      validation.picks.length === 0
    ) {
      setSendError(validation.problems[0] ?? "Нет строк для отправки")
      return
    }
    setSending(true)
    setSendError(null)
    try {
      const docKey = sbisMeta
        ? `sbis:${sbisMeta.number}|${sbisMeta.date}`
        : undefined
      const fileHash = invoiceHash(
        pointId,
        effectiveTo,
        windowDays,
        lines,
        docKey,
      )
      await sendShipment({
        fromPointId: pointId as Id<"points">,
        toPointId: effectiveTo as Id<"points">,
        picks: validation.picks.map((pick) => ({
          lotId: pick.lotId as Id<"lots">,
          qty: pick.qty,
        })),
        windowDays,
        deviceId: getDeviceId(),
        fileHash,
      })
      const pieces = validation.picks.reduce((sum, p) => sum + p.qty, 0)
      toast.success("Накладная отправлена", {
        description: `${validation.picks.length} ${plural(validation.picks.length)}, ${pieces} шт — в пути`,
      })
      onOpenChange(false)
    } catch (error) {
      console.error("sendShipment failed:", error)
      const detail = error instanceof Error ? error.message : ""
      setSendError(
        /уже отправлена/i.test(detail)
          ? "Эта накладная уже отправлена — повторная отправка заблокирована."
          : "Не удалось отправить накладную. Проверьте соединение и повторите.",
      )
    } finally {
      setSending(false)
    }
  }

  const receivePointId = useMemo(() => {
    if (sbisMeta?.warehouse && points) {
      return matchWarehouseToPoint(sbisMeta.warehouse, points) ?? pointId
    }
    return pointId
  }, [sbisMeta, points, pointId])

  const receiveValidation = useMemo(() => {
    const problems: string[] = []
    const receivable: {
      name: string
      category: string
      barcode: string
      madeAt: string
      expiresAt: string
      qty: number
    }[] = []
    lines.forEach((line, index) => {
      if (editFor(index).skipped) return
      const expiresAt = (recvExpires[index] ?? "").trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
        problems.push(`«${line.nameRaw}»: укажите срок годности`)
        return
      }
      receivable.push({
        name: line.nameRaw,
        category: "",
        barcode: line.barcode ?? "",
        madeAt: "",
        expiresAt,
        qty: line.qty,
      })
    })
    if (receivable.length === 0 && problems.length === 0) {
      problems.push("Нет строк для приёмки — все пропущены")
    }
    return { problems, receivable }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, recvExpires, edits])

  async function onReceive() {
    if (
      receiveValidation.problems.length > 0 ||
      receiveValidation.receivable.length === 0
    ) {
      setSendError(receiveValidation.problems[0] ?? "Нет строк для приёмки")
      return
    }
    setSending(true)
    setSendError(null)
    try {
      await receiveGoods({
        pointId: receivePointId as Id<"points">,
        lines: receiveValidation.receivable,
        deviceId: getDeviceId(),
      })
      const pieces = receiveValidation.receivable.reduce(
        (sum, l) => sum + l.qty,
        0,
      )
      toast.success("Поступление оприходовано", {
        description: `${receiveValidation.receivable.length} ${plural(receiveValidation.receivable.length)}, ${pieces} шт`,
      })
      onOpenChange(false)
    } catch (error) {
      console.error("receiveGoods failed:", error)
      setSendError(
        "Не удалось оприходовать поступление. Проверьте соединение и повторите.",
      )
    } finally {
      setSending(false)
    }
  }

  function onBuildManualDraft() {
    const built: WaybillLine[] = []
    for (const row of manualRows) {
      const name = row.name.trim()
      if (!name && !row.barcode.trim()) continue
      const qty = parseQtyInput(row.qty)
      if (!name) {
        setManualError("Заполните название хотя бы в одной строке")
        return
      }
      if (qty === null) {
        setManualError(`«${name}»: количество должно быть целым больше нуля`)
        return
      }
      built.push({
        nameRaw: name,
        ...(row.barcode.trim() ? { barcode: row.barcode.trim() } : {}),
        qty,
      })
    }
    if (built.length === 0) {
      setManualError("Добавьте хотя бы одну строку")
      return
    }
    setManualError(null)
    setLines(built)
    setStep("draft")
  }

  const canSend =
    flow === "ship" &&
    !sending &&
    draft !== null &&
    validation.problems.length === 0 &&
    validation.picks.length > 0 &&
    effectiveTo !== null &&
    effectiveTo !== pointId

  const canReceive =
    flow === "receive" &&
    !sending &&
    lines.length > 0 &&
    receiveValidation.problems.length === 0 &&
    receiveValidation.receivable.length > 0

  const sbisRouteLabel = useMemo(() => {
    if (!sbisMeta) return null
    if (sbisMeta.kind === "movement") {
      return (
        [sbisMeta.fromWarehouse, sbisMeta.toWarehouse]
          .filter(Boolean)
          .join(" → ") || null
      )
    }
    return sbisMeta.warehouse ?? null
  }, [sbisMeta])

  const sbisFromMismatch = useMemo(() => {
    if (!sbisMeta || flow !== "ship" || !points) return false
    const source =
      sbisMeta.kind === "movement" ? sbisMeta.fromWarehouse : sbisMeta.warehouse
    if (!source) return false
    const current = points.find((p) => p._id === pointId)
    if (!current) return false
    return normalizeWaybillName(current.name) !== normalizeWaybillName(source)
  }, [sbisMeta, flow, points, pointId])

  const activeProblems =
    flow === "ship" ? validation.problems : receiveValidation.problems

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Перемещение по накладной</DialogTitle>
          <DialogDescription>
            {step === "upload" &&
              "Загрузите файл из СБИС (XLSX, CSV) или ЭДО (ZIP, XML). Можно ввести товары вручную."}
            {step === "mapping" &&
              "Выберите столбцы с данными о товарах."}
            {step === "manual" &&
              "Введите товары и количество."}
            {step === "draft" &&
              "Проверьте товары и количество перед отправкой."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {step === "upload" && (
            <div className="flex flex-col gap-4">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={parsing}
                className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-background/60 px-4 py-10 text-center transition-colors hover:border-primary/50 hover:bg-primary/[0.03] disabled:cursor-wait disabled:opacity-60"
              >
                {parsing ? (
                  <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
                ) : (
                  <FileSpreadsheetIcon className="size-6 text-muted-foreground" />
                )}
                <span className="text-sm font-medium">
                  {parsing ? "Разбор файла…" : "Выбрать файл накладной"}
                </span>
                <span className="text-xs text-muted-foreground">
                  XLSX, XLS, CSV, TSV, ZIP (СБИС), XML
                  {fileName ? ` · ${fileName}` : ""}
                </span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT}
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void onFile(file)
                  event.target.value = ""
                }}
              />
              <div className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-xs text-muted-foreground">или</span>
                <Separator className="flex-1" />
              </div>
              <Button
                variant="outline"
                size="lg"
                className="w-full"
                onClick={() => setStep("manual")}
              >
                <PencilLineIcon />
                Внести строки вручную
              </Button>
            </div>
          )}

          {step === "mapping" && (
            <div className="flex flex-col gap-4">
              {mappingMessage && (
                <Alert variant="warning">
                  <AlertTriangleIcon />
                  <AlertDescription>
                    {mappingMessage} Колонки запоминаются для следующих файлов.
                  </AlertDescription>
                </Alert>
              )}
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    Наименование *
                  </Label>
                  <Select
                    items={colItems}
                    value={mapping?.nameCol ?? null}
                    onValueChange={(value) => {
                      if (value) setMapping((m) => ({ ...m, nameCol: value }))
                    }}
                  >
                    <SelectTrigger className="w-full bg-background">
                      <SelectValue placeholder="Выберите колонку" />
                    </SelectTrigger>
                    <SelectPopup>
                      {colItems.map((col) => (
                        <SelectItem key={col.value} value={col.value}>
                          {col.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    Штрихкод
                  </Label>
                  <Select
                    items={colItemsWithNone}
                    value={mapping?.barcodeCol ?? NO_COLUMN}
                    onValueChange={(value) => {
                      if (value) {
                        setMapping((m) => ({
                          nameCol: m?.nameCol ?? "",
                          barcodeCol: value,
                          qtyCol: m?.qtyCol,
                        }))
                      }
                    }}
                  >
                    <SelectTrigger className="w-full bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {colItemsWithNone.map((col) => (
                        <SelectItem key={col.value} value={col.value}>
                          {col.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label className="text-xs text-muted-foreground">
                    Количество
                  </Label>
                  <Select
                    items={colItemsWithNoneQty}
                    value={mapping?.qtyCol ?? NO_COLUMN}
                    onValueChange={(value) => {
                      if (value) {
                        setMapping((m) => ({
                          nameCol: m?.nameCol ?? "",
                          qtyCol: value,
                          barcodeCol: m?.barcodeCol,
                        }))
                      }
                    }}
                  >
                    <SelectTrigger className="w-full bg-background">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {colItemsWithNoneQty.map((col) => (
                        <SelectItem key={col.value} value={col.value}>
                          {col.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>
            </div>
          )}

          {step === "manual" && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                {manualRows.map((row, index) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <Input
                      value={row.name}
                      onChange={(event) =>
                        setManualRows((rows) =>
                          rows.map((r, i) =>
                            i === index ? { ...r, name: event.target.value } : r,
                          ),
                        )
                      }
                      placeholder="Название"
                      aria-label={`Название, строка ${index + 1}`}
                      className="min-w-0 flex-1 bg-background"
                    />
                    <Input
                      value={row.barcode}
                      onChange={(event) =>
                        setManualRows((rows) =>
                          rows.map((r, i) =>
                            i === index
                              ? { ...r, barcode: event.target.value }
                              : r,
                          ),
                        )
                      }
                      placeholder="Штрихкод"
                      inputMode="numeric"
                      aria-label={`Штрихкод, строка ${index + 1}`}
                      className="w-32 shrink-0 bg-background sm:w-36"
                    />
                    <Input
                      value={row.qty}
                      onChange={(event) =>
                        setManualRows((rows) =>
                          rows.map((r, i) =>
                            i === index
                              ? {
                                  ...r,
                                  qty: event.target.value.replace(/\D/g, ""),
                                }
                              : r,
                          ),
                        )
                      }
                      inputMode="numeric"
                      aria-label={`Количество, строка ${index + 1}`}
                      className="w-16 shrink-0 bg-background [&_input]:text-center [&_input]:tabular-nums"
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Удалить строку ${index + 1}`}
                      disabled={manualRows.length === 1}
                      onClick={() =>
                        setManualRows((rows) =>
                          rows.filter((r) => r.id !== row.id),
                        )
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                ))}
              </div>

              {manualError && (
                <Alert variant="error">
                  <AlertCircleIcon />
                  <AlertDescription>{manualError}</AlertDescription>
                </Alert>
              )}

              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setManualRows((rows) => [...rows, newManualRow()])
                  }
                >
                  <PlusIcon />
                  Добавить строку
                </Button>
              </div>
            </div>
          )}

          {step === "draft" && (
            <div className="flex flex-col gap-4">
              {sbisMeta && (
                <div className="flex flex-col gap-2 rounded-xl border border-border bg-background/60 px-3.5 py-3">
                  <div className="text-sm">
                    <span className="font-medium">
                      СБИС №{sbisMeta.number || "б/н"}
                      {sbisMeta.date ? ` от ${sbisMeta.date}` : ""}
                    </span>
                    {sbisRouteLabel && (
                      <span className="text-muted-foreground">
                        {" "}
                        · {sbisRouteLabel}
                      </span>
                    )}
                    {sbisMeta.note && (
                      <span className="text-muted-foreground">
                        {" "}
                        · {sbisMeta.note}
                      </span>
                    )}
                  </div>
                  {sbisMeta.kind === "upd" && (
                    <SegmentedControl size="sm">
                      <SegmentedControlItem
                        data-pressed={flow === "ship" ? "" : undefined}
                        aria-pressed={flow === "ship"}
                        onClick={() => setFlow("ship")}
                      >
                        Отправка
                      </SegmentedControlItem>
                      <SegmentedControlItem
                        data-pressed={flow === "receive" ? "" : undefined}
                        aria-pressed={flow === "receive"}
                        onClick={() => setFlow("receive")}
                      >
                        Поступление
                      </SegmentedControlItem>
                    </SegmentedControl>
                  )}
                  {sbisFromMismatch && flow === "ship" && (
                    <Alert variant="warning" className="py-2">
                      <AlertTriangleIcon />
                      <AlertDescription className="text-xs">
                        Склад документа не совпадает с текущей точкой — подбор
                        идёт по её партиям, часть строк может не найтись.
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              )}

              {/* Window and destination */}
              <div className="flex flex-wrap items-end gap-3">
                {flow === "ship" && (
                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-muted-foreground">
                      Окно сроков, дней
                    </Label>
                    <Input
                      value={String(windowDays)}
                      inputMode="numeric"
                      onChange={(event) => {
                        const digits = event.target.value
                          .replace(/\D/g, "")
                          .slice(0, 3)
                        setWindowDays(digits === "" ? 0 : Number(digits))
                      }}
                      className="w-24 bg-background [&_input]:text-center [&_input]:tabular-nums"
                    />
                  </div>
                )}

                {flow === "receive" ? (
                  <div className="flex min-w-40 flex-1 flex-col gap-1.5 sm:max-w-64">
                    <span className="text-xs font-medium text-muted-foreground">
                      Точка приёмки
                    </span>
                    <span className="flex h-9 items-center text-sm font-medium text-foreground">
                      {(points ?? []).find((p) => p._id === receivePointId)
                        ?.name ?? "Текущая точка"}
                    </span>
                  </div>
                ) : (
                  <div className="flex min-w-40 flex-1 flex-col gap-1.5 sm:max-w-64">
                    <Label className="text-xs text-muted-foreground">
                      Получатель
                    </Label>
                    {toPointId ? (
                      <span className="flex h-9 items-center text-sm font-medium text-foreground">
                        {(points ?? []).find((p) => p._id === toPointId)?.name ??
                          "Выбранная точка"}
                      </span>
                    ) : (
                      <Select
                        items={pointItems}
                        value={destinationId}
                        onValueChange={setDestinationId}
                        disabled={!points}
                      >
                        <SelectTrigger className="w-full bg-background">
                          <SelectValue
                            placeholder={points ? "Выберите точку" : "Загрузка…"}
                          />
                        </SelectTrigger>
                        <SelectPopup>
                          {pointItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    )}
                  </div>
                )}

                <Badge variant="secondary" className="ml-auto tabular-nums">
                  {lots === undefined
                    ? "Загрузка партий…"
                    : `${draft?.length ?? 0} ${plural(draft?.length ?? 0)}`}
                </Badge>
              </div>

              {/* Draft table */}
              {flow === "receive" ? (
                lines.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    Черновик пуст.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      В документе нет сроков годности — укажите «годен до» для
                      каждой строки.
                    </p>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="text-xs">Товар</TableHead>
                          <TableHead className="text-xs">Годен до</TableHead>
                          <TableHead className="text-xs">Пропуск</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {lines.map((line, index) => {
                          const edit = editFor(index)
                          const value = recvExpires[index] ?? ""
                          const invalid =
                            !edit.skipped &&
                            !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())
                          return (
                            <TableRow
                              key={`${line.nameRaw}-${index}`}
                              className={cn(edit.skipped && "opacity-45")}
                            >
                              <TableCell className="max-w-56 min-w-40 whitespace-normal">
                                <div className="font-medium break-words">
                                  {line.nameRaw}
                                </div>
                                <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                                  {line.barcode ? `${line.barcode} · ` : ""}
                                  {line.code ? `${line.code} · ` : ""}в документе
                                  ×{line.qty}
                                </div>
                              </TableCell>
                              <TableCell>
                                <Input
                                  type="date"
                                  size="sm"
                                  value={value}
                                  disabled={edit.skipped}
                                  aria-invalid={invalid || undefined}
                                  aria-label={`Годен до, ${line.nameRaw}`}
                                  onChange={(event) =>
                                    setRecvExpires((current) => ({
                                      ...current,
                                      [index]: event.target.value,
                                    }))
                                  }
                                  className="w-36 bg-background [&_input]:tabular-nums"
                                />
                              </TableCell>
                              <TableCell>
                                <Label className="cursor-pointer gap-2 text-xs text-muted-foreground">
                                  <Checkbox
                                    checked={edit.skipped}
                                    onCheckedChange={(checked) =>
                                      patchEdit(index, {
                                        skipped: Boolean(checked),
                                      })
                                    }
                                  />
                                  пропустить
                                </Label>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )
              ) : lots === undefined ? (
                <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2Icon className="size-4 animate-spin" />
                  Подгрузка партий точки…
                </p>
              ) : draft === null || draft.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  Черновик пуст.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Товар</TableHead>
                      <TableHead className="text-xs">Статус</TableHead>
                      <TableHead className="text-xs">Подбор партий</TableHead>
                      <TableHead className="text-xs">Пропуск</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {draft.map((row, index) => {
                      const edit = editFor(index)
                      const status = rowStatus(index, row)
                      const matches = effectiveMatches(index, row)
                      const earliest = matches
                        .map((m) => m.expiresAt)
                        .sort()[0]
                      const available = matches.reduce(
                        (sum, m) => sum + m.qty,
                        0,
                      )
                      const picked = matches.reduce(
                        (sum, m) => sum + Math.max(m.pickQty, 0),
                        0,
                      )
                      return (
                        <TableRow
                          key={`${row.line.nameRaw}-${index}`}
                          className={cn(
                            "border-l-[3px] align-top",
                            tierFrameClass(
                              matches.length > 0 ? (earliest ?? null) : null,
                            ),
                            edit.skipped && "opacity-45",
                          )}
                        >
                          <TableCell className="max-w-56 min-w-40 whitespace-normal">
                            <div className="font-medium break-words">
                              {row.line.nameRaw}
                            </div>
                            <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                              {row.line.barcode ? `${row.line.barcode} · ` : ""}
                              {row.line.code ? `${row.line.code} · ` : ""}в
                              накладной ×{row.line.qty}
                              {status === "partial" &&
                                ` · на точке ${available} шт — предложено ×${picked}`}
                              {row.line.qtyUncertain && (
                                <span className="text-warning-foreground">
                                  {" "}
                                  · кол-во проверьте
                                </span>
                              )}
                              {row.excludedQty > 0 && (
                                <span>
                                  {" "}
                                  · вне окна ({windowDays} дн.):{" "}
                                  {row.excludedQty} шт
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={STATUS_VARIANT[status]} size="sm">
                              {STATUS_LABEL[status]}
                            </Badge>
                            {edit.skipped && (
                              <span className="mt-1 block text-xs text-muted-foreground">
                                пропущена
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="min-w-60 whitespace-normal">
                            {matches.length === 0 ? (
                              <div className="flex flex-col gap-1.5">
                                <span className="text-xs text-muted-foreground">
                                  Партий не найдено.
                                </span>
                                <Select
                                  items={manualLotItems}
                                  value={edit.manualLotId ?? NO_COLUMN}
                                  onValueChange={(value) =>
                                    patchEdit(index, {
                                      manualLotId:
                                        !value || value === NO_COLUMN
                                          ? null
                                          : value,
                                    })
                                  }
                                >
                                  <SelectTrigger
                                    size="sm"
                                    className="w-full max-w-64 bg-background"
                                  >
                                    <SelectValue placeholder="Привязать партию вручную" />
                                  </SelectTrigger>
                                  <SelectPopup>
                                    {manualLotItems.map((item) => (
                                      <SelectItem
                                        key={item.value}
                                        value={item.value}
                                      >
                                        {item.label}
                                      </SelectItem>
                                    ))}
                                  </SelectPopup>
                                </Select>
                              </div>
                            ) : (
                              <ul className="flex flex-col gap-1.5">
                                {matches.map((match) => {
                                  const key = matchKey(match)
                                  const onPoint =
                                    lotById.get(match.lotId)?.qty ?? match.qty
                                  const invalid =
                                    !Number.isInteger(match.pickQty) ||
                                    match.pickQty <= 0 ||
                                    match.pickQty > onPoint
                                  return (
                                    <li
                                      key={key}
                                      className="flex items-center gap-2 text-xs"
                                    >
                                      <span className="min-w-0 flex-1">
                                        <span className="block truncate font-medium">
                                          {match.lotName}
                                        </span>
                                        <span className="block tabular-nums text-muted-foreground">
                                          до {formatDate(match.expiresAt)} · на
                                          точке ×{onPoint}
                                        </span>
                                      </span>
                                      <span className="tabular-nums text-muted-foreground">
                                        ×
                                      </span>
                                      <Input
                                        size="sm"
                                        value={String(
                                          edit.picks[key] ?? match.pickQty,
                                        )}
                                        inputMode="numeric"
                                        aria-invalid={invalid || undefined}
                                        aria-label={`Количество из партии «${match.lotName}»`}
                                        disabled={edit.skipped}
                                        onChange={(event) => {
                                          const raw =
                                            event.target.value.replace(
                                              /\D/g,
                                              "",
                                            )
                                          const value =
                                            raw === "" ? 0 : Number(raw)
                                          patchEdit(index, {
                                            picks: {
                                              ...edit.picks,
                                              [key]: value,
                                            },
                                          })
                                        }}
                                        className="w-16 bg-background [&_input]:text-right [&_input]:tabular-nums"
                                      />
                                    </li>
                                  )
                                })}
                              </ul>
                            )}
                          </TableCell>
                          <TableCell>
                            <Label className="cursor-pointer gap-2 text-xs text-muted-foreground">
                              <Checkbox
                                checked={edit.skipped}
                                onCheckedChange={(checked) =>
                                  patchEdit(index, {
                                    skipped: Boolean(checked),
                                  })
                                }
                              />
                              пропустить
                            </Label>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              )}

              {activeProblems.length > 0 && (
                <Alert variant="error">
                  <AlertCircleIcon />
                  <AlertDescription>
                    <ul className="space-y-0.5 text-xs">
                      {activeProblems.slice(0, 4).map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                      {activeProblems.length > 4 && (
                        <li>…и ещё {activeProblems.length - 4}</li>
                      )}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {sendError && (
                <Alert variant="error">
                  <AlertCircleIcon />
                  <AlertDescription>{sendError}</AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </DialogPanel>

        {step !== "upload" && (
          <DialogFooter className="sm:justify-between">
            <Button
              variant="ghost"
              disabled={parsing || sending}
              onClick={() => setStep("upload")}
            >
              Назад
            </Button>

            {step === "mapping" && (
              <Button
                loading={parsing}
                disabled={!mapping?.nameCol}
                onClick={() => void onApplyMapping()}
              >
                Разобрать с этой разметкой
              </Button>
            )}

            {step === "manual" && (
              <Button onClick={onBuildManualDraft}>Собрать черновик</Button>
            )}

            {step === "draft" &&
              (flow === "receive" ? (
                <Button
                  loading={sending}
                  disabled={!canReceive}
                  onClick={() => void onReceive()}
                >
                  <SendIcon />
                  Оприходовать поступление
                </Button>
              ) : (
                <Button
                  loading={sending}
                  disabled={!canSend}
                  onClick={() => void onSend()}
                >
                  <SendIcon />
                  Отправить
                </Button>
              ))}
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  )
}

export function WaybillButton({
  pointId,
  toPointId,
}: {
  pointId: string
  toPointId?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <UploadIcon />
        <span>Накладная</span>
      </Button>
      <WaybillDialog
        pointId={pointId}
        toPointId={toPointId}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  )
}
