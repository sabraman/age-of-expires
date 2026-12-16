"use client"

import { useEffect, useState } from "react"
import { useAction, useMutation, useQuery } from "convex/react"
import {
  BellIcon,
  RefreshCwIcon,
  ScanBarcodeIcon,
  SendIcon,
  SettingsIcon,
  Volume2Icon,
  VolumeXIcon,
  ZapIcon,
} from "lucide-react"

import { api } from "../../convex/_generated/api"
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
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import {
  getCatalogIndexCount,
  subscribeCatalogIndex,
  syncPointCatalog,
} from "@/lib/catalog-index"
import { formatDate } from "@/lib/dates"
import {
  useAppSettings,
  type ScanAutoFocusTarget,
} from "@/lib/settings"
import { useAuthActions } from "@convex-dev/auth/react"
import { usePointId } from "@/lib/store"
import { toast } from "@/lib/toast"

const FOCUS_OPTIONS: Array<{ value: ScanAutoFocusTarget; label: string }> = [
  { value: "madeAt", label: "Изготовлено" },
  { value: "expiresAt", label: "Годен до" },
  { value: "none", label: "Выкл" },
]

export function SettingsButton({
  mobile = false,
  size = "icon-sm",
  variant = "outline",
}: {
  mobile?: boolean
  size?: "icon-sm" | "icon" | "sm"
  variant?: "outline" | "ghost"
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button
        variant={variant}
        size={size}
        onClick={() => setOpen(true)}
        className={mobile ? "h-full flex-col gap-0.5 px-0 text-[11px] text-muted-foreground" : undefined}
        title="Настройки"
        aria-label="Настройки"
      >
        <SettingsIcon className={mobile ? "size-5" : undefined} />
        {mobile && "Настройки"}
      </Button>
      <SettingsDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { signOut } = useAuthActions()
  const pointId = usePointId()
  const [settings, setSettings] = useAppSettings()
  const [localCount, setLocalCount] = useState<number | null>(() =>
    getCatalogIndexCount(pointId),
  )
  const [syncingCatalog, setSyncingCatalog] = useState(false)
  const [testingDigest, setTestingDigest] = useState(false)
  const [savingWindow, setSavingWindow] = useState(false)

  const digestSettings = useQuery(
    api.digest.getDigestSettings,
    open ? {} : "skip",
  )
  const updateDigestSettings = useMutation(api.digest.updateDigestSettings)
  const sendTestDigest = useAction(api.digest.sendTestDigest)

  const [windowDays, setWindowDays] = useState(3)

  useEffect(() => {
    if (digestSettings?.windowDays) {
      setWindowDays(digestSettings.windowDays)
    }
  }, [digestSettings?.windowDays])

  useEffect(() => {
    setLocalCount(getCatalogIndexCount(pointId))
    return subscribeCatalogIndex(() => {
      setLocalCount(getCatalogIndexCount(pointId))
    })
  }, [pointId])

  async function refreshCatalog() {
    if (!pointId) {
      toast.error("Сначала выберите точку")
      return
    }
    setSyncingCatalog(true)
    try {
      const idx = await syncPointCatalog(pointId, { force: true })
      toast.success(
        idx
          ? `Каталог обновлён: ${idx.count.toLocaleString("ru-RU")} товаров`
          : "Каталог обновлён",
      )
    } catch {
      toast.error("Не удалось обновить каталог")
    } finally {
      setSyncingCatalog(false)
    }
  }

  async function handleWindowChange(next: number | null) {
    if (!next || !Number.isFinite(next)) return
    const clamped = Math.max(1, Math.min(30, Math.round(next)))
    setWindowDays(clamped)
    setSavingWindow(true)
    try {
      await updateDigestSettings({ windowDays: clamped })
    } catch {
      toast.error("Не удалось сохранить окно уведомлений")
    } finally {
      setSavingWindow(false)
    }
  }

  async function handleSendTest() {
    setTestingDigest(true)
    try {
      const res = await sendTestDigest({})
      toast.success("Тестовый дайджест отправлен в Telegram", {
        description: res.isEmpty
          ? `В ближайшие ${res.windowDays} дн. истекающих товаров нет`
          : `Окно ${res.windowDays} дн. — проверьте чат`,
      })
    } catch (error) {
      toast.error("Не удалось отправить в Telegram", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setTestingDigest(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Настройки</DialogTitle>
          <DialogDescription>
            Сканер настраивается на этом устройстве. Уведомления общие для всех точек.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-5">
          {/* Scanner / device preferences */}
          <section className="space-y-3.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Сканер и ввод дат
            </h3>

            <div className="flex flex-col gap-1.5">
              <Label className="text-sm font-medium text-foreground">
                Куда поставить курсор после сканирования
              </Label>
              <SegmentedControl size="sm" className="w-full">
                {FOCUS_OPTIONS.map((opt) => (
                  <SegmentedControlItem
                    key={opt.value}
                    className="flex-1"
                    data-pressed={
                      settings.scanAutoFocus === opt.value ? "" : undefined
                    }
                    aria-pressed={settings.scanAutoFocus === opt.value}
                    onClick={() =>
                      setSettings({ scanAutoFocus: opt.value })
                    }
                  >
                    {opt.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-sm font-medium text-foreground">
                Срок годности при ручном вводе
              </Label>
              <SegmentedControl size="sm" className="w-full">
                <SegmentedControlItem
                  className="flex-1"
                  data-pressed={
                    settings.defaultInclusiveExpiry ? "" : undefined
                  }
                  aria-pressed={settings.defaultInclusiveExpiry}
                  onClick={() =>
                    setSettings({ defaultInclusiveExpiry: true })
                  }
                >
                  −1 день (включительно)
                </SegmentedControlItem>
                <SegmentedControlItem
                  className="flex-1"
                  data-pressed={
                    !settings.defaultInclusiveExpiry ? "" : undefined
                  }
                  aria-pressed={!settings.defaultInclusiveExpiry}
                  onClick={() =>
                    setSettings({ defaultInclusiveExpiry: false })
                  }
                >
                  День в день
                </SegmentedControlItem>
              </SegmentedControl>
              <p className="text-xs tabular-nums text-muted-foreground">
                Пример для нового товара: 07.11.2025 + 15 мес →{" "}
                <strong className="font-medium text-foreground">
                  {settings.defaultInclusiveExpiry ? "06.02.2027" : "07.02.2027"}
                </strong>
                . Запомненные товары всегда используют свой фактический срок.
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                {settings.scanSound ? (
                  <Volume2Icon className="size-4 text-primary" />
                ) : (
                  <VolumeXIcon className="size-4 text-muted-foreground" />
                )}
                <div>
                  <Label
                    htmlFor="settings-sound"
                    className="text-sm font-medium text-foreground"
                  >
                    Звук и вибрация при сканировании
                  </Label>
                </div>
              </div>
              <Switch
                id="settings-sound"
                checked={settings.scanSound}
                onCheckedChange={(checked) =>
                  setSettings({ scanSound: checked })
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                <ScanBarcodeIcon className="size-4 text-primary" />
                <div>
                  <Label
                    htmlFor="settings-crpt"
                    className="text-sm font-medium text-foreground"
                  >
                    Автопроверка в Честном ЗНАКе
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Даты партии по DataMatrix и название нового товара
                  </p>
                </div>
              </div>
              <Switch
                id="settings-crpt"
                checked={settings.crptLookup}
                onCheckedChange={(checked) =>
                  setSettings({ crptLookup: checked })
                }
              />
            </div>

            {pointId && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/80 bg-background/70 px-3 py-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <ZapIcon className="size-4 text-primary" />
                  <div>
                    <div className="font-medium text-foreground">
                      Локальный кэш каталога
                    </div>
                    <div className="tabular-nums text-muted-foreground">
                      {localCount !== null
                        ? `${localCount.toLocaleString("ru-RU")} товаров в памяти`
                        : "Ещё не загружен"}
                    </div>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  loading={syncingCatalog}
                  onClick={() => void refreshCatalog()}
                >
                  <RefreshCwIcon />
                  Обновить
                </Button>
              </div>
            )}
          </section>

          <Separator />

          {/* Shared Telegram digest settings */}
          <section className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <BellIcon className="size-3.5" />
                Утренний дайджест Telegram
              </h3>
              {digestSettings?.lastDigestDate && (
                <Badge variant="secondary" size="sm" className="tabular-nums">
                  посл.: {formatDate(digestSettings.lastDigestDate)}
                </Badge>
              )}
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <Label className="text-sm font-medium text-foreground">
                  За сколько дней предупреждать
                </Label>
                <p className="text-xs text-muted-foreground">
                  Ежедневная сводка в 09:00
                </p>
              </div>
              <NumberField
                value={windowDays}
                min={1}
                max={30}
                disabled={savingWindow}
                onValueChange={(next) => void handleWindowChange(next)}
                className="w-28"
              >
                <NumberFieldGroup className="bg-background">
                  <NumberFieldDecrement aria-label="Меньше дней" />
                  <NumberFieldInput aria-label="За сколько дней предупреждать" />
                  <NumberFieldIncrement aria-label="Больше дней" />
                </NumberFieldGroup>
              </NumberField>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="w-full"
              loading={testingDigest}
              onClick={() => void handleSendTest()}
            >
              <SendIcon />
              Отправить тестовый дайджест в Telegram
            </Button>
          </section>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" onClick={() => void signOut()}>Выйти</Button>
          <DialogClose render={<Button variant="ghost" />}>Готово</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
