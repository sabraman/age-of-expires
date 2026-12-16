"use client"

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Link, createFileRoute, useLocation } from "@tanstack/react-router"
import { useQuery } from "convex/react"
import {
  AlertCircleIcon,
  CalendarClockIcon,
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  PackageCheckIcon,
  PinIcon,
  PlusIcon,
  ScanBarcodeIcon,
  SearchIcon,
  StoreIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import {
  CameraViewfinder,
  playErrorFeedback,
  playScanFeedback,
  unlockScannerAudio,
} from "@/components/camera-scanner"
import { PhoneCamera } from "@/components/mobile-helper"
import { DateInput } from "@/components/date-input"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardFrame,
  CardFrameAction,
  CardFrameHeader,
  CardFrameTitle,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "@/components/ui/number-field"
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
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Toggle } from "@/components/ui/toggle"
import {
  getCatalogIndexCount,
  lookupBarcodeInstant,
  searchCatalogInstant,
  subscribeCatalogIndex,
  syncPointCatalog,
  upsertCatalogIndexItem,
} from "@/lib/catalog-index"
import {
  addShelfLife,
  daysUntil,
  formatDate,
  formatShelf,
  isValidLocal,
  parseAnyDateToISO,
  pluralRu,
  todayISO,
} from "@/lib/dates"
import {
  lookupCrptBarcode,
  lookupCrptDataMatrix,
  type CrptLookupResult,
} from "@/lib/crpt"
import {
  barcodeVariants,
  looksLikeBarcode,
  matchCatalogByBarcode,
  parseGs1DataMatrix,
  searchCatalog,
  splitBarcodes,
  type CatalogProduct,
} from "@/lib/products"
import {
  getRememberedShelfLife,
  inferShelfLife,
  rememberShelfLife,
  seedShelfLifeFromEntries,
} from "@/lib/shelf-life-memory"
import { useAppSettings } from "@/lib/settings"
import {
  parsePointQrUrl,
  setPointIdInUrl,
  useLotActions,
  useLots,
  usePointId,
  usePoints,
} from "@/lib/store"
import { toast } from "@/lib/toast"
import type { ShelfUnit } from "@/lib/types"
import { cn } from "@/lib/utils"

const SHELF_UNITS: Array<{ value: ShelfUnit; label: string }> = [
  { value: "d", label: "д" },
  { value: "m", label: "мес" },
  { value: "y", label: "г" },
]

const QTY_PRESETS = [1, 2, 3, 5, 10] as const

function daysBadgeVariant(days: number): NonNullable<BadgeProps["variant"]> {
  if (days < 0) return "error"
  if (days <= 7) return "warning"
  if (days <= 30) return "info"
  return "success"
}

function ScanPage() {
  const { point } = Route.useSearch()
  const key = useLocation().hash.match(/^scanner=([a-f0-9-]{36})$/)?.[1]
  const points = usePoints()
  if (!key || !point) return <StandaloneScanner />
  const location = points?.find(item => item._id === point)
  if (!location) return <p className="m-auto">{points ? "Точка не найдена" : "Подключение…"}</p>
  return <PhoneCamera key={key} channel={{ key, pointId: point as Id<"points"> }} name={location.name} />
}

