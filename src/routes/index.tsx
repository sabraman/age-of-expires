"use client"

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { useMutation, useQuery } from "convex/react"
import {
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  FileSpreadsheetIcon,
  ListChecksIcon,
  MoreHorizontalIcon,
  PackageIcon,
  PackageMinusIcon,
  PencilIcon,
  PlusIcon,
  ScanBarcodeIcon,
  SearchIcon,
  SearchXIcon,
  SlidersHorizontalIcon,
  SplitIcon,
  StoreIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { AcceptBanner } from "@/components/accept-shipment"
import { CameraScanButton } from "@/components/camera-scanner"
import {
  CatalogDropOverlay,
  CatalogUploadButton,
  uploadCatalogFile,
} from "@/components/catalog-import"
import { DateInput } from "@/components/date-input"
import { LotsImportButton } from "@/components/lots-import"
import { MobileHelperButton, usePhoneScanner, type PhoneScanner } from "@/components/mobile-helper"
import { LotDialogs, type LotDialogKind } from "@/components/row-operations"
import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardFrame, CardFrameFooter, CardPanel } from "@/components/ui/card"
import {
  Drawer,
  DrawerClose,
  DrawerDescription,
  DrawerHeader,
  DrawerMenu,
  DrawerMenuItem,
  DrawerMenuSeparator,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
} from "@/components/ui/drawer"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "@/components/ui/menu"
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs"
import { WaybillButton } from "@/components/waybill"
import {
  categoryKey,
  cleanCategory,
  uniqueCategories,
} from "@/lib/categories"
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
  TIER_LABEL,
  TIER_ORDER,
  relativeExpiry,
  tierOf,
  type Tier,
} from "@/lib/expiry"
import { exportEntriesToExcel } from "@/lib/export-excel"
import {
  lookupBarcodeInstant,
  searchCatalogInstant,
  syncPointCatalog,
  upsertCatalogIndexItem,
} from "@/lib/catalog-index"
import { getAppSettings, useAppSettings } from "@/lib/settings"
import {
  lookupCrptBarcode,
  lookupCrptDataMatrix,
} from "@/lib/crpt"
import {
  looksLikeBarcode,
  matchCatalogByBarcode,
  parseGs1DataMatrix,
  searchCatalog,
  type CatalogProduct,
} from "@/lib/products"
import {
  getRememberedShelfLife,
  inferShelfLife,
  rememberShelfLife,
  seedShelfLifeFromEntries,
} from "@/lib/shelf-life-memory"
import {
  dispatchScan,
  onScan,
  parsePointQrUrl,
  setPointIdInUrl,
  useLotActions,
  useLots,
  usePointId,
  usePoints,
  type LotActions,
  type LotRow,
  type Point,
} from "@/lib/store"
import { toast } from "@/lib/toast"
import type { ShelfUnit } from "@/lib/types"
import { cn } from "@/lib/utils"

// ---------------------------------------------------------------- constants

const UNITS: { value: ShelfUnit; short: string; title: string }[] = [
  { value: "d", short: "д", title: "Дни" },
  { value: "m", short: "мес", title: "Месяцы" },
  { value: "y", short: "г", title: "Годы" },
]

type StatusFilter = "all" | Tier
type SortKey = "expiry" | "added" | "name"

const NO_CATEGORY = "__none__"

const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "Все" },
  ...TIER_ORDER.map((tier) => ({ value: tier, label: TIER_LABEL[tier] })),
]

const SORT_ITEMS: { value: SortKey; label: string }[] = [
  { value: "expiry", label: "По сроку" },
  { value: "added", label: "Сначала новые" },
  { value: "name", label: "По названию" },
]

const TIER_BADGE_VARIANT: Record<Tier, NonNullable<BadgeProps["variant"]>> = {
  expired: "error",
  urgent: "warning",
  soon: "warning",
  month: "info",
  ok: "success",
}

// ---------------------------------------------------------------- helpers

interface Draft {
  name: string
  category: string
  madeAt: string
  expiresAt: string
  amount: string
  unit: ShelfUnit
  dayOffset: number
  barcode: string
}

function parseAmount(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function applyShelf(
  draft: Draft,
  patch: Partial<Pick<Draft, "madeAt" | "amount" | "unit" | "dayOffset">>,
): Draft {
  const next = { ...draft, ...patch }
  const amount = parseAmount(next.amount)
  const parsedMade =
    parseAnyDateToISO(next.madeAt) || (isValidLocal(next.madeAt) ? next.madeAt : null)
  if (amount && parsedMade) {
    next.expiresAt = addShelfLife(parsedMade, amount, next.unit, next.dayOffset)
  }
  return next
}

function effectiveExpiry(draft: Draft): string {
  const parsedExp =
    parseAnyDateToISO(draft.expiresAt) ||
    (isValidLocal(draft.expiresAt) ? draft.expiresAt : null)
  if (parsedExp) return parsedExp
  return applyShelf(draft, {}).expiresAt
}

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, " ")
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replace(/ё/g, "е")
}

