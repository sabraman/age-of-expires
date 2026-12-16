"use client"

import { useMemo, useState, type FormEvent, type KeyboardEvent } from "react"
import { createFileRoute, Link } from "@tanstack/react-router"
import { useMutation, useQuery } from "convex/react"
import { PencilIcon, PlusIcon, StoreIcon, Trash2Icon } from "lucide-react"

import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardFrame, CardPanel } from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { toast } from "@/lib/toast"

interface ProjectPoint {
  _id: Id<"points">
  name: string
  createdAt: number
}

interface LotCountRow {
  qty?: number
}

function LotCount({ pointId }: { pointId: Id<"points"> }) {
  const lots = useQuery(api.lots.listLotsByPoint, { pointId })
  const catalogCount = useQuery(api.products.countProducts, { pointId })

  if (lots === undefined) {
    return <Skeleton className="h-5 w-28 rounded-md" />
  }

  const list = (lots ?? []) as LotCountRow[]
  const totalQty = list.reduce(
    (sum, lot) => sum + (typeof lot.qty === "number" ? lot.qty : 0),
    0,
  )

  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
      <span>Партий: {list.length} · {totalQty} шт.</span>
      {typeof catalogCount === "number" && <span>В каталоге: {catalogCount.toLocaleString("ru-RU")}</span>}
    </div>
  )
}

function PointRow({
  point,
  isRenaming,
  onStartRename,
  onCancelRename,
}: {
  point: ProjectPoint
  isRenaming: boolean
  onStartRename: () => void
  onCancelRename: () => void
}) {
  const rename = useMutation(api.points.renamePoint)
  const remove = useMutation(api.points.deletePoint)
  const [draft, setDraft] = useState(point.name)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = draft.trim()
    if (!name) {
      toast.error("Введите название точки")
      return
    }
    setBusy(true)
    try {
      await rename({ pointId: point._id, name })
      toast.success("Точка переименована")
      onCancelRename()
    } catch (error) {
      toast.error("Не удалось переименовать", {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    setBusy(true)
    try {
      await remove({ pointId: point._id })
      setConfirmOpen(false)
      toast.success(`Точка «${point.name}» удалена`)
    } catch (error) {
      toast.error("Нельзя удалить точку", {
        description:
          error instanceof Error && error.message
            ? error.message
            : "На точке есть партии или поставки «в пути»",
      })
    } finally {
      setBusy(false)
    }
  }

  function onRenameKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onCancelRename()
  }

  if (isRenaming) {
    return (
      <TableRow className="bg-muted/40">
        <TableCell colSpan={3} className="p-3 whitespace-normal">
          <form
            onSubmit={(event) => void submitRename(event)}
            onKeyDown={onRenameKeyDown}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              autoFocus
              maxLength={80}
              aria-label="Новое название точки"
              className="min-w-48 flex-1 bg-card"
            />
            <Button variant="ghost" size="sm" onClick={onCancelRename} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" size="sm" loading={busy}>
              Сохранить
            </Button>
          </form>
        </TableCell>
      </TableRow>
    )
  }

  return (
    <>
      <TableRow>
        <TableCell className="py-3.5 whitespace-normal">
          <Link to="/" search={{ point: point._id }} className="font-medium break-words text-primary hover:underline">
            {point.name}
          </Link>
          <div className="mt-2 sm:hidden">
            <LotCount pointId={point._id} />
          </div>
        </TableCell>

        <TableCell className="hidden py-3.5 whitespace-normal sm:table-cell">
          <LotCount pointId={point._id} />
        </TableCell>

        <TableCell className="w-24 py-3.5 text-right sm:w-44">
          <div className="flex items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="sm:hidden"
              aria-label={`Переименовать «${point.name}»`}
              onClick={onStartRename}
            >
              <PencilIcon />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="hidden sm:inline-flex"
              onClick={onStartRename}
            >
              Переименовать
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Удалить «${point.name}»`}
              className="text-muted-foreground hover:text-destructive-foreground"
              onClick={() => setConfirmOpen(true)}
            >
              <Trash2Icon />
            </Button>
          </div>
        </TableCell>
      </TableRow>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить точку «{point.name}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Точку можно удалить только если на ней нет активных партий и
              поставок «в пути».
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" disabled={busy} />}>
              Отмена
            </AlertDialogClose>
            <Button
              variant="destructive"
              loading={busy}
              onClick={() => void confirmDelete()}
            >
              Удалить
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  )
}

function PointsPage() {
  const pointsResult = useQuery(api.points.listPoints, {})
  const points = useMemo(
    () =>
      ((pointsResult ?? []) as ProjectPoint[])
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "ru")),
    [pointsResult],
  )

  const create = useMutation(api.points.createPoint)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Введите название точки")
      return
    }
    setBusy(true)
    try {
      await create({ name: trimmed })
      setName("")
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
    <main className="mx-auto w-full max-w-4xl px-3 pt-5 pb-24 sm:px-6 sm:pt-8 sm:pb-16 lg:max-w-3xl">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
          Точки
        </h1>
      </div>

      <form
        onSubmit={(event) => void onCreate(event)}
        className="mt-5 flex items-end gap-2"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor="new-point-name" className="sr-only">
            Новая точка
          </Label>
          <Input
            id="new-point-name"
            size="lg"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Название точки"
            maxLength={80}
            className="bg-background"
          />
        </div>
        <Button type="submit" size="lg" loading={busy} className="shrink-0">
          <PlusIcon />
          Создать
        </Button>
      </form>

      {pointsResult === undefined ? (
        <Card className="mt-5">
          <CardPanel className="space-y-3 p-4">
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </CardPanel>
        </Card>
      ) : points.length === 0 ? (
        <Card className="mt-5">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <StoreIcon />
              </EmptyMedia>
              <EmptyTitle>Точек пока нет</EmptyTitle>
              <EmptyDescription>
                Создайте первую точку выше — после этого можно принимать товар и
                загружать каталог.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Card>
      ) : (
        <CardFrame className="mt-5">
          <Table variant="card">
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Название</TableHead>
                <TableHead className="hidden text-xs sm:table-cell">
                  Остатки и каталог
                </TableHead>
                <TableHead className="text-right text-xs">Действия</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {points.map((point) => (
                <PointRow
                  key={String(point._id)}
                  point={point}
                  isRenaming={renamingId === String(point._id)}
                  onStartRename={() => setRenamingId(String(point._id))}
                  onCancelRename={() => setRenamingId(null)}
                />
              ))}
            </TableBody>
          </Table>
        </CardFrame>
      )}
    </main>
  )
}

export const Route = createFileRoute("/points")({ component: PointsPage })
