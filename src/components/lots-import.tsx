"use client"

import { useRef, useState } from "react"
import { AlertTriangleIcon, FileUpIcon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatDate, todayISO } from "@/lib/dates"
import { parseLotsFile, type LotsImportRow } from "@/lib/lots-parse"
import type { LotActions } from "@/lib/store"
import { toast } from "@/lib/toast"

const MAX_FILE_BYTES = 10 * 1024 * 1024

function rowsHash(rows: LotsImportRow[]): string {
  const key = rows
    .map(
      (r) =>
        `${r.name}|${r.barcode}|${r.category}|${r.madeAt}|${r.expiresAt}|${r.qty}`,
    )
    .sort()
    .join("~")
  let hash = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `lots-${(hash >>> 0).toString(16)}`
}

export function LotsImportButton({ actions }: { actions: LotActions }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState<LotsImportRow[] | null>(null)
  const [fileName, setFileName] = useState("")
  const [busy, setBusy] = useState(false)

  async function onFile(file: File) {
    if (file.size > MAX_FILE_BYTES) {
      toast.error("Файл больше 10 МБ")
      return
    }
    if (!/\.(xlsx|xls|csv|tsv|txt)$/i.test(file.name)) {
      toast.error("Поддерживаются .xlsx, .xls, .csv, .tsv")
      return
    }
    const toastId = toast.loading("Разбираю файл…")
    try {
      const parsed = await parseLotsFile(file)
      toast.dismiss(toastId)
      setFileName(file.name)
      setRows(parsed)
    } catch (error) {
      toast.error("Не удалось разобрать файл", {
        id: toastId,
        description:
          error instanceof Error ? error.message : "Проверьте формат файла",
      })
    }
  }

  async function confirm() {
    if (!rows) return
    setBusy(true)
    try {
      const result = await actions.importLots(
        rows.map((row) => ({
          name: row.name,
          category: row.category,
          barcode: row.barcode,
          madeAt: row.madeAt,
          expiresAt: row.expiresAt,
          qty: row.qty,
        })),
        { fileHash: rowsHash(rows), fileName },
      )
      toast.success(`Импортировано партий: ${result.imported}`, {
        description:
          result.skipped > 0 ? `Пропущено строк: ${result.skipped}` : undefined,
      })
      setRows(null)
    } catch (error) {
      console.error("Lots import failed:", error)
      toast.error("Не удалось импортировать партии", {
        description:
          error instanceof Error ? error.message : "Проверьте формат файла",
      })
    } finally {
      setBusy(false)
    }
  }

  const totalQty = rows ? rows.reduce((acc, row) => acc + row.qty, 0) : 0
  const hasExpired = rows
    ? rows.some((row) => row.expiresAt < todayISO())
    : false

  return (
    <>
      <Button
        variant="outline"
        size="icon-sm"
        title="Загрузить партии из Excel (.xlsx)"
        aria-label="Загрузить партии из Excel"
        onClick={() => inputRef.current?.click()}
      >
        <FileUpIcon />
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.csv,.tsv,.txt"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ""
          if (file) void onFile(file)
        }}
      />

      <Dialog
        open={rows !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRows(null)
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Загрузить партии из файла</DialogTitle>
            {rows && (
              <DialogDescription>
                {fileName} · {rows.length} партий, всего {totalQty} шт. Партии с
                тем же товаром и сроком суммируются.
              </DialogDescription>
            )}
          </DialogHeader>

          <DialogPanel className="space-y-3">
            {rows && (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Товар</TableHead>
                      <TableHead>Годен до</TableHead>
                      <TableHead className="text-right">Шт</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.slice(0, 10).map((row, i) => (
                      <TableRow key={`${i}-${row.name}-${row.expiresAt}`}>
                        <TableCell className="max-w-56 whitespace-normal font-medium">
                          {row.name}
                        </TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">
                          {formatDate(row.expiresAt)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          <Badge variant="secondary" size="sm">
                            ×{row.qty}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {rows.length > 10 && (
                  <p className="text-xs text-muted-foreground">
                    …и ещё {rows.length - 10} партий.
                  </p>
                )}

                {hasExpired && (
                  <Alert variant="warning">
                    <AlertTriangleIcon />
                    <AlertTitle>Есть просроченные даты</AlertTitle>
                    <AlertDescription>
                      Партии с прошедшим сроком попадут в раздел «Просрочено».
                      Проверьте, что дата не опечатка.
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}
          </DialogPanel>

          <DialogFooter>
            <DialogClose
              render={<Button variant="ghost" disabled={busy} />}
            >
              Отмена
            </DialogClose>
            <Button loading={busy} onClick={() => void confirm()}>
              Загрузить
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  )
}