function StandaloneScanner() {
  const pointId = usePointId()
  const points = usePoints()
  const lots = useLots(pointId)
  const actions = useLotActions(pointId)
  const [appSettings] = useAppSettings()
  const appSettingsRef = useRef(appSettings)
  appSettingsRef.current = appSettings

  const serverCatalogCount = useQuery(
    api.products.countProducts,
    pointId ? { pointId: pointId as Id<"points"> } : "skip",
  )

  const [localCatalogCount, setLocalCatalogCount] = useState<number | null>(() =>
    getCatalogIndexCount(pointId),
  )

  useEffect(() => {
    setLocalCatalogCount(getCatalogIndexCount(pointId))
    return subscribeCatalogIndex(() => {
      setLocalCatalogCount(getCatalogIndexCount(pointId))
    })
  }, [pointId])

  // Hydrate full point catalog from IndexedDB (~15ms) & background-sync if count changed.
  useEffect(() => {
    if (!pointId) return
    void syncPointCatalog(pointId, { expectedCount: serverCatalogCount })
  }, [pointId, serverCatalogCount])

  useEffect(() => {
    if (!points || points.length === 0) return
    if (pointId && points.some((p) => p._id === pointId)) return
    setPointIdInUrl(points[0]._id)
  }, [points, pointId])

  const pointIdRef = useRef(pointId)
  pointIdRef.current = pointId
  const pointsRef = useRef(points)
  pointsRef.current = points

  // Warm camera stream: keep mounted while paused so resuming takes 0ms.
  const [cameraMounted, setCameraMounted] = useState(true)
  const [cameraOpen, setCameraOpen] = useState(true)
  const [continuousScan, setContinuousScan] = useState(false)

  // Manual search / barcode input
  const [manualQuery, setManualQuery] = useState("")
  const [suggestions, setSuggestions] = useState<CatalogProduct[]>([])
  const [suggestOpen, setSuggestOpen] = useState(false)
  const manualWrapRef = useRef<HTMLDivElement>(null)

  // Active item card
  const [cardOpen, setCardOpen] = useState(false)
  const [barcode, setBarcode] = useState("")
  const [name, setName] = useState("")
  const [category, setCategory] = useState("")
  const [qty, setQty] = useState(1)
  const [madeAt, setMadeAt] = useState("")
  const [expiresAt, setExpiresAt] = useState("")
  const [shelfAmount, setShelfAmount] = useState("")
  const [shelfUnit, setShelfUnit] = useState<ShelfUnit>("m")
  const [shelfDayOffset, setShelfDayOffset] = useState(0)
  const [keepDates, setKeepDates] = useState(false)
  const [lookingUp, setLookingUp] = useState(false)
  const [crptChecking, setCrptChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const scanSeqRef = useRef(0)
  const crptAbortRef = useRef<AbortController | null>(null)
  const keepDatesRef = useRef(keepDates)
  keepDatesRef.current = keepDates
  const userTouchedRef = useRef({ name: false, madeAt: false, expiresAt: false })
  const madeInputRef = useRef<HTMLInputElement>(null)
  const expiresInputRef = useRef<HTMLInputElement>(null)

  // Seed shelf-life memory (v2 with dayOffset) from existing point lots once loaded.
  useEffect(() => {
    if (lots && lots.length > 0) {
      seedShelfLifeFromEntries(lots)
    }
  }, [lots])

  const pointItems = useMemo(
    () => (points ?? []).map((p) => ({ value: p._id, label: p.name })),
    [points],
  )

  const recentLots = useMemo(() => {
    if (!lots) return []
    return lots
      .slice()
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .slice(0, 15)
  }, [lots])

  // Check if the currently scanned product already has active lots on this point.
  const existingMatches = useMemo(() => {
    if (!lots || !cardOpen || (!barcode && !name.trim())) return []
    const wantedCodes = barcode ? new Set(barcodeVariants(barcode)) : null
    const nameKey = name.trim().toLowerCase().replace(/ё/g, "е")
    return lots
      .filter((lot) => {
        if (wantedCodes && lot.barcode) {
          const hit = splitBarcodes(lot.barcode).some((token) =>
            barcodeVariants(token).some((v) => wantedCodes.has(v)),
          )
          if (hit) return true
        }
        return (
          Boolean(nameKey) &&
          lot.name.trim().toLowerCase().replace(/ё/g, "е") === nameKey
        )
      })
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
  }, [lots, cardOpen, barcode, name])

  // Instant RAM search first; only debounce network if catalog isn't synced yet.
  useEffect(() => {
    const q = manualQuery.trim()
    if (q.length < 2 || looksLikeBarcode(q)) {
      setSuggestions([])
      return
    }
    const instant = searchCatalogInstant(pointIdRef.current, q, 12)
    if (instant !== null) {
      setSuggestions(instant)
      setSuggestOpen(instant.length > 0)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void searchCatalog(q, pointIdRef.current).then((list) => {
        if (!cancelled) {
          setSuggestions(list ?? [])
          setSuggestOpen(true)
        }
      })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [manualQuery, pointId])

  function recomputeExpiry(
    currentMadeAt: string,
    amountStr: string,
    unit: ShelfUnit,
    dayOffset = 0,
  ) {
    const parsedMade =
      parseAnyDateToISO(currentMadeAt) ||
      (isValidLocal(currentMadeAt) ? currentMadeAt : null)
    const num = Number(amountStr)
    if (parsedMade && Number.isSafeInteger(num) && num > 0) {
      setExpiresAt(addShelfLife(parsedMade, num, unit, dayOffset))
    }
  }

  function focusDateFieldBySettings() {
    const target = appSettingsRef.current.scanAutoFocus
    if (target === "none") return
    window.setTimeout(() => {
      if (target === "madeAt") {
        madeInputRef.current?.focus()
      } else {
        expiresInputRef.current?.focus()
      }
    }, 60)
  }

  function applyProductToCard(
    product: CatalogProduct | null,
    code: string,
    gs1Dates?: { expiresAt?: string; madeAt?: string },
  ) {
    userTouchedRef.current = { name: false, madeAt: false, expiresAt: false }
    setCardOpen(true)
    setBarcode(code)
    setQty(1)

    if (product) {
      setName(product.name)
      setCategory(product.category ?? "")
    } else {
      setName("")
      setCategory("")
    }

    const localRemembered = getRememberedShelfLife({
      barcode: code,
      name: product?.name,
    })
    const serverRemembered =
      product?.shelfAmount && product.shelfUnit
        ? {
            amount: product.shelfAmount,
            unit: product.shelfUnit,
            dayOffset: product.shelfDayOffset ?? 0,
            updatedAt: 0,
          }
        : null
    const remembered = localRemembered ?? serverRemembered

    const nextMade = gs1Dates?.madeAt || (keepDates ? madeAt : "")
    if (gs1Dates?.madeAt) {
      setMadeAt(gs1Dates.madeAt)
    } else if (!keepDates) {
      setMadeAt("")
    }

    const defaultOffset = appSettingsRef.current.defaultInclusiveExpiry ? -1 : 0
    const nextOffset = remembered ? (remembered.dayOffset ?? 0) : defaultOffset
    if (remembered) {
      setShelfAmount(String(remembered.amount))
      setShelfUnit(remembered.unit)
      setShelfDayOffset(nextOffset)
    } else {
      setShelfAmount("")
      setShelfDayOffset(defaultOffset)
    }

    let resolvedExpiry = ""
    if (gs1Dates?.expiresAt) {
      resolvedExpiry = gs1Dates.expiresAt
      setExpiresAt(gs1Dates.expiresAt)
    } else if (remembered && nextMade) {
      const parsedMade =
        parseAnyDateToISO(nextMade) ||
        (isValidLocal(nextMade) ? nextMade : null)
      resolvedExpiry = parsedMade
        ? addShelfLife(
            parsedMade,
            remembered.amount,
            remembered.unit,
            nextOffset,
          )
        : ""
      setExpiresAt(resolvedExpiry)
    } else if (!keepDates) {
      setExpiresAt("")
    } else {
      resolvedExpiry = expiresAt
    }

    // Auto-focus according to user preference (default: always «Изготовлено»).
    if (product && !resolvedExpiry) {
      focusDateFieldBySettings()
    }

    return remembered
  }

  function applyCrptDatesToCard(
    crpt: CrptLookupResult,
    seq: number,
    hadProduct: boolean,
  ) {
    if (seq !== scanSeqRef.current) return

    if (!hadProduct && !userTouchedRef.current.name && crpt.productName) {
      setName(crpt.productName)
      if (crpt.category) setCategory((prev) => prev || crpt.category || "")
    }

    const canFillDates = !keepDatesRef.current
    const appliedMade =
      canFillDates && !userTouchedRef.current.madeAt && crpt.madeAt
        ? crpt.madeAt
        : undefined
    const appliedExp =
      canFillDates && !userTouchedRef.current.expiresAt && crpt.expiresAt
        ? crpt.expiresAt
        : undefined

    if (appliedMade) setMadeAt(appliedMade)
    if (appliedExp) setExpiresAt(appliedExp)

    if (appliedMade && appliedExp) {
      const inferred = inferShelfLife(appliedMade, appliedExp)
      if (inferred) {
        setShelfAmount(String(inferred.amount))
        setShelfUnit(inferred.unit)
        setShelfDayOffset(inferred.dayOffset)
      }
    }

    if (crpt.isBlocked) {
      toast.warning("Честный ЗНАК: марка заблокирована", {
        description: appliedExp ? `Годен до ${formatDate(appliedExp)}` : undefined,
      })
    } else if (appliedExp) {
      toast.success(`Честный ЗНАК: до ${formatDate(appliedExp)}`, {
        description: appliedMade ? `Изготовлено ${formatDate(appliedMade)}` : undefined,
      })
    } else if (!hadProduct && crpt.productName) {
      toast.success(`Честный ЗНАК: ${crpt.productName}`)
    }
  }

  function startCrptDataMatrixLookup(
    rawDm: string,
    seq: number,
    hadProduct: boolean,
    signal: AbortSignal,
  ) {
    setCrptChecking(true)
    void lookupCrptDataMatrix(rawDm, { signal })
      .then((crpt) => {
        if (seq !== scanSeqRef.current || !crpt?.found) return
        applyCrptDatesToCard(crpt, seq, hadProduct)
      })
      .finally(() => {
        if (seq === scanSeqRef.current) setCrptChecking(false)
      })
  }

  async function handleScan(rawCode: string) {
    const clean = rawCode.trim()
    if (!clean) return

    const qrPointId = parsePointQrUrl(clean)
    if (qrPointId) {
      const target = pointsRef.current?.find((p) => p._id === qrPointId)
      if (qrPointId === pointIdRef.current) {
        toast.info(
          target ? `Уже открыта точка «${target.name}»` : "Эта точка уже выбрана",
        )
        return
      }
      setPointIdInUrl(qrPointId)
      toast.success(
        target ? `Открыта точка «${target.name}»` : "Точка переключена по QR-коду",
      )
      return
    }

    const gs1 = parseGs1DataMatrix(clean)
    const queryCode = gs1 ? gs1.barcode : clean
    const gs1Dates = gs1
      ? { expiresAt: gs1.expiresAt, madeAt: gs1.madeAt }
      : undefined

    const pid = pointIdRef.current
    if (!pid) {
      toast.error("Сначала создайте точку на странице «Точки»")
      return
    }

    crptAbortRef.current?.abort()
    const crptController = new AbortController()
    crptAbortRef.current = crptController
    setCrptChecking(false)

    const seq = ++scanSeqRef.current
    if (!continuousScan) {
      setCameraOpen(false)
    }

    // 1. Instant 0ms synchronous lookup in local RAM catalog index!
    const instantHit = lookupBarcodeInstant(pid, queryCode)
    if (instantHit) {
      setLookingUp(false)
      const remembered = applyProductToCard(instantHit, queryCode, gs1Dates)
      const dateNote = gs1?.expiresAt
        ? ` · до ${formatDate(gs1.expiresAt)}`
        : remembered
          ? ` · ${formatShelf(remembered.amount, remembered.unit)}`
          : ""
      toast.success(`${instantHit.name}${dateNote}`)
      if (gs1 && !gs1.expiresAt && appSettingsRef.current.crptLookup) {
        startCrptDataMatrixLookup(gs1.raw, seq, true, crptController.signal)
      }
      return
    }

    // 2. Fallback to server when catalog isn't synced yet or item is brand-new.
    setCardOpen(true)
    setBarcode(queryCode)
    setName("")
    setCategory("")
    setLookingUp(true)

    const hits = (await searchCatalog(queryCode, pid)) ?? []
    if (seq !== scanSeqRef.current) return

    const hit = matchCatalogByBarcode(hits, queryCode)
    if (hit) {
      setLookingUp(false)
      const remembered = applyProductToCard(hit, queryCode, gs1Dates)
      const dateNote = gs1?.expiresAt
        ? ` · до ${formatDate(gs1.expiresAt)}`
        : remembered
          ? ` · ${formatShelf(remembered.amount, remembered.unit)}`
          : ""
      toast.success(`${hit.name}${dateNote}`)
      if (gs1 && !gs1.expiresAt && appSettingsRef.current.crptLookup) {
        startCrptDataMatrixLookup(gs1.raw, seq, true, crptController.signal)
      }
      return
    }

    // 3. Unknown barcode/DataMatrix fallback via Honest Sign (CRPT) if enabled.
    if (appSettingsRef.current.crptLookup) {
      setCrptChecking(true)
      const crpt = gs1
        ? await lookupCrptDataMatrix(gs1.raw, { signal: crptController.signal })
        : await lookupCrptBarcode(queryCode, { signal: crptController.signal })
      if (seq !== scanSeqRef.current) return
      setCrptChecking(false)

      if (crpt?.found && (crpt.productName || crpt.expiresAt)) {
        setLookingUp(false)
        const syntheticProduct = crpt.productName
          ? {
              name: crpt.productName,
              barcode: queryCode,
              category: crpt.category ?? "",
            }
          : null
        applyProductToCard(syntheticProduct, queryCode, {
          madeAt: gs1?.madeAt ?? crpt.madeAt,
          expiresAt: gs1?.expiresAt ?? crpt.expiresAt,
        })
        if (crpt.isBlocked) {
          toast.warning(
            `Честный ЗНАК: марка заблокирована${crpt.productName ? ` · ${crpt.productName}` : ""}`,
          )
        } else {
          const expNote = crpt.expiresAt ? ` · до ${formatDate(crpt.expiresAt)}` : ""
          toast.success(
            `Честный ЗНАК: ${crpt.productName ?? queryCode}${expNote}`,
          )
        }
        return
      }
    }

    setLookingUp(false)
    setCrptChecking(false)
    applyProductToCard(null, queryCode, gs1Dates)
    playErrorFeedback()
    toast.error(`Штрихкод ${queryCode} не найден в каталоге`, {
      description: "Введите название вручную.",
    })
  }

  function handleManualSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = manualQuery.trim()
    if (!trimmed) return
    setSuggestOpen(false)
    if (looksLikeBarcode(trimmed) || parsePointQrUrl(trimmed)) {
      unlockScannerAudio()
      playScanFeedback()
      void handleScan(trimmed)
      setManualQuery("")
      return
    }
    if (suggestions[0]) {
      pickSuggestion(suggestions[0])
      return
    }
    setCardOpen(true)
    setName(trimmed)
    setBarcode("")
    setQty(1)
    setManualQuery("")
    if (!continuousScan) setCameraOpen(false)
    focusDateFieldBySettings()
  }

  function pickSuggestion(product: CatalogProduct) {
    const code = product.barcode.split(/\s+/)[0] ?? ""
    applyProductToCard(product, code)
    setManualQuery("")
    setSuggestions([])
    setSuggestOpen(false)
    if (!continuousScan) setCameraOpen(false)
  }

  async function saveLot(mode: "next-item" | "another-date") {
    const cleanName = name.trim()
    if (!cleanName) {
      toast.error("Введите название товара")
      return
    }
    const finalExpires =
      parseAnyDateToISO(expiresAt) ||
      (isValidLocal(expiresAt) ? expiresAt : null)
    if (!finalExpires) {
      toast.error("Укажите дату «Годен до»")
      expiresInputRef.current?.focus()
      return
    }
    const finalMade =
      parseAnyDateToISO(madeAt) || (isValidLocal(madeAt) ? madeAt : "")
    if (finalMade && finalExpires < finalMade) {
      toast.error("«Годен до» не может быть раньше даты изготовления")
      expiresInputRef.current?.focus()
      return
    }

    const finalQty = Math.max(1, Math.floor(qty) || 1)
    const inferred = finalMade
      ? inferShelfLife(finalMade, finalExpires)
      : null
    const numAmount = Number(shelfAmount)
    const learnedShelf = inferred
      ? {
          amount: inferred.amount,
          unit: inferred.unit,
          dayOffset: inferred.dayOffset,
        }
      : numAmount > 0
        ? {
            amount: numAmount,
            unit: shelfUnit,
            dayOffset: shelfDayOffset,
          }
        : null

    if (learnedShelf) {
      rememberShelfLife({
        name: cleanName,
        barcode,
        amount: learnedShelf.amount,
        unit: learnedShelf.unit,
        dayOffset: learnedShelf.dayOffset,
      })
    }

    crptAbortRef.current?.abort()
    ++scanSeqRef.current
    setCrptChecking(false)
    setSaving(true)
    try {
      await actions.add({
        name: cleanName,
        category: category.trim(),
        madeAt: finalMade,
        expiresAt: finalExpires,
        barcode,
        qty: finalQty,
      })
      // Immediately keep the local RAM/IDB catalog index in sync with newly learned barcodes & shelf life.
      upsertCatalogIndexItem(pointIdRef.current, {
        name: cleanName,
        barcode,
        category: category.trim(),
        ...(learnedShelf
          ? {
              shelfAmount: learnedShelf.amount,
              shelfUnit: learnedShelf.unit,
              shelfDayOffset: learnedShelf.dayOffset,
            }
          : {}),
      })
      playScanFeedback()
      toast.success(
        finalQty > 1
          ? `Добавлено: ${cleanName} ×${finalQty}`
          : `Добавлено: ${cleanName}`,
        { description: `Годен до ${formatDate(finalExpires)}` },
      )

      if (mode === "another-date") {
        setQty(1)
        setExpiresAt("")
        setMadeAt("")
        focusDateFieldBySettings()
      } else {
        setName("")
        setCategory("")
        setBarcode("")
        setQty(1)
        setShelfAmount("")
        setShelfDayOffset(0)
        if (!keepDates) {
          setMadeAt("")
          setExpiresAt("")
        }
        setCardOpen(false)
        if (cameraMounted) setCameraOpen(true)
      }
    } catch (error) {
      toast.error("Не удалось добавить", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setSaving(false)
    }
  }

  const parsedExpires =
    parseAnyDateToISO(expiresAt) ||
    (isValidLocal(expiresAt) ? expiresAt : null)
  const daysLeft = parsedExpires ? daysUntil(parsedExpires) : null

  if (points !== undefined && points.length === 0) {
    return (
      <main className="mx-auto w-full max-w-lg px-3 py-8 pb-24">
        <Card>
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <StoreIcon />
              </EmptyMedia>
              <EmptyTitle>Сначала создайте точку</EmptyTitle>
              <EmptyDescription>
                У каждой точки свой список сроков и свой каталог товаров.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button render={<Link to="/" />}>Создать точку</Button>
            </EmptyContent>
          </Empty>
        </Card>
      </main>
    )
  }

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-3 px-3 pt-3 pb-24 sm:pt-5 sm:pb-12">
      {/* Top Point Bar */}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          {points && points.length > 0 ? (
            <Select
              items={pointItems}
              value={pointId ?? points[0]?._id ?? null}
              onValueChange={(next) => {
                if (next) setPointIdInUrl(next)
              }}
            >
              <SelectTrigger
                aria-label="Точка"
                size="lg"
                className="w-full bg-card font-medium"
              >
                <StoreIcon className="text-primary" />
                <SelectValue placeholder="Выберите точку" />
              </SelectTrigger>
              <SelectPopup>
                {pointItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <Skeleton className="h-10 w-full rounded-lg" />
          )}
        </div>
      </div>

      <Card className="relative z-20">
        {/* Keep stream mounted while paused for instant 0ms resume */}
        {cameraMounted && (
          <div
            className={cn(
              "relative w-full overflow-hidden rounded-t-[calc(var(--radius-2xl)-1px)] bg-zinc-950",
              cameraOpen ? "aspect-[16/10] max-h-64" : "hidden",
            )}
          >
            <CameraViewfinder
              compact
              continuous={continuousScan}
              paused={!cameraOpen}
              className="h-full w-full"
              onScanned={(code) => void handleScan(code)}
              onClose={() => setCameraOpen(false)}
            />
          </div>
        )}

        <CardPanel className="flex flex-col gap-2.5 p-3">
          {/* Compact controls row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {!cameraMounted || !cameraOpen ? (
                <Button
                  size="sm"
                  onClick={() => {
                    unlockScannerAudio()
                    setCameraMounted(true)
                    setCameraOpen(true)
                  }}
                >
                  <CameraIcon />
                  {cardOpen ? "Следующий" : "Открыть камеру"}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={() => {
                    setCameraMounted(false)
                    setCameraOpen(false)
                  }}
                >
                  <CameraOffIcon />
                  Закрыть
                </Button>
              )}

              {localCatalogCount !== null && localCatalogCount > 0 && (
                <Badge
                  variant="success"
                  size="sm"
                  className="gap-1 tabular-nums"
                  title="Товаров в каталоге на устройстве"
                >
                  <ZapIcon className="size-3" />
                  {localCatalogCount.toLocaleString("ru-RU")}
                </Badge>
              )}
            </div>

            <Label className="cursor-pointer gap-2 text-xs text-muted-foreground">
              <Switch
                checked={continuousScan}
                onCheckedChange={setContinuousScan}
              />
              <span>Непрерывно</span>
            </Label>
          </div>

          {/* Manual barcode or product name search */}
          <div
            ref={manualWrapRef}
            className="relative"
            onBlur={() => {
              window.setTimeout(() => {
                if (!manualWrapRef.current?.contains(document.activeElement)) {
                  setSuggestOpen(false)
                }
              }, 80)
            }}
          >
            <form onSubmit={handleManualSubmit} className="flex gap-2">
              <InputGroup className="flex-1 bg-background">
                <InputGroupInput
                  value={manualQuery}
                  onChange={(e) => setManualQuery(e.target.value)}
                  onFocus={() => {
                    if (suggestions.length > 0) setSuggestOpen(true)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && suggestOpen) {
                      e.preventDefault()
                      setSuggestOpen(false)
                    }
                  }}
                  placeholder="Штрихкод или название"
                  aria-label="Поиск по штрихкоду или названию"
                />
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="text-muted-foreground" />
                </InputGroupAddon>
                {manualQuery && (
                  <InputGroupAddon align="inline-end">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Очистить"
                      onClick={() => {
                        setManualQuery("")
                        setSuggestions([])
                      }}
                    >
                      <XIcon />
                    </Button>
                  </InputGroupAddon>
                )}
              </InputGroup>
              <Button type="submit" variant="secondary">
                Найти
              </Button>
            </form>

            {suggestOpen && suggestions.length > 0 && (
              <div className="absolute top-full left-0 z-40 mt-1.5 w-full overflow-hidden rounded-xl border border-border bg-popover shadow-lg/10">
                <ul className="max-h-64 divide-y divide-border/50 overflow-y-auto p-1">
                  {suggestions.map((product, i) => (
                    <li key={`${i}-${product.name}`}>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickSuggestion(product)}
                        className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent active:bg-accent"
                      >
                        <span className="text-sm leading-snug font-medium break-words text-foreground">
                          {product.name}
                        </span>
                        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="break-words">{product.category}</span>
                          <span className="shrink-0 font-mono tabular-nums">
                            {product.barcode.split(/\s+/)[0]}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </CardPanel>
      </Card>

      {/* Fast Scanned Product Card */}
      {cardOpen && (
        <Card>
          <CardHeader className="border-b border-border/70 px-4 py-2.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ScanBarcodeIcon className="size-4 text-primary" />
              {barcode ? (
                <Badge variant="outline" className="font-mono tabular-nums">
                  {barcode}
                </Badge>
              ) : (
                <span>Ручной ввод</span>
              )}
              {crptChecking && (
                <Badge variant="secondary" size="sm" className="gap-1">
                  <Spinner className="size-3" />
                  <span>ЧЗ</span>
                </Badge>
              )}
            </CardTitle>
            <CardAction>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Скрыть карточку"
                onClick={() => {
                  crptAbortRef.current?.abort()
                  ++scanSeqRef.current
                  setCrptChecking(false)
                  setCardOpen(false)
                  if (cameraMounted) setCameraOpen(true)
                }}
              >
                <XIcon />
              </Button>
            </CardAction>
          </CardHeader>

          <CardPanel className="space-y-3 p-4">
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="scan-name"
                className="text-xs text-muted-foreground"
              >
                Название товара
              </Label>
              {lookingUp ? (
                <div className="flex h-10 items-center gap-2 rounded-lg border border-input bg-background px-3 text-sm text-muted-foreground">
                  <Spinner className="size-4" />
                  <span>Ищу товар в каталоге…</span>
                </div>
              ) : (
                <Textarea
                  id="scan-name"
                  size="lg"
                  rows={1}
                  value={name}
                  onChange={(e) => {
                    userTouchedRef.current.name = true
                    setName(e.target.value)
                  }}
                  placeholder="Введите название товара"
                  className="bg-background font-medium [&_textarea]:min-h-10 [&_textarea]:resize-none"
                />
              )}

              {/* Existing stock indicator so staff know if this batch is already logged */}
              {!lookingUp && existingMatches.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
                  <PackageCheckIcon className="size-3.5 shrink-0 text-primary" />
                  <span>Уже на точке:</span>
                  {existingMatches.slice(0, 3).map((m) => (
                    <Badge
                      key={m.id}
                      variant="secondary"
                      size="sm"
                      className="tabular-nums"
                    >
                      {m.qty} шт до {formatDate(m.expiresAt)}
                    </Badge>
                  ))}
                  {existingMatches.length > 3 && (
                    <span>+{existingMatches.length - 3}</span>
                  )}
                </div>
              )}
            </div>

            {/* Dates first right under the product name — fastest 1-hand flow */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Изготовлено
                </span>
                <DateInput
                  inputRef={madeInputRef}
                  value={madeAt}
                  onChange={(iso) => {
                    userTouchedRef.current.madeAt = true
                    setMadeAt(iso)
                    if (iso && shelfAmount) {
                      recomputeExpiry(iso, shelfAmount, shelfUnit, shelfDayOffset)
                    }
                  }}
                  placeholder="ДД.ММ.ГГ"
                  ariaLabel="Дата изготовления"
                  className="bg-background"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Годен до
                </span>
                <DateInput
                  inputRef={expiresInputRef}
                  value={expiresAt}
                  onChange={(iso) => {
                    userTouchedRef.current.expiresAt = true
                    setExpiresAt(iso)
                  }}
                  placeholder="ДД.ММ.ГГ"
                  ariaLabel="Годен до"
                  className="bg-background"
                />
              </div>
            </div>

            {/* Shelf life calculator + Pin dates toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Input
                  type="text"
                  inputMode="numeric"
                  size="sm"
                  value={shelfAmount}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 4)
                    const defOffset = appSettings.defaultInclusiveExpiry ? -1 : 0
                    setShelfAmount(digits)
                    setShelfDayOffset(defOffset)
                    if (digits) {
                      recomputeExpiry(
                        madeAt || todayISO(),
                        digits,
                        shelfUnit,
                        defOffset,
                      )
                    }
                  }}
                  placeholder="Срок"
                  aria-label="Срок хранения"
                  className="w-16 bg-background [&_input]:text-center [&_input]:tabular-nums"
                />
                <SegmentedControl size="sm" aria-label="Единица срока">
                  {SHELF_UNITS.map((u) => (
                    <SegmentedControlItem
                      key={u.value}
                      data-pressed={shelfUnit === u.value ? "" : undefined}
                      aria-pressed={shelfUnit === u.value}
                      onClick={() => {
                        const defOffset = appSettings.defaultInclusiveExpiry ? -1 : 0
                        setShelfUnit(u.value)
                        setShelfDayOffset(defOffset)
                        if (shelfAmount) {
                          recomputeExpiry(
                            madeAt || todayISO(),
                            shelfAmount,
                            u.value,
                            defOffset,
                          )
                        }
                      }}
                    >
                      {u.label}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>

              <Toggle
                variant="outline"
                size="sm"
                pressed={keepDates}
                onPressedChange={setKeepDates}
                className="data-pressed:border-primary/40 data-pressed:bg-primary/10 data-pressed:text-primary"
              >
                <PinIcon />
                <span>Оставить дату</span>
              </Toggle>
            </div>

            {/* Quantity Stepper + Quick Chips */}
            <div className="flex flex-wrap items-center gap-2">
              <NumberField
                value={qty}
                min={1}
                max={9999}
                onValueChange={(next) => {
                  setQty(next && next >= 1 ? Math.floor(next) : 1)
                }}
                className="w-28"
              >
                <NumberFieldGroup className="bg-background">
                  <NumberFieldDecrement aria-label="Уменьшить количество" />
                  <NumberFieldInput aria-label="Количество" />
                  <NumberFieldIncrement aria-label="Увеличить количество" />
                </NumberFieldGroup>
              </NumberField>

              <div className="flex flex-wrap items-center gap-1">
                {QTY_PRESETS.map((preset) => (
                  <Button
                    key={preset}
                    size="sm"
                    variant={qty === preset ? "default" : "outline"}
                    className="min-w-9 px-2 tabular-nums"
                    onClick={() => setQty(preset)}
                  >
                    ×{preset}
                  </Button>
                ))}
              </div>
            </div>

            {/* Dynamic days remaining status */}
            {daysLeft !== null && parsedExpires && (
              <Alert
                variant={
                  daysLeft < 0
                    ? "error"
                    : daysLeft <= 7
                      ? "warning"
                      : daysLeft <= 30
                        ? "info"
                        : "success"
                }
                className="py-2"
              >
                {daysLeft < 0 ? <AlertCircleIcon /> : <CalendarClockIcon />}
                <AlertTitle className="flex items-center justify-between gap-2 text-xs">
                  <span>
                    {daysLeft < 0
                      ? `Просрочено на ${Math.abs(daysLeft)} ${pluralRu(Math.abs(daysLeft), "день", "дня", "дней")}`
                      : daysLeft === 0
                        ? "Истекает сегодня!"
                        : `Осталось: ${daysLeft} ${pluralRu(daysLeft, "день", "дня", "дней")}`}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    до {formatDate(parsedExpires)}
                  </span>
                </AlertTitle>
              </Alert>
            )}

            {/* Primary & "+ another expiry" actions */}
            <div className="flex gap-2 pt-0.5">
              <Button
                size="xl"
                loading={saving}
                className="flex-1"
                onClick={() => void saveLot("next-item")}
              >
                <CheckIcon />
                <span>{qty > 1 ? `Добавить · ${qty} шт` : "Добавить"}</span>
              </Button>
              <Button
                variant="outline"
                size="xl"
                disabled={saving}
                title="Сохранить эту партию и сразу ввести другой срок для этого же товара"
                onClick={() => void saveLot("another-date")}
              >
                + ещё срок
              </Button>
            </div>
          </CardPanel>
        </Card>
      )}

      {/* Recent lots on this point (live synced) */}
      <CardFrame>
        <CardFrameHeader className="px-4 py-3">
          <CardFrameTitle className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate">
              Последние партии
            </span>
            <Badge variant="secondary" size="sm" className="tabular-nums">
              {lots?.length ?? 0}
            </Badge>
          </CardFrameTitle>
          {!cardOpen && (
            <CardFrameAction>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setCardOpen(true)
                  setCameraOpen(false)
                }}
              >
                <PlusIcon />
                Вручную
              </Button>
            </CardFrameAction>
          )}
        </CardFrameHeader>

        <Card>
          {recentLots.length === 0 ? (
            <Empty className="py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ScanBarcodeIcon />
                </EmptyMedia>
                <EmptyTitle className="text-base">
                  Пока нет партий
                </EmptyTitle>
                <EmptyDescription>
                  Отсканируйте штрихкод или добавьте товар вручную.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <CardPanel className="divide-y divide-border/60 p-0">
              {recentLots.map((lot) => {
                const dLeft = daysUntil(lot.expiresAt)
                const armed = confirmDeleteId === lot.id
                return (
                  <div
                    key={lot.id}
                    className="flex items-center justify-between gap-2 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start gap-1.5">
                        <span className="min-w-0 text-sm leading-snug font-medium break-words text-foreground">
                          {lot.name}
                        </span>
                        {lot.qty > 1 && (
                          <Badge
                            variant="secondary"
                            size="sm"
                            className="mt-0.5 shrink-0 tabular-nums"
                          >
                            ×{lot.qty}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={daysBadgeVariant(dLeft)}
                          size="sm"
                          className="tabular-nums"
                        >
                          до {formatDate(lot.expiresAt)}
                        </Badge>
                        {lot.category && (
                          <span className="text-xs break-words text-muted-foreground">
                            {lot.category}
                          </span>
                        )}
                      </div>
                    </div>

                    {armed ? (
                      <Button
                        size="xs"
                        variant="destructive"
                        onClick={() => {
                          setConfirmDeleteId(null)
                          void actions
                            .remove(lot.id, lot.qty)
                            .then(() => toast.info(`Удалено: ${lot.name}`))
                        }}
                      >
                        Удалить?
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Удалить «${lot.name}»`}
                        className="shrink-0 text-muted-foreground hover:text-destructive-foreground"
                        onClick={() => setConfirmDeleteId(lot.id)}
                      >
                        <Trash2Icon />
                      </Button>
                    )}
                  </div>
                )
              })}
            </CardPanel>
          )}
        </Card>
      </CardFrame>
    </main>
  )
}

export const Route = createFileRoute("/scan")({
  validateSearch: (search: Record<string, unknown>): { point?: string } =>
    typeof search.point === "string" && search.point
      ? { point: search.point }
      : {},
  component: ScanPage,
})