function matchesStatus(
  expiresAt: string,
  status: StatusFilter,
  now: number,
): boolean {
  if (status === "all") return true

  const days = daysUntil(expiresAt, new Date(now))
  if (status === "expired") return days < 0
  if (status === "urgent") return days === 0
  if (status === "soon") return days >= 0 && days <= 7
  if (status === "month") return days >= 0 && days <= 30
  return days > 30
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function FormField({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-xs leading-none font-medium text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  )
}

// ---------------------------------------------------------------- unit switch

function UnitSwitch({
  value,
  onChange,
}: {
  value: ShelfUnit
  onChange: (unit: ShelfUnit) => void
}) {
  return (
    <SegmentedControl size="sm" role="group" aria-label="Единица срока">
      {UNITS.map((unit) => {
        const active = unit.value === value
        return (
          <SegmentedControlItem
            key={unit.value}
            data-pressed={active ? "" : undefined}
            aria-pressed={active}
            aria-label={unit.title}
            title={unit.title}
            onClick={() => onChange(unit.value)}
            className="px-2 text-xs"
          >
            {unit.short}
          </SegmentedControlItem>
        )
      })}
    </SegmentedControl>
  )
}

// ---------------------------------------------------------------- category combobox

interface CategoryOption {
  kind: "existing" | "create"
  value: string
}

function CategoryCombobox({
  value,
  onChange,
  options,
  inputRef,
}: {
  value: string
  onChange: (value: string) => void
  options: string[]
  inputRef?: RefObject<HTMLInputElement | null>
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const trimmed = cleanCategory(value)
  const key = categoryKey(trimmed)

  const items = useMemo<CategoryOption[]>(() => {
    const matches = options.filter((option) =>
      key ? categoryKey(option).includes(key) : true,
    )
    const exact = matches.some((option) => categoryKey(option) === key)
    const list: CategoryOption[] = matches.map((option) => ({
      kind: "existing",
      value: option,
    }))
    if (trimmed && !exact) list.push({ kind: "create", value: trimmed })
    return list
  }, [key, options, trimmed])

  useEffect(() => {
    setActive(0)
  }, [key])

  useEffect(() => {
    setActive((index) => Math.min(index, Math.max(items.length - 1, 0)))
  }, [items.length])

  function choose(item: CategoryOption) {
    onChange(item.value)
    setOpen(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (event.key === "ArrowDown") {
        event.preventDefault()
        setOpen(true)
      }
      return
    }

    if (event.key === "ArrowDown") {
      event.preventDefault()
      event.stopPropagation()
      setActive((index) => Math.min(index + 1, Math.max(items.length - 1, 0)))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      event.stopPropagation()
      setActive((index) => Math.max(index - 1, 0))
    } else if (event.key === "Enter") {
      if (items[active]) {
        event.preventDefault()
        event.stopPropagation()
        choose(items[active])
      } else {
        setOpen(false)
      }
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === "Tab") {
      setOpen(false)
    }
  }

  return (
    <div
      ref={rootRef}
      className="relative"
      onBlur={() => {
        window.setTimeout(() => {
          if (!rootRef.current?.contains(document.activeElement)) {
            setOpen(false)
          }
        }, 80)
      }}
    >
      <InputGroup className="bg-card">
        <InputGroupInput
          ref={inputRef}
          value={value}
          onChange={(event) => {
            onChange(event.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Без категории"
          aria-label="Категория"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && items[active] ? `${listId}-option-${active}` : undefined
          }
          autoComplete="off"
          maxLength={60}
        />
        <InputGroupAddon align="inline-end">
          <ChevronDownIcon className="text-muted-foreground" />
        </InputGroupAddon>
      </InputGroup>

      {open && (
        <div className="absolute top-[calc(100%+0.35rem)] right-0 z-30 w-full min-w-52 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover shadow-lg/10">
          {items.length === 0 ? (
            <p className="px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {options.length === 0
                ? "Введите название категории."
                : "Ничего не найдено."}
            </p>
          ) : (
            <ul
              id={listId}
              role="listbox"
              aria-label="Категории"
              className="max-h-56 overflow-y-auto p-1"
            >
              {items.map((item, index) => {
                const selected =
                  item.kind === "existing" && categoryKey(item.value) === key
                return (
                  <li
                    key={`${item.kind}-${item.value}`}
                    id={`${listId}-option-${index}`}
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(item)}
                    className={cn(
                      "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm",
                      index === active && "bg-accent text-accent-foreground",
                    )}
                  >
                    {item.kind === "create" ? (
                      <>
                        <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">Создать «{item.value}»</span>
                      </>
                    ) : (
                      <>
                        <span className="truncate">{item.value}</span>
                        {selected && (
                          <CheckIcon className="ml-auto size-3.5 shrink-0 text-primary" />
                        )}
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- form fields

function ShelfField({
  draft,
  defaultDayOffset = 0,
  onChange,
  className,
}: {
  draft: Draft
  defaultDayOffset?: number
  onChange: (next: Draft) => void
  className?: string
}) {
  return (
    <FormField label="Срок хранения" className={className}>
      <div className="flex items-center gap-1.5">
        <Input
          inputMode="numeric"
          pattern="[0-9]*"
          value={draft.amount}
          onChange={(event) =>
            onChange(
              applyShelf(draft, {
                amount: event.target.value.replace(/\D/g, "").slice(0, 4),
                dayOffset: defaultDayOffset,
              }),
            )
          }
          placeholder="—"
          aria-label="Срок годности"
          maxLength={4}
          className="w-16 bg-card [&_input]:text-center [&_input]:tabular-nums"
        />
        <UnitSwitch
          value={draft.unit}
          onChange={(unit) =>
            onChange(applyShelf(draft, { unit, dayOffset: defaultDayOffset }))
          }
        />
      </div>
    </FormField>
  )
}

function firstBarcode(product: CatalogProduct): string {
  return product.barcode.split(/\s+/)[0] ?? ""
}

// ---------------------------------------------------------------- add form

function AddForm({
  scanner,
  onOpenChange,
  pointId,
  categories,
  actions,
}: {
  scanner: PhoneScanner
  onOpenChange: (open: boolean) => void
  pointId: string | null
  categories: string[]
  actions: LotActions
}) {
  const navigate = useNavigate()
  const [appSettings] = useAppSettings()
  const defaultDayOffset = appSettings.defaultInclusiveExpiry ? -1 : 0
  const pointIdRef = useRef(pointId)
  pointIdRef.current = pointId
  const [draft, setDraft] = useState<Draft>({
    name: "",
    category: "",
    madeAt: "",
    expiresAt: "",
    amount: "",
    unit: "d",
    dayOffset: 0,
    barcode: "",
  })
  const [suggestions, setSuggestions] = useState<CatalogProduct[]>([])
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [suggestIndex, setSuggestIndex] = useState(0)
  const nameId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const nameWrapRef = useRef<HTMLDivElement>(null)
  const categoryRef = useRef<HTMLInputElement>(null)
  const scanSeqRef = useRef(0)
  const crptAbortRef = useRef<AbortController | null>(null)
  const scanBarcodeRef = useRef<(code: string) => Promise<void>>(async () => {})

  useEffect(() => {
    const needle = draft.name.trim()
    if (needle.length < 2) {
      setSuggestions([])
      return
    }

    const instant = searchCatalogInstant(pointId, needle, 12)
    if (instant !== null) {
      setSuggestions(instant)
      return
    }

    let cancelled = false
    const timer = setTimeout(() => {
      void searchCatalog(needle, pointId).then((list) => {
        if (!cancelled) setSuggestions(list ?? [])
      })
    }, 220)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [draft.name, pointId])

  useEffect(() => {
    setSuggestIndex(0)
  }, [suggestions.length])

  useEffect(
    () =>
      onScan((scan) => {
        onOpenChange(true)
        void scanBarcodeRef.current(scan.code)
      }),
    [onOpenChange],
  )

  const pending = scanner.pending
  const [loaded, setLoaded] = useState("")
  const lastScan = useRef("")
  const hasDraft = Boolean(draft.name || draft.barcode || draft.expiresAt || draft.amount || draft.category || draft.madeAt)

  useEffect(() => {
    if (!pending) return
    onOpenChange(true)
  }, [pending?.id, onOpenChange])

  useEffect(() => {
    if (!pending || hasDraft || lastScan.current === pending.id) return
    lastScan.current = pending.id
    setLoaded(pending.id)
    void scanBarcodeRef.current(pending.code).catch(() => {
      toast.error("Не удалось найти товар. Повторите сканирование.")
    })
  }, [pending, hasDraft])

  function applyProduct(
    product: CatalogProduct,
    typedCode?: string,
    extractedDates?: { expiresAt?: string; madeAt?: string },
  ) {
    const gs1 = parseGs1DataMatrix(typedCode ?? "")
    const barcode = gs1
      ? gs1.barcode
      : looksLikeBarcode(typedCode ?? "")
        ? (typedCode as string)
        : firstBarcode(product)

    const localRemembered = getRememberedShelfLife({
      barcode,
      name: product.name,
    })
    const serverRemembered =
      product.shelfAmount && product.shelfUnit
        ? {
            amount: product.shelfAmount,
            unit: product.shelfUnit,
            dayOffset: product.shelfDayOffset ?? 0,
            updatedAt: 0,
          }
        : null
    const remembered = localRemembered ?? serverRemembered

    setDraft((current) => {
      const base = {
        ...current,
        name: product.name,
        category: product.category || current.category,
        barcode,
      }

      const directMade = extractedDates?.madeAt ?? gs1?.madeAt
      const directExp = extractedDates?.expiresAt ?? gs1?.expiresAt

      if (directExp || directMade) {
        return {
          ...base,
          madeAt: directMade || current.madeAt,
          expiresAt: directExp || current.expiresAt,
          amount: remembered ? String(remembered.amount) : "",
          unit: remembered ? remembered.unit : "d",
          dayOffset: remembered?.dayOffset ?? 0,
        }
      }

      if (remembered) {
        const offset = remembered.dayOffset ?? 0
        const nextDraft: Draft = {
          ...base,
          amount: String(remembered.amount),
          unit: remembered.unit,
          dayOffset: offset,
        }
        const parsedMade =
          parseAnyDateToISO(current.madeAt) ||
          (isValidLocal(current.madeAt) ? current.madeAt : null)
        if (parsedMade) {
          nextDraft.expiresAt = addShelfLife(
            parsedMade,
            remembered.amount,
            remembered.unit,
            offset,
          )
        } else {
          nextDraft.madeAt = ""
          nextDraft.expiresAt = ""
        }
        return nextDraft
      }
      return applyShelf({ ...base, dayOffset: 0 }, {})
    })
    setSuggestOpen(false)

    const directExp = extractedDates?.expiresAt ?? gs1?.expiresAt
    if (directExp) {
      toast.success(`Срок годности из марки: до ${formatDate(directExp)}`)
    } else if (remembered && !pending) {
      toast.info(
        `Привычный срок: ${formatShelf(remembered.amount, remembered.unit)} (укажите дату изг.)`,
      )
    }
  }

  async function applyCrptDatesOnForm(rawDm: string, seq: number, signal: AbortSignal) {
    const crpt = await lookupCrptDataMatrix(rawDm, { signal })
    if (seq !== scanSeqRef.current || !crpt?.found) return
    if (!crpt.madeAt && !crpt.expiresAt) return

    setDraft((current) => {
      const nextMade = current.madeAt || crpt.madeAt || ""
      const nextExpires = current.expiresAt || crpt.expiresAt || ""
      const inferred = nextMade && nextExpires ? inferShelfLife(nextMade, nextExpires) : null
      return {
        ...current,
        madeAt: nextMade,
        expiresAt: nextExpires,
        ...(inferred
          ? {
              amount: String(inferred.amount),
              unit: inferred.unit,
              dayOffset: inferred.dayOffset,
            }
          : {}),
      }
    })
    if (crpt.isBlocked) {
      toast.warning("Честный ЗНАК: марка заблокирована", {
        description: crpt.expiresAt ? `Годен до ${formatDate(crpt.expiresAt)}` : undefined,
      })
    } else if (crpt.expiresAt) {
      toast.success(`Честный ЗНАК: до ${formatDate(crpt.expiresAt)}`, {
        description: crpt.madeAt ? `Изготовлено ${formatDate(crpt.madeAt)}` : undefined,
      })
    }
  }

  async function scanBarcode(code: string) {
    const clean = code.trim()

    const qrPointId = parsePointQrUrl(clean)
    if (qrPointId && !pending) {
      toast.success("Открываю мобильный сканер для выбранной точки")
      void navigate({ to: "/scan", search: { point: qrPointId } })
      return
    }

    const gs1 = parseGs1DataMatrix(clean)
    const queryCode = gs1 ? gs1.barcode : clean
    crptAbortRef.current?.abort()
    const crptController = new AbortController()
    crptAbortRef.current = crptController
    const seq = ++scanSeqRef.current
    const gs1Dates = gs1
      ? { expiresAt: gs1.expiresAt, madeAt: gs1.madeAt }
      : undefined
    const crptEnabled = getAppSettings().crptLookup

    const instantHit = lookupBarcodeInstant(pointIdRef.current, queryCode)
    if (instantHit) {
      setSuggestions([instantHit])
      setSuggestIndex(0)
      applyProduct(instantHit, queryCode, gs1Dates)
      if (gs1 && !gs1.expiresAt && crptEnabled) {
        void applyCrptDatesOnForm(gs1.raw, seq, crptController.signal)
      }
      return
    }

    const list = (await searchCatalog(queryCode, pointIdRef.current)) ?? []
    if (seq !== scanSeqRef.current) return

    setSuggestions(list)
    setSuggestIndex(0)

    const hit = matchCatalogByBarcode(list, queryCode)

    if (hit) {
      applyProduct(hit, queryCode, gs1Dates)
      if (gs1 && !gs1.expiresAt && crptEnabled) {
        void applyCrptDatesOnForm(gs1.raw, seq, crptController.signal)
      }
      return
    }

    if (crptEnabled) {
      const crpt = gs1
        ? await lookupCrptDataMatrix(gs1.raw, { signal: crptController.signal })
        : await lookupCrptBarcode(queryCode, { signal: crptController.signal })
      if (seq !== scanSeqRef.current) return
      if (crpt?.found && (crpt.productName || crpt.expiresAt)) {
        const synthetic: CatalogProduct = {
          name: crpt.productName ?? queryCode,
          barcode: queryCode,
          category: crpt.category ?? "",
        }
        applyProduct(synthetic, queryCode, {
          madeAt: gs1?.madeAt ?? crpt.madeAt,
          expiresAt: gs1?.expiresAt ?? crpt.expiresAt,
        })
        if (crpt.isBlocked) {
          toast.warning(`Честный ЗНАК: марка заблокирована · ${synthetic.name}`)
        } else {
          toast.success(`Честный ЗНАК: ${synthetic.name}`)
        }
        return
      }
    }

    setSuggestOpen(false)
    setDraft(current => ({ ...current, barcode: queryCode, madeAt: gs1Dates?.madeAt ?? current.madeAt,
      expiresAt: gs1Dates?.expiresAt ?? current.expiresAt }))
    toast.info("Товара нет в каталоге. Введите название.")
    nameRef.current?.focus()
  }
  scanBarcodeRef.current = scanBarcode

  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

    const name = cleanName(draft.name)
    if (!name) {
      toast.error("Введите название")
      nameRef.current?.focus()
      return
    }
    if (looksLikeBarcode(name) && !draft.barcode) {
      toast.error(
        "Штрихкод не найден. Нажмите Enter или выберите товар из каталога.",
      )
      nameRef.current?.focus()
      return
    }
    if (draft.madeAt && !isValidLocal(draft.madeAt)) {
      toast.error("Укажите дату изготовления")
      return
    }

    const expiresAt = effectiveExpiry(draft)
    if (!isValidLocal(expiresAt)) {
      toast.error("Укажите дату «Годен до» или срок")
      return
    }
    if (draft.madeAt && expiresAt < draft.madeAt) {
      toast.error("«Годен до» не может быть раньше даты изготовления")
      return
    }
    if (expiresAt < todayISO()) {
      const ok = window.confirm(
        `Срок «Годен до» (${formatDate(expiresAt)}) уже прошёл — партия попадёт в «Просрочено». Добавить?`,
      )
      if (!ok) return
    }

    crptAbortRef.current?.abort()
    ++scanSeqRef.current

    setSaving(true)
    try {
      await actions.add({
        name,
        category: cleanCategory(draft.category),
        madeAt: draft.madeAt,
        expiresAt,
        barcode: draft.barcode,
      })
      if (pending && loaded === pending.id) void scanner.received(pending.id)
      toast.success("Добавлено", {
        description: `${name}, до ${formatDate(expiresAt)}`,
      })
    } catch (error) {
      console.error("Не удалось добавить:", error)
      toast.error("Не удалось добавить")
      return
    } finally {
      setSaving(false)
    }

    const inferred = draft.madeAt ? inferShelfLife(draft.madeAt, expiresAt) : null
    const amountNum = parseAmount(draft.amount)
    const learnedShelf = inferred
      ? {
          amount: inferred.amount,
          unit: inferred.unit,
          dayOffset: inferred.dayOffset,
        }
      : amountNum
        ? {
            amount: amountNum,
            unit: draft.unit,
            dayOffset: draft.dayOffset,
          }
        : null

    if (learnedShelf) {
      rememberShelfLife({
        name,
        barcode: draft.barcode,
        amount: learnedShelf.amount,
        unit: learnedShelf.unit,
        dayOffset: learnedShelf.dayOffset,
      })
    }

    upsertCatalogIndexItem(pointIdRef.current, {
      name,
      barcode: draft.barcode,
      category: cleanCategory(draft.category),
      ...(learnedShelf
        ? {
            shelfAmount: learnedShelf.amount,
            shelfUnit: learnedShelf.unit,
            shelfDayOffset: learnedShelf.dayOffset,
          }
        : {}),
    })

    setDraft((current) => ({
      ...current,
      name: "",
      category: "",
      madeAt: scanner.connected ? "" : current.madeAt,
      expiresAt: "",
      amount: "",
      dayOffset: 0,
      barcode: "",
    }))
    setSuggestOpen(false)
    nameRef.current?.focus()
  }

  return (
    <Card className="relative z-20 mt-4">
      <CardPanel className="p-4 sm:p-5">
        <form onSubmit={submit} noValidate>
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3.5">
            {pending && (
              <div className="flex items-center justify-between gap-2 text-sm" role="status">
                <span className="min-w-0 truncate">
                  {loaded === pending.id ? "С телефона" : "Завершите ввод текущего товара. Следующий код"} · {pending.code}
                </span>
                <Button type="button" variant="outline" size="sm" onClick={() => {
                  if (loaded === pending.id) {
                    crptAbortRef.current?.abort()
                    ++scanSeqRef.current
                    setDraft(current => ({ ...current, name: "", barcode: "", amount: "", expiresAt: "", category: "", madeAt: "" }))
                  }
                  void scanner.received(pending.id)
                }}>Пропустить код</Button>
              </div>
            )}
            {/* Row 1: Product name + Category */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_13rem]">
              <div
                ref={nameWrapRef}
                className="relative min-w-0"
                onBlur={() => {
                  window.setTimeout(() => {
                    if (!nameWrapRef.current?.contains(document.activeElement)) {
                      setSuggestOpen(false)
                      if (draft.name.trim() && !draft.amount && !draft.expiresAt) {
                        const remembered = getRememberedShelfLife({
                          name: draft.name,
                          barcode: draft.barcode,
                        })
                        if (remembered) {
                          setDraft((current) =>
                            applyShelf(current, {
                              amount: String(remembered.amount),
                              unit: remembered.unit,
                              dayOffset: remembered.dayOffset ?? 0,
                            }),
                          )
                          toast.info(
                            `Привычный срок: ${formatShelf(remembered.amount, remembered.unit)}`,
                          )
                        }
                      }
                    }
                  }, 80)
                }}
              >
                <FormField label="Товар или штрихкод">
                  <InputGroup className="bg-card">
                    <InputGroupInput
                      id={nameId}
                      ref={nameRef}
                      size="lg"
                      value={draft.name}
                      onChange={(event) => {
                        setDraft({ ...draft, name: event.target.value })
                        setSuggestOpen(true)
                      }}
                      onFocus={() => {
                        if (suggestions.length > 0) setSuggestOpen(true)
                      }}
                      onKeyDown={(event) => {
                        const listed = suggestOpen ? suggestions : []
                        if (
                          listed.length > 0 &&
                          (event.key === "ArrowDown" || event.key === "ArrowUp")
                        ) {
                          event.preventDefault()
                          event.stopPropagation()
                          setSuggestIndex((index) =>
                            event.key === "ArrowDown"
                              ? Math.min(index + 1, listed.length - 1)
                              : Math.max(index - 1, 0),
                          )
                          return
                        }
                        if (event.key === "Escape" && suggestOpen) {
                          event.preventDefault()
                          event.stopPropagation()
                          setSuggestOpen(false)
                          return
                        }
                        if (event.key === "Enter") {
                          event.preventDefault()
                          const value = event.currentTarget.value.trim()
                          if (looksLikeBarcode(value)) {
                            void scanBarcode(value)
                            return
                          }
                          if (listed[suggestIndex]) {
                            applyProduct(listed[suggestIndex], value)
                            return
                          }
                          event.currentTarget.form?.requestSubmit()
                        }
                      }}
                      placeholder="Название или штрихкод"
                      maxLength={200}
                      className="font-medium"
                    />
                    {draft.name && (
                      <InputGroupAddon align="inline-end">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Очистить"
                          onClick={() => {
                            setDraft((d) => ({ ...d, name: "", barcode: "" }))
                            setSuggestions([])
                          }}
                        >
                          <XIcon />
                        </Button>
                      </InputGroupAddon>
                    )}
                  </InputGroup>
                </FormField>

                {suggestOpen && suggestions.length > 0 && (
                  <div className="absolute top-full left-0 z-30 mt-1.5 w-full overflow-hidden rounded-xl border border-border bg-popover shadow-lg/10">
                    <ul
                      role="listbox"
                      aria-label="Товары каталога"
                      className="max-h-64 overflow-y-auto p-1"
                    >
                      {suggestions.map((product, index) => (
                        <li
                          key={`${index}-${product.name}`}
                          role="option"
                          aria-selected={index === suggestIndex}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setSuggestIndex(index)}
                          onClick={() => applyProduct(product)}
                          className={cn(
                            "cursor-pointer rounded-lg px-2.5 py-2 text-sm transition-colors",
                            index === suggestIndex &&
                              "bg-accent text-accent-foreground",
                          )}
                        >
                          <div className="flex min-w-0 items-baseline justify-between gap-3">
                            <span className="min-w-0 font-medium break-words">
                              {product.name}
                            </span>
                            {firstBarcode(product) && (
                              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                                {firstBarcode(product)}
                              </span>
                            )}
                          </div>
                          {product.category && (
                            <div className="truncate text-xs text-muted-foreground">
                              {product.category}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <FormField label="Категория">
                <CategoryCombobox
                  value={draft.category}
                  onChange={(category) => setDraft({ ...draft, category })}
                  options={categories}
                  inputRef={categoryRef}
                />
              </FormField>
            </div>

            {/* Row 2: Dates, Shelf calculator, Submit */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-[10rem_10rem_auto_1fr] md:items-end">
              <FormField label="Изготовлено">
                <DateInput
                  value={draft.madeAt}
                  onChange={(madeAt) => setDraft(applyShelf(draft, { madeAt }))}
                  ariaLabel="Дата изготовления"
                />
              </FormField>

              <FormField label="Годен до">
                <DateInput
                  value={draft.expiresAt}
                  onChange={(expiresAt) => setDraft({ ...draft, expiresAt })}
                  ariaLabel="Годен до"
                />
              </FormField>

              <ShelfField
                draft={draft}
                defaultDayOffset={defaultDayOffset}
                onChange={setDraft}
                className="col-span-2 md:col-span-1"
              />

              <Button
                type="submit"
                size="lg"
                className="col-span-2 md:col-span-1 md:ml-auto md:w-auto"
              >
                <PlusIcon />
                Добавить
              </Button>
            </div>
          </fieldset>
        </form>
      </CardPanel>
    </Card>
  )
}

// ---------------------------------------------------------------- filters

function FilterBar({
  query,
  status,
  category,
  sort,
  categories,
  hasUncategorized,
  statusCounts,
  onQuery,
  onStatus,
  onCategory,
  onSort,
}: {
  query: string
  status: StatusFilter
  category: string
  sort: SortKey
  categories: string[]
  hasUncategorized: boolean
  statusCounts: Record<StatusFilter, number>
  onQuery: (value: string) => void
  onStatus: (value: StatusFilter) => void
  onCategory: (value: string) => void
  onSort: (value: SortKey) => void
}) {
  const [filtersOpen, setFiltersOpen] = useState(false)
  const categoryItems = useMemo(() => {
    const list: { value: string; label: string }[] = [
      { value: "all", label: "Все категории" },
      ...categories.map((c) => ({ value: c, label: c })),
    ]
    if (hasUncategorized) {
      list.push({ value: NO_CATEGORY, label: "Без категории" })
    }
    return list
  }, [categories, hasUncategorized])

  return (
    <div className="mt-4 flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[12rem] flex-1">
          <InputGroup className="bg-card">
            <InputGroupInput
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder="Название, категория или штрихкод"
              aria-label="Поиск по названию, категории или штрихкоду"
            />
            <InputGroupAddon align="inline-start">
              <SearchIcon className="text-muted-foreground" />
            </InputGroupAddon>
            {query && (
              <InputGroupAddon align="inline-end">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Очистить поиск"
                  onClick={() => onQuery("")}
                >
                  <XIcon />
                </Button>
              </InputGroupAddon>
            )}
          </InputGroup>
        </div>

        <Button
          className="md:hidden"
          variant={category !== "all" || sort !== "expiry" ? "secondary" : "outline"}
          size="icon"
          aria-label="Категория и сортировка"
          aria-controls="lot-filters"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <SlidersHorizontalIcon />
        </Button>
        <div id="lot-filters" className={cn("w-full items-center gap-2 md:flex md:w-auto", filtersOpen ? "flex" : "hidden")}>
          <Select
            items={categoryItems}
            value={category}
            onValueChange={(v) => {
              if (v) onCategory(v)
            }}
          >
            <SelectTrigger
              aria-label="Фильтр по категории"
              className="min-w-0 flex-1 bg-card md:w-44 md:flex-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end">
              {categoryItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          <Select
            items={SORT_ITEMS}
            value={sort}
            onValueChange={(v) => {
              if (v) onSort(v as SortKey)
            }}
          >
            <SelectTrigger
              aria-label="Сортировка"
              className="min-w-0 flex-1 bg-card md:w-44 md:flex-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end">
              {SORT_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>

      <div className="md:hidden">
        <Select
          items={STATUS_TABS.map(({ value, label }) => ({
            value, label: `${value === "all" ? "Все сроки" : label} (${statusCounts[value]})`,
          }))}
          value={status}
          onValueChange={(v) => { if (v) onStatus(v as StatusFilter) }}
        >
          <SelectTrigger aria-label="Срок годности" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {STATUS_TABS.map(({ value, label }) => (
              <SelectItem key={value} value={value}>{label} ({statusCounts[value]})</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <Tabs
        className="hidden md:block"
        value={status}
        onValueChange={(val) => onStatus(val as StatusFilter)}
      >
        <div className="-mx-3 overflow-x-auto px-3 sm:mx-0 sm:px-0">
          <TabsList variant="underline" size="sm" className="w-fit">
            {STATUS_TABS.map((tab) => {
              const count = statusCounts[tab.value]
              return (
                <TabsTab key={tab.value} value={tab.value} className="gap-1.5">
                  <span>{tab.label}</span>
                  {count > 0 && (
                    <Badge
                      size="sm"
                      variant={
                        tab.value === "expired"
                          ? "error"
                          : tab.value === "urgent" || tab.value === "soon"
                            ? "warning"
                            : "secondary"
                      }
                      className="tabular-nums"
                    >
                      {count}
                    </Badge>
                  )}
                </TabsTab>
              )
            })}
          </TabsList>
        </div>
      </Tabs>
    </div>
  )
}

// ---------------------------------------------------------------- shelf-check quick write-off

/** Быстрые 1-тап кнопки списания в режиме «Снять с полки». */
function QuickWriteOffControls({
  lot,
  actions,
}: {
  lot: LotRow
  actions: LotActions
}) {
  const [busy, setBusy] = useState(false)
  const [armedAll, setArmedAll] = useState(false)

  useEffect(() => {
    if (!armedAll) return
    const timer = window.setTimeout(() => setArmedAll(false), 2600)
    return () => window.clearTimeout(timer)
  }, [armedAll])

  async function writeOffQty(qty: number, reason: string) {
    setBusy(true)
    setArmedAll(false)
    try {
      await actions.writeOff(lot.id, qty, reason)
      toast.success(
        qty === lot.qty
          ? `Списано всё: ${lot.name} (×${qty})`
          : `Списано 1 шт: ${lot.name}`,
      )
    } catch (error) {
      console.error("Quick write-off failed:", error)
      toast.error("Не удалось списать")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center justify-end gap-1">
      {lot.qty > 1 && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          aria-label={`Списать 1 шт «${lot.name}»`}
          className="min-w-10 px-2 tabular-nums"
          onClick={() => void writeOffQty(1, "снято с полки")}
        >
          −1
        </Button>
      )}
      {armedAll ? (
        <Button
          variant="destructive"
          size="sm"
          loading={busy}
          autoFocus
          className="px-2 tabular-nums"
          onBlur={() => setArmedAll(false)}
          onClick={() => void writeOffQty(lot.qty, "просрочка / снято с полки")}
        >
          ×{lot.qty}?
        </Button>
      ) : (
        <Button
          variant="destructive-outline"
          size="sm"
          loading={busy}
          aria-label={`Списать всю партию «${lot.name}»`}
          className="px-2.5"
          onClick={() => {
            if (lot.qty <= 1) {
              void writeOffQty(1, "просрочка / снято с полки")
            } else {
              setArmedAll(true)
            }
          }}
        >
          {lot.qty <= 1 ? "Списать" : "Всё"}
        </Button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- recount input

function QtyDraftInput({
  lot,
  draft,
  onChange,
}: {
  lot: LotRow
  draft: number | undefined
  onChange: (id: string, qty: number) => void
}) {
  const value = draft ?? lot.qty
  const changed = draft !== undefined && draft !== lot.qty
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className="text-xs text-muted-foreground">факт:</span>
      <Input
        type="number"
        inputMode="numeric"
        size="sm"
        min={0}
        value={value}
        aria-label={`Фактическое количество «${lot.name}»`}
        onChange={(e) => {
          const next = Number(e.target.value)
          onChange(lot.id, Number.isNaN(next) || next < 0 ? 0 : next)
        }}
        className={cn(
          "w-20 bg-card [&_input]:text-right [&_input]:tabular-nums",
          changed && "border-primary ring-1 ring-primary/30",
        )}
      />
    </div>
  )
}

// ---------------------------------------------------------------- row actions

function RowActions({
  name,
  qty,
  expiresAt,
  onEdit,
  onDelete,
  onTransfer,
  onWriteOff,
  onSplit,
}: {
  name: string
  qty: number
  expiresAt: string
  onEdit: () => void
  onDelete: () => void
  onTransfer: () => void
  onWriteOff: () => void
  onSplit: () => void
}) {
  const [armed, setArmed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerDeleteArmed, setDrawerDeleteArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), 2400)
    return () => clearTimeout(timer)
  }, [armed])

  function runDrawerAction(fn: () => void) {
    setDrawerOpen(false)
    setDrawerDeleteArmed(false)
    fn()
  }

  return (
    <>
      {/* Mobile: comfortable touch button opening native coss swipeable bottom Drawer */}
      <div className="flex justify-end sm:hidden">
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Действия для «${name}»`}
          onClick={() => {
            setDrawerDeleteArmed(false)
            setDrawerOpen(true)
          }}
        >
          <MoreHorizontalIcon />
        </Button>
      </div>

      <Drawer
        position="bottom"
        open={drawerOpen}
        onOpenChange={(open) => {
          setDrawerOpen(open)
          if (!open) setDrawerDeleteArmed(false)
        }}
      >
        <DrawerPopup showBar>
          <DrawerHeader>
            <DrawerTitle className="text-base break-words">{name}</DrawerTitle>
            <DrawerDescription className="tabular-nums">
              {qty} шт · годен до {formatDate(expiresAt)}
            </DrawerDescription>
          </DrawerHeader>
          <DrawerPanel>
            <DrawerMenu>
              <DrawerClose
                render={
                  <DrawerMenuItem
                    className="min-h-11"
                    onClick={() => runDrawerAction(onTransfer)}
                  />
                }
              >
                <ArrowRightLeftIcon />
                Переместить на другую точку
              </DrawerClose>
              <DrawerClose
                render={
                  <DrawerMenuItem
                    className="min-h-11"
                    onClick={() => runDrawerAction(onWriteOff)}
                  />
                }
              >
                <PackageMinusIcon />
                Списать
              </DrawerClose>
              <DrawerClose
                render={
                  <DrawerMenuItem
                    className="min-h-11"
                    onClick={() => runDrawerAction(onSplit)}
                  />
                }
              >
                <SplitIcon />
                Разделить по срокам
              </DrawerClose>
              <DrawerClose
                render={
                  <DrawerMenuItem
                    className="min-h-11"
                    onClick={() => runDrawerAction(onEdit)}
                  />
                }
              >
                <PencilIcon />
                Изменить
              </DrawerClose>

              <DrawerMenuSeparator />

              {drawerDeleteArmed ? (
                <Button
                  variant="destructive"
                  size="lg"
                  className="mx-2 my-1"
                  onClick={() => runDrawerAction(onDelete)}
                >
                  <Trash2Icon />
                  Точно удалить?
                </Button>
              ) : (
                <DrawerMenuItem
                  variant="destructive"
                  className="min-h-11"
                  onClick={() => setDrawerDeleteArmed(true)}
                >
                  <Trash2Icon />
                  Удалить
                </DrawerMenuItem>
              )}
            </DrawerMenu>
          </DrawerPanel>
        </DrawerPopup>
      </Drawer>

      <div className="hidden items-center justify-end gap-1 sm:flex">
        <Button variant="ghost" size="icon-sm" aria-label={`Списать «${name}»`} title="Списать" onClick={onWriteOff}>
          <PackageMinusIcon />
        </Button>
        <Menu onOpenChange={() => setArmed(false)}>
          <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Действия для «${name}»`} />}>
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onEdit}><PencilIcon /> Изменить</MenuItem>
            <MenuItem onClick={onTransfer}><ArrowRightLeftIcon /> Переместить</MenuItem>
            <MenuItem onClick={onSplit}><SplitIcon /> Разделить по срокам</MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" closeOnClick={armed} onClick={() => armed ? onDelete() : setArmed(true)}>
              <Trash2Icon /> {armed ? "Подтвердить удаление" : "Удалить"}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- edit row

function EditRow({
  entry,
  categories,
  actions,
  onDone,
}: {
  entry: LotRow
  categories: string[]
  actions: LotActions
  onDone: () => void
}) {
  const [appSettings] = useAppSettings()
  const defaultDayOffset = appSettings.defaultInclusiveExpiry ? -1 : 0
  const [draft, setDraft] = useState<Draft>({
    name: entry.name,
    category: entry.category,
    madeAt: entry.madeAt,
    expiresAt: entry.expiresAt,
    amount: "",
    unit: "d",
    dayOffset: 0,
    barcode: entry.barcode,
  })
  const nameRef = useRef<HTMLInputElement>(null)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    const name = cleanName(draft.name)
    if (!name) {
      toast.error("Введите название")
      nameRef.current?.focus()
      return
    }
    if (draft.madeAt && !isValidLocal(draft.madeAt)) {
      toast.error("Укажите дату изготовления")
      return
    }

    const expiresAt = effectiveExpiry(draft)
    if (!isValidLocal(expiresAt)) {
      toast.error("Укажите дату «Годен до» или срок")
      return
    }
    if (draft.madeAt && expiresAt < draft.madeAt) {
      toast.error("«Годен до» не может быть раньше даты изготовления")
      return
    }

    void actions
      .update(entry.id, {
        name,
        category: cleanCategory(draft.category),
        madeAt: draft.madeAt,
        expiresAt,
      })
      .then(() => {
        toast.success("Сохранено", {
          description: `${name}, до ${formatDate(expiresAt)}`,
        })
        onDone()
      })
      .catch((error: unknown) => {
        console.error("Не удалось сохранить:", error)
        toast.error("Не удалось сохранить")
      })
  }

  return (
    <TableRow className="bg-muted/40">
      <TableCell colSpan={4} className="p-3 whitespace-normal sm:p-4">
        <form
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === "Escape") onDone()
          }}
          noValidate
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_12rem]">
            <FormField label="Название">
              <Input
                ref={nameRef}
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
                maxLength={200}
                autoFocus
                className="bg-card"
              />
            </FormField>

            <FormField label="Категория">
              <CategoryCombobox
                value={draft.category}
                onChange={(category) => setDraft({ ...draft, category })}
                options={categories}
              />
            </FormField>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-[9.5rem_9.5rem_auto_1fr] md:items-end">
            <FormField label="Изготовлено">
              <DateInput
                value={draft.madeAt}
                onChange={(madeAt) => setDraft(applyShelf(draft, { madeAt }))}
                ariaLabel="Дата изготовления"
              />
            </FormField>

            <FormField label="Годен до">
              <DateInput
                value={draft.expiresAt}
                onChange={(expiresAt) => setDraft({ ...draft, expiresAt })}
                ariaLabel="Годен до"
              />
            </FormField>

            <ShelfField
              draft={draft}
              defaultDayOffset={defaultDayOffset}
              onChange={setDraft}
              className="col-span-2 md:col-span-1"
            />

            <div className="col-span-2 flex items-center justify-end gap-2 md:col-span-1">
              <Button variant="ghost" size="sm" onClick={onDone}>
                Отмена
              </Button>
              <Button type="submit" size="sm">
                Сохранить
              </Button>
            </div>
          </div>
        </form>
      </TableCell>
    </TableRow>
  )
}

// ---------------------------------------------------------------- table rows & batch grouping

interface ProductGroup {
  key: string
  name: string
  category: string
  barcode?: string
  earliest: LotRow
  batches: LotRow[]
}

function BatchSubRow({
  batch,
  categories,
  actions,
  now,
  recount,
  shelfCheck,
  recountDrafts,
  onRecountQty,
}: {
  batch: LotRow
  categories: string[]
  actions: LotActions
  now: number
  recount: boolean
  shelfCheck: boolean
  recountDrafts: Record<string, number>
  onRecountQty: (id: string, qty: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [dialog, setDialog] = useState<LotDialogKind>(null)
  const tier = tierOf(batch.expiresAt, now)

  if (editing) {
    return (
      <EditRow
        entry={batch}
        categories={categories}
        actions={actions}
        onDone={() => setEditing(false)}
      />
    )
  }

  return (
    <>
      <TableRow className="bg-muted/25">
        <TableCell className="py-2.5 pl-6 whitespace-normal sm:pl-8">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" size="sm" className="tabular-nums">
              ×{batch.qty}
            </Badge>
            <span className="flex items-center gap-1.5 sm:hidden">
              <Badge
                variant={TIER_BADGE_VARIANT[tier]}
                size="sm"
                className="tabular-nums"
              >
                до {formatDate(batch.expiresAt)}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {relativeExpiry(batch.expiresAt, now)}
              </span>
            </span>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              отдельная партия
            </span>
          </div>
        </TableCell>

        <TableCell className="hidden w-28 py-2.5 text-xs tabular-nums text-muted-foreground md:table-cell">
          {batch.madeAt ? formatDate(batch.madeAt) : "—"}
        </TableCell>

        <TableCell className="hidden w-40 py-2.5 sm:table-cell">
          <div className="flex flex-col items-start gap-0.5">
            <Badge
              variant={TIER_BADGE_VARIANT[tier]}
              size="sm"
              className="tabular-nums"
            >
              {formatDate(batch.expiresAt)}
            </Badge>
            <span className="text-[11px] text-muted-foreground">
              {relativeExpiry(batch.expiresAt, now)}
            </span>
          </div>
        </TableCell>

        <TableCell
          className={cn(
            "py-2.5 text-right",
            recount || shelfCheck ? "w-32 sm:w-40" : "w-14 sm:w-24",
          )}
        >
          {recount ? (
            <QtyDraftInput
              lot={batch}
              draft={recountDrafts[batch.id]}
              onChange={onRecountQty}
            />
          ) : shelfCheck ? (
            <QuickWriteOffControls lot={batch} actions={actions} />
          ) : (
            <RowActions
              name={batch.name}
              qty={batch.qty}
              expiresAt={batch.expiresAt}
              onEdit={() => setEditing(true)}
              onTransfer={() => setDialog("transfer")}
              onWriteOff={() => setDialog("writeoff")}
              onSplit={() => setDialog("split")}
              onDelete={() => {
                void actions
                  .remove(batch.id, batch.qty)
                  .then(() => toast.info(`«${batch.name}» удалено`))
                  .catch((error: unknown) => {
                    console.error("Не удалось удалить:", error)
                    toast.error("Не удалось удалить")
                  })
              }}
            />
          )}
        </TableCell>
      </TableRow>
      <LotDialogs
        kind={dialog}
        lot={batch}
        actions={actions}
        onClose={() => setDialog(null)}
      />
    </>
  )
}

function ProductGroupRow({
  group,
  categories,
  actions,
  now,
  recount,
  shelfCheck,
  recountDrafts,
  onRecountQty,
}: {
  group: ProductGroup
  categories: string[]
  actions: LotActions
  now: number
  recount: boolean
  shelfCheck: boolean
  recountDrafts: Record<string, number>
  onRecountQty: (id: string, qty: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [dialog, setDialog] = useState<LotDialogKind>(null)
  const hasMultiple = group.batches.length > 1
  const entry = group.earliest
  const tier = tierOf(entry.expiresAt, now)

  if (editing) {
    return (
      <EditRow
        entry={entry}
        categories={categories}
        actions={actions}
        onDone={() => setEditing(false)}
      />
    )
  }

  return (
    <>
      <TableRow>
        <TableCell className="py-3.5 whitespace-normal">
          <div className="flex min-w-0 flex-col gap-1">
            {entry.category && (
              <span className="truncate text-[11px] font-medium text-muted-foreground">
                {entry.category}
              </span>
            )}
            <div className="flex items-baseline gap-1.5">
              <span
                title={entry.name}
                className="text-[15px] leading-snug font-medium tracking-[-0.01em] text-foreground break-words"
              >
                {entry.name}
              </span>
              {entry.qty > 1 && (
                <Badge
                  variant="secondary"
                  size="sm"
                  className="shrink-0 tabular-nums"
                >
                  ×{entry.qty}
                </Badge>
              )}
            </div>

            {hasMultiple && (
              <div className="mt-0.5 flex items-center">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => setExpanded(!expanded)}
                  aria-expanded={expanded}
                >
                  <ChevronDownIcon
                    className={cn(
                      "transition-transform duration-200",
                      expanded && "rotate-180",
                    )}
                  />
                  <span>ещё {group.batches.length - 1}</span>
                </Button>
              </div>
            )}

            {/* Mobile expiry line */}
            <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
              <Badge
                variant={TIER_BADGE_VARIANT[tier]}
                size="sm"
                className="tabular-nums"
              >
                до {formatDate(entry.expiresAt)}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {relativeExpiry(entry.expiresAt, now)}
              </span>
            </div>
          </div>
        </TableCell>

        <TableCell className="hidden w-28 py-3.5 text-xs tabular-nums text-muted-foreground md:table-cell">
          {entry.madeAt ? formatDate(entry.madeAt) : "—"}
        </TableCell>

        <TableCell className="hidden w-40 py-3.5 sm:table-cell">
          <div className="flex flex-col items-start gap-0.5">
            <Badge
              variant={TIER_BADGE_VARIANT[tier]}
              size="sm"
              className="tabular-nums"
            >
              {formatDate(entry.expiresAt)}
            </Badge>
            <span className="text-[11px] text-muted-foreground">
              {relativeExpiry(entry.expiresAt, now)}
            </span>
          </div>
        </TableCell>

        <TableCell
          className={cn(
            "py-3.5 text-right",
            recount || shelfCheck ? "w-32 sm:w-40" : "w-14 sm:w-24",
          )}
        >
          {recount ? (
            <QtyDraftInput
              lot={entry}
              draft={recountDrafts[entry.id]}
              onChange={onRecountQty}
            />
          ) : shelfCheck ? (
            <QuickWriteOffControls lot={entry} actions={actions} />
          ) : (
            <RowActions
              name={entry.name}
              qty={entry.qty}
              expiresAt={entry.expiresAt}
              onEdit={() => setEditing(true)}
              onTransfer={() => setDialog("transfer")}
              onWriteOff={() => setDialog("writeoff")}
              onSplit={() => setDialog("split")}
              onDelete={() => {
                void actions
                  .remove(entry.id, entry.qty)
                  .then(() => toast.info(`«${entry.name}» удалено`))
                  .catch((error: unknown) => {
                    console.error("Не удалось удалить:", error)
                    toast.error("Не удалось удалить")
                  })
              }}
            />
          )}
        </TableCell>
      </TableRow>

      <LotDialogs
        kind={dialog}
        lot={entry}
        actions={actions}
        onClose={() => setDialog(null)}
      />

      {hasMultiple &&
        (expanded || recount || shelfCheck) &&
        group.batches.slice(1).map((subBatch) => (
          <BatchSubRow
            key={subBatch.id}
            batch={subBatch}
            categories={categories}
            actions={actions}
            now={now}
            recount={recount}
            shelfCheck={shelfCheck}
            recountDrafts={recountDrafts}
            onRecountQty={onRecountQty}
          />
        ))}
    </>
  )
}

// ---------------------------------------------------------------- empty states

function EmptyList({
  kind,
  onReset,
}: {
  kind: "none" | "filtered"
  onReset: () => void
}) {
  return (
    <Card className="relative z-20 mt-4">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            {kind === "none" ? <PackageIcon /> : <SearchXIcon />}
          </EmptyMedia>
          <EmptyTitle>
            {kind === "none" ? "Пока пусто" : "Ничего не найдено"}
          </EmptyTitle>
          <EmptyDescription>
            {kind === "none"
              ? "Отсканируйте штрихкод или добавьте товар вручную."
              : "Измените поисковый запрос или сбросьте фильтры."}
          </EmptyDescription>
        </EmptyHeader>
        {kind === "filtered" && (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onReset}>
              Сбросить фильтры
            </Button>
          </EmptyContent>
        )}
      </Empty>
    </Card>
  )
}

function NoPointsState() {
  const createPoint = useMutation(api.points.createPoint)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Введите название точки")
      return
    }
    setBusy(true)
    try {
      const id = await createPoint({ name: trimmed })
      setName("")
      setPointIdInUrl(String(id))
      toast.success(`Точка «${trimmed}» создана`)
    } catch (error) {
      toast.error("Не удалось создать точку", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="mx-auto my-8 max-w-md sm:my-14">
      <Empty className="py-10">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <StoreIcon />
          </EmptyMedia>
          <EmptyTitle>Создайте первую точку</EmptyTitle>
          <EmptyDescription>
            Укажите название магазина или склада.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <form
            onSubmit={onCreate}
            className="flex w-full flex-col gap-2 sm:flex-row"
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например: Ленина"
              aria-label="Название первой точки"
              disabled={busy}
              className="flex-1 bg-background"
            />
            <Button type="submit" loading={busy}>
              <PlusIcon />
              Создать
            </Button>
          </form>
        </EmptyContent>
      </Empty>
    </Card>
  )
}

// ---------------------------------------------------------------- point select

function PointSelect({
  points,
  pointId,
}: {
  points: Point[]
  pointId: string | null
}) {
  const value = pointId ?? points[0]?._id ?? ""
  const items = useMemo(
    () => points.map((point) => ({ value: point._id, label: point.name })),
    [points],
  )
  return (
    <Select
      items={items}
      value={value || null}
      onValueChange={(next) => {
        if (next) setPointIdInUrl(next)
      }}
    >
      <SelectTrigger
        aria-label="Выбор точки"
        size="sm"
        className="min-w-0 max-w-52 bg-card font-medium sm:w-auto"
      >
        <StoreIcon className="text-primary" />
        <SelectValue placeholder="Выберите точку" />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  )
}

// ---------------------------------------------------------------- page

function App() {
  const [adding, setAdding] = useState(false)
  const [more, setMore] = useState(false)
  const pointId = usePointId()
  const scanner = usePhoneScanner(pointId)
  const points = usePoints()
  const lots = useLots(pointId)
  const actions = useLotActions(pointId)
  const now = useNow()

  const serverCatalogCount = useQuery(
    api.products.countProducts,
    pointId ? { pointId: pointId as Id<"points"> } : "skip",
  )

  useEffect(() => {
    if (!pointId) return
    void syncPointCatalog(pointId, { expectedCount: serverCatalogCount })
  }, [pointId, serverCatalogCount])

  useEffect(() => {
    if (!points || points.length === 0) return
    if (pointId && points.some((point) => point._id === pointId)) return
    setPointIdInUrl(points[0]._id)
  }, [points, pointId])

  useEffect(() => {
    if (lots && lots.length > 0) {
      seedShelfLifeFromEntries(lots)
    }
  }, [lots])

  const [query, setQuery] = useState("")
  const [status, setStatus] = useState<StatusFilter>("all")
  const [category, setCategory] = useState("all")
  const [sort, setSort] = useState<SortKey>("expiry")
  const [recount, setRecount] = useState(false)
  const [shelfCheck, setShelfCheck] = useState(false)
  const [shelfCheckOnlyUrgent, setShelfCheckOnlyUrgent] = useState(true)
  const [recountDrafts, setRecountDrafts] = useState<Record<string, number>>({})
  const [recountSaving, setRecountSaving] = useState(false)

  const rows = lots ?? []
  const ready = lots !== undefined

  const categories = useMemo(() => uniqueCategories(rows), [rows])
  const hasUncategorized = useMemo(
    () => rows.some((entry) => !entry.category),
    [rows],
  )

  useEffect(() => {
    if (category === "all") return
    if (category === NO_CATEGORY) {
      if (!hasUncategorized) setCategory("all")
      return
    }
    if (!categories.includes(category)) setCategory("all")
  }, [category, categories, hasUncategorized])

  const statusCounts = useMemo<Record<StatusFilter, number>>(() => {
    const counts: Record<StatusFilter, number> = {
      all: rows.length,
      expired: 0,
      urgent: 0,
      soon: 0,
      month: 0,
      ok: 0,
    }
    for (const entry of rows) {
      const days = daysUntil(entry.expiresAt, new Date(now))
      if (days < 0) counts.expired += 1
      if (days === 0) counts.urgent += 1
      if (days >= 0 && days <= 7) counts.soon += 1
      if (days >= 0 && days <= 30) counts.month += 1
      if (days > 30) counts.ok += 1
    }
    return counts
  }, [rows, now])

  const groups = useMemo(() => {
    const needle = normalize(query)
    const categoryFilterKey =
      category === "all" || category === NO_CATEGORY ? "" : categoryKey(category)

    const filtered = rows.filter((entry) => {
      if (shelfCheck && shelfCheckOnlyUrgent) {
        if (daysUntil(entry.expiresAt, new Date(now)) > 7) return false
      } else if (!matchesStatus(entry.expiresAt, status, now)) {
        return false
      }
      if (category === NO_CATEGORY && entry.category) return false
      if (
        categoryFilterKey &&
        categoryKey(entry.category) !== categoryFilterKey
      ) {
        return false
      }
      if (
        needle &&
        !normalize(entry.name).includes(needle) &&
        !normalize(entry.category).includes(needle) &&
        !normalize(entry.barcode).includes(needle)
      ) {
        return false
      }
      return true
    })

    const groupMap = new Map<string, LotRow[]>()
    for (const entry of filtered) {
      const gKey = normalize(entry.name)
      const existing = groupMap.get(gKey)
      if (existing) {
        existing.push(entry)
      } else {
        groupMap.set(gKey, [entry])
      }
    }

    const result: ProductGroup[] = []
    for (const [key, batches] of groupMap.entries()) {
      batches.sort(
        (a, b) =>
          a.expiresAt.localeCompare(b.expiresAt) ||
          a.madeAt.localeCompare(b.madeAt) ||
          b.createdAt - a.createdAt,
      )

      const earliest = batches[0]
      result.push({
        key,
        name: earliest.name,
        category: earliest.category,
        barcode: earliest.barcode || batches.find((b) => b.barcode)?.barcode,
        earliest,
        batches,
      })
    }

    return result.sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name, "ru")
      if (sort === "added") {
        const aMax = Math.max(...a.batches.map((e) => e.createdAt))
        const bMax = Math.max(...b.batches.map((e) => e.createdAt))
        return bMax - aMax
      }
      return (
        a.earliest.expiresAt.localeCompare(b.earliest.expiresAt) ||
        a.name.localeCompare(b.name, "ru")
      )
    })
  }, [
    category,
    rows,
    now,
    query,
    sort,
    status,
    shelfCheck,
    shelfCheckOnlyUrgent,
  ])

  const urgentShelfCount = statusCounts.expired + statusCounts.soon

  const totalFilteredEntries = useMemo(
    () => groups.reduce((acc, g) => acc + g.batches.length, 0),
    [groups],
  )

  const recountChanges = useMemo(() => {
    const changes: { lot: LotRow; actual: number }[] = []
    for (const [id, actual] of Object.entries(recountDrafts)) {
      const lot = rows.find((row) => row.id === id)
      if (lot && actual !== lot.qty) changes.push({ lot, actual })
    }
    return changes
  }, [recountDrafts, rows])

  const recountDelta = useMemo(
    () =>
      recountChanges.reduce(
        (sum, change) => sum + (change.actual - change.lot.qty),
        0,
      ),
    [recountChanges],
  )

  function setRecountQty(id: string, qty: number) {
    setRecountDrafts((prev) => ({ ...prev, [id]: qty }))
  }

  async function applyRecount() {
    if (recountChanges.length === 0) return
    setRecountSaving(true)
    let failures = 0
    for (const { lot, actual } of recountChanges) {
      try {
        if (actual < lot.qty) {
          await actions.writeOff(
            lot.id,
            lot.qty - actual,
            `инвентаризация: факт ${actual} вместо ${lot.qty}`,
          )
        } else {
          await actions.add({
            name: lot.name,
            category: lot.category,
            barcode: lot.barcode,
            madeAt: lot.madeAt,
            expiresAt: lot.expiresAt,
            qty: actual - lot.qty,
          })
        }
      } catch (error) {
        console.error("Recount failed:", error)
        failures += 1
      }
    }
    setRecountSaving(false)
    if (failures === 0) {
      toast.success(`Сверка записана: ${recountChanges.length} поз.`)
      setRecountDrafts({})
      setRecount(false)
    } else {
      toast.error(`Записано частично: ошибок ${failures} — проверьте и повторите`)
    }
  }

  function resetFilters() {
    setQuery("")
    setStatus("all")
    setCategory("all")
  }

  const currentPointName = useMemo(
    () => points?.find((point) => point._id === pointId)?.name,
    [points, pointId],
  )

  if (points !== undefined && points.length === 0) {
    return (
      <main className="mx-auto w-full max-w-4xl px-3 pb-24 sm:px-6 sm:pb-16 lg:max-w-6xl">
        <NoPointsState />
      </main>
    )
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-3 pt-4 pb-24 sm:px-6 sm:pt-6 sm:pb-16 lg:max-w-6xl">
      {pointId ? (
        <CatalogDropOverlay
          pointName={currentPointName}
          onFile={(file) => void uploadCatalogFile(file, pointId, currentPointName)}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center justify-between gap-2 sm:mr-auto sm:w-auto">
          {points?.length ? (
            <PointSelect points={points} pointId={pointId} />
          ) : (
            <Skeleton className="h-8 w-40 rounded-lg" />
          )}
          <Button variant="ghost" size="sm" aria-expanded={more} aria-controls="operations" onClick={() => setMore(!more)}>
            <MoreHorizontalIcon /> Ещё
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
          <Button
            variant={shelfCheck ? "default" : "outline"}
            size="sm"
            title="Обход полок"
            aria-pressed={shelfCheck}
            disabled={!ready || rows.length === 0}
            onClick={() => {
              setShelfCheck((prev) => {
                const next = !prev
                if (next) {
                  setRecount(false)
                  setRecountDrafts({})
                  setShelfCheckOnlyUrgent(urgentShelfCount > 0)
                }
                return next
              })
            }}
          >
            <PackageMinusIcon />
            <span>Обход</span>
            {urgentShelfCount > 0 && (
              <Badge
                size="sm"
                variant={
                  shelfCheck
                    ? "secondary"
                    : statusCounts.expired > 0
                      ? "error"
                      : "warning"
                }
                className="tabular-nums"
              >
                {urgentShelfCount}
              </Badge>
            )}
          </Button>
          {!scanner.connected && <CameraScanButton className="hidden sm:inline-flex" onScanned={(code) => dispatchScan(code)} />}
          <Button size="sm" variant={adding ? "secondary" : "outline"} className="ml-auto" aria-expanded={adding}
            aria-controls="add-lot" onClick={() => setAdding(!adding)}>
            {adding ? <XIcon /> : <PlusIcon />} Товар
          </Button>
          <Button
            className="sm:hidden"
            size="sm"
            render={<Link to="/scan" search={pointId ? { point: pointId } : {}} />}
          >
            <ScanBarcodeIcon /> Сканер
          </Button>
          {currentPointName && (
            <div className="hidden sm:block">
              <MobileHelperButton scanner={scanner} name={currentPointName} />
            </div>
          )}
        </div>
      </div>
      <div id="operations" hidden={!more}>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-y py-3">
          {pointId && <CatalogUploadButton pointId={pointId} pointName={currentPointName} />}
          {pointId && <WaybillButton pointId={pointId} />}
          {pointId ? <LotsImportButton actions={actions} /> : null}
          <Button
            variant={recount ? "secondary" : "outline"}
            size="sm"
            title="Инвентаризация: сверить факт с системой"
            aria-label="Инвентаризация"
            aria-pressed={recount}
            disabled={!ready || rows.length === 0}
            onClick={() => {
              setRecount((value) => {
                const next = !value
                if (next) setShelfCheck(false)
                return next
              })
              setRecountDrafts({})
            }}
          >
            <ListChecksIcon /> Инвентаризация
          </Button>
          <Button
            variant="outline"
            size="sm"
            title="Экспорт в Excel (.xlsx)"
            aria-label="Экспорт в Excel"
            disabled={!ready || rows.length === 0}
            onClick={() =>
              exportEntriesToExcel(
                rows.flatMap((row) =>
                  Array.from({ length: Math.max(row.qty, 1) }, () => row),
                ),
              )
            }
          >
            <FileSpreadsheetIcon /> Экспорт в Excel
          </Button>
        </div>
      </div>

      <div id="add-lot" hidden={!adding}>
        <AddForm key={pointId} scanner={scanner} pointId={pointId} categories={categories} actions={actions} onOpenChange={setAdding} />
      </div>

      {/* Quick shelf-check / write-off banner */}
      {shelfCheck && (
        <Alert variant="warning" className="mt-4">
          <PackageMinusIcon />
          <AlertTitle className="tabular-nums">
            Обход полок:{" "}
            {shelfCheckOnlyUrgent
              ? `просрочка и ≤ 7 дней (${totalFilteredEntries})`
              : `все партии (${totalFilteredEntries})`}
          </AlertTitle>
          <AlertAction className="flex-wrap gap-1.5">
            <Button
              variant="outline"
              size="xs"
              onClick={() => setShelfCheckOnlyUrgent((v) => !v)}
            >
              {shelfCheckOnlyUrgent ? "Показать все" : "Только ≤ 7 дн."}
            </Button>
            <Button size="xs" onClick={() => setShelfCheck(false)}>
              Готово
            </Button>
          </AlertAction>
        </Alert>
      )}

      {/* Recount banner */}
      {recount && (
        <Alert variant="info" className="mt-4">
          <ListChecksIcon />
          <AlertTitle className="tabular-nums">
            Изменено позиций: {recountChanges.length}
            {recountDelta !== 0 && (
              <>
                {" "}
                ({recountDelta > 0 ? `+${recountDelta}` : recountDelta} шт)
              </>
            )}
          </AlertTitle>
          <AlertAction>
            <Button
              variant="ghost"
              size="xs"
              disabled={recountSaving}
              onClick={() => {
                setRecount(false)
                setRecountDrafts({})
              }}
            >
              Отмена
            </Button>
            <Button
              size="xs"
              loading={recountSaving}
              disabled={recountChanges.length === 0}
              onClick={() => void applyRecount()}
            >
              Записать сверку
            </Button>
          </AlertAction>
        </Alert>
      )}

      {/* Inbound / outbound transit banners */}
      {pointId ? (
        <div className="mt-4 empty:hidden">
          <AcceptBanner pointId={pointId} />
        </div>
      ) : null}

      {/* Search, filters & status tabs */}
      {ready && rows.length > 0 && (
        <FilterBar
          query={query}
          status={status}
          category={category}
          sort={sort}
          categories={categories}
          hasUncategorized={hasUncategorized}
          statusCounts={statusCounts}
          onQuery={setQuery}
          onStatus={setStatus}
          onCategory={setCategory}
          onSort={setSort}
        />
      )}

      {/* Main lots list */}
      {!ready ? (
        <Card className="mt-4">
          <CardPanel className="space-y-3 p-4">
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-3/4 rounded-lg" />
          </CardPanel>
        </Card>
      ) : rows.length === 0 ? (
        <EmptyList kind="none" onReset={resetFilters} />
      ) : groups.length === 0 ? (
        <EmptyList kind="filtered" onReset={resetFilters} />
      ) : (
        <CardFrame className="mt-3">
          <Table variant="card" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Название</TableHead>
                <TableHead className="hidden w-28 text-xs md:table-cell">
                  Изготовлено
                </TableHead>
                <TableHead className="hidden w-40 text-xs sm:table-cell">
                  Годен до
                </TableHead>
                <TableHead
                  className={cn(
                    "text-right text-xs",
                    recount || shelfCheck ? "w-32 sm:w-40" : "w-14 sm:w-24",
                  )}
                >
                  <span className="sr-only">
                    {recount ? "Факт" : shelfCheck ? "Списать" : "Действия"}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group) => (
                <ProductGroupRow
                  key={group.key}
                  group={group}
                  categories={categories}
                  actions={actions}
                  now={now}
                  recount={recount}
                  shelfCheck={shelfCheck}
                  recountDrafts={recountDrafts}
                  onRecountQty={setRecountQty}
                />
              ))}
            </TableBody>
          </Table>

          <CardFrameFooter className="py-3 text-xs text-muted-foreground">
            <p className="tabular-nums">
              {totalFilteredEntries === rows.length
                ? `${rows.length} ${pluralRu(
                    rows.length,
                    "запись",
                    "записи",
                    "записей",
                  )}${
                    groups.length < rows.length
                      ? ` (${groups.length} ${pluralRu(groups.length, "товар", "товара", "товаров")})`
                      : ""
                  }`
                : `${totalFilteredEntries} из ${rows.length} записей (${groups.length} ${pluralRu(groups.length, "товар", "товара", "товаров")})`}
            </p>
          </CardFrameFooter>
        </CardFrame>
      )}
    </main>
  )
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { point?: string } =>
    typeof search.point === "string" && search.point ? { point: search.point } : {},
  component: App,
})
