"use client"

import { useEffect, useRef, useState } from "react"
import { BookOpenIcon, UploadCloudIcon } from "lucide-react"
import { getConvexClient } from "@/lib/client"
import { useAction, useQuery } from "convex/react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { parseCatalogFile } from "@/lib/catalog-parse"
import { syncPointCatalog } from "@/lib/catalog-index"
import { toast } from "@/lib/toast"

const MAX_BYTES = 50 * 1024 * 1024
const CHUNK_SIZE = 500

function formatActionResult(result: unknown): string | null {
  if (result == null) return null
  if (typeof result === "string") return result
  if (typeof result === "number") return String(result)
  if (typeof result === "object") {
    const record = result as Record<string, unknown>
    const parts: string[] = []
    if (typeof record.added === "number") parts.push(`добавлено: ${record.added}`)
    if (typeof record.parsed === "number") parts.push(`распознано: ${record.parsed}`)
    if (typeof record.recognized === "number") parts.push(`распознано: ${record.recognized}`)
    if (typeof record.total === "number") parts.push(`всего: ${record.total}`)
    if (typeof record.imported === "number") parts.push(`импортировано: ${record.imported}`)
    if (typeof record.count === "number") parts.push(`строк: ${record.count}`)
    if (parts.length > 0) return parts.join(", ")
  }
  return null
}

/** Upload a catalog file: parse in the browser, merge rows server-side. */
export async function uploadCatalogFile(
  file: File,
  pointId: string | null,
  pointName?: string,
): Promise<void> {
  if (!pointId) {
    toast.error("Сначала создайте или выберите точку")
    return
  }
  if (file.size > MAX_BYTES) {
    toast.error("Файл больше 50 МБ")
    return
  }
  if (!/\.(xlsx|xls|csv|tsv|json)$/i.test(file.name)) {
    toast.error("Поддерживаются файлы Excel (.xlsx, .xls), .csv, .tsv или .json")
    return
  }

  const label = pointName ? ` точки «${pointName}»` : ""
  const toastId = toast.loading(`Разбираю каталог${label}…`)

  try {
    const rows = await parseCatalogFile(file)
    if (rows.length === 0) {
      toast.error("Не удалось импортировать файл", {
        id: toastId,
        description:
          "В файле не нашлось товаров со штрихкодами — проверьте колонку «Штрихкоды»",
      })
      return
    }

    toast.loading(`Отправка в каталог${label}…`, { id: toastId })
    const client = getConvexClient()
    if (!client) throw new Error("Сервер не настроен")
    let added = 0
    let updated = 0
    let total = 0
    const pid = pointId as Id<"points">
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const result = await client.mutation(api.products.importProductsRows, {
        pointId: pid,
        rows: rows.slice(i, i + CHUNK_SIZE),
      })
      added += result.added
      updated += result.updated
      total = result.total
    }
    toast.success(`Каталог${label} обновлён`, {
      id: toastId,
      description: `распознано: ${rows.length}, добавлено: ${added}, обновлено: ${updated}, всего: ${total}`,
    })
    void syncPointCatalog(pointId, { expectedCount: total, force: true })
  } catch (error) {
    console.error("Catalog import failed:", error)
    toast.error("Не удалось импортировать файл", {
      id: toastId,
      description:
        error instanceof Error
          ? error.message
          : "Проверьте формат или выберите другой файл",
    })
  }
}

/**
 * Compact catalog status + file picker button (works on phones & desktop).
 * Shows how many items are loaded in the current point's catalog.
 */
export function CatalogUploadButton({
  pointId,
  pointName,
}: {
  pointId: string
  pointName?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const count = useQuery(api.products.countProducts, {
    pointId: pointId as Id<"points">,
  })

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.csv,.tsv,.json"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void uploadCatalogFile(file, pointId, pointName)
          event.target.value = ""
        }}
      />
      <Button
        variant="outline"
        size="sm"
        title={
          pointName
            ? `Загрузить или обновить каталог товаров для точки «${pointName}»`
            : "Загрузить или обновить каталог товаров точки"
        }
        onClick={() => inputRef.current?.click()}
      >
        <BookOpenIcon />
        <span>Каталог</span>
        {count === undefined ? (
          <Badge variant="secondary" size="sm">
            …
          </Badge>
        ) : count > 0 ? (
          <Badge variant="secondary" size="sm" className="tabular-nums">
            {count.toLocaleString("ru-RU")}
          </Badge>
        ) : (
          <Badge variant="warning" size="sm">
            пусто
          </Badge>
        )}
      </Button>
    </>
  )
}

export function SabySyncButton({ pointId }: { pointId: string }) {
  const sabySync = useAction(api.products.sabySync)
  const [token, setToken] = useState("")
  const [busy, setBusy] = useState(false)

  async function onSync() {
    const trimmed = token.trim()
    if (!trimmed) {
      toast.error("Введите токен Saby")
      return
    }
    setBusy(true)
    try {
      const result: unknown = await sabySync({
        pointId: pointId as Id<"points">,
        token: trimmed,
      })
      setToken("")
      const detail = formatActionResult(result)
      toast.success("Синхронизация Saby завершена", {
        description: detail ?? undefined,
      })
    } catch (error) {
      console.error("Saby sync failed:", error)
      toast.error("Не удалось синхронизировать Saby", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="password"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void onSync()
        }}
        placeholder="Токен Saby"
        aria-label="Токен Saby"
        autoComplete="off"
        disabled={busy}
        className="w-48"
      />
      <Button
        variant="outline"
        size="sm"
        loading={busy}
        onClick={() => void onSync()}
      >
        Синхронизировать Saby
      </Button>
    </div>
  )
}

export function CatalogImportPanel({
  pointId,
  pointName,
}: {
  pointId: string
  pointName?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  return (
    <div className="flex flex-wrap items-center gap-3">
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.csv,.tsv,.json"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void uploadCatalogFile(file, pointId, pointName)
          event.target.value = ""
        }}
      />
      <Button
        variant="outline"
        size="sm"
        onClick={() => inputRef.current?.click()}
      >
        Импорт каталога
      </Button>
      <SabySyncButton pointId={pointId} />
    </div>
  )
}

/**
 * Full-window drop curtain. Listens at the document level, so the file can
 * be released anywhere on the page; non-file drags (text, links) pass by.
 */
export function CatalogDropOverlay({
  onFile,
  pointName,
}: {
  onFile: (file: File) => void
  pointName?: string
}) {
  const [dragging, setDragging] = useState(false)
  const counter = useRef(0)

  useEffect(() => {
    function hasFiles(event: DragEvent): boolean {
      return Array.from(event.dataTransfer?.types ?? []).includes("Files")
    }

    function onEnter(event: DragEvent): void {
      if (!hasFiles(event)) return
      event.preventDefault()
      counter.current += 1
      setDragging(true)
    }

    function onOver(event: DragEvent): void {
      if (!hasFiles(event)) return
      event.preventDefault()
    }

    function onLeave(event: DragEvent): void {
      if (!hasFiles(event)) return
      counter.current -= 1
      if (counter.current <= 0) {
        counter.current = 0
        setDragging(false)
      }
    }

    function onDrop(event: DragEvent): void {
      if (!hasFiles(event)) return
      event.preventDefault()
      counter.current = 0
      setDragging(false)
      const file = event.dataTransfer?.files?.[0]
      if (file) onFile(file)
    }

    window.addEventListener("dragenter", onEnter)
    window.addEventListener("dragover", onOver)
    window.addEventListener("dragleave", onLeave)
    window.addEventListener("drop", onDrop)
    return () => {
      window.removeEventListener("dragenter", onEnter)
      window.removeEventListener("dragover", onOver)
      window.removeEventListener("dragleave", onLeave)
      window.removeEventListener("drop", onDrop)
    }
  }, [onFile])

  if (!dragging) return null

  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 bg-background/85 p-6 backdrop-blur-sm"
      aria-hidden="true"
    >
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-primary/50 bg-primary/5 px-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-2xl border border-primary/20 bg-card text-primary shadow-sm">
          <UploadCloudIcon className="size-6" />
        </div>
        <div className="max-w-md space-y-1">
          <p className="text-base font-semibold text-foreground">
            {pointName
              ? `Отпустите файл — обновится каталог точки «${pointName}»`
              : "Отпустите файл — обновится каталог товаров точки"}
          </p>
          <p className="text-xs text-muted-foreground">
            .xlsx (выгрузка Saby/Excel), .csv, .tsv, .json · для сканера и автоподстановки
          </p>
        </div>
      </div>
    </div>
  )
}
