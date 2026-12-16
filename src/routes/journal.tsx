"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { usePaginatedQuery, useQuery } from "convex/react"
import { HistoryIcon, RotateCcwIcon, SearchXIcon } from "lucide-react"

import { api } from "../../convex/_generated/api"
import { Badge, type BadgeProps } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardFrame, CardPanel } from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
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

type MovementType = "in" | "ship" | "accept" | "return" | "writeoff"

interface PointDoc {
  _id: string
  name: string
}

const TYPE_LABEL: Record<MovementType, string> = {
  in: "Приёмка",
  ship: "Отправка",
  accept: "Принято",
  return: "Возврат",
  writeoff: "Списание",
}

const TYPE_VARIANT: Record<MovementType, NonNullable<BadgeProps["variant"]>> = {
  in: "success",
  ship: "info",
  accept: "default",
  return: "warning",
  writeoff: "error",
}

const TYPE_ORDER: MovementType[] = ["in", "ship", "accept", "return", "writeoff"]

function formatDateTime(at: number): string {
  const date = new Date(at)
  if (isNaN(date.getTime())) return ""
  return date.toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function JournalPage() {
  const [pointFilter, setPointFilter] = useState<string>("all")
  const [typeFilter, setTypeFilter] = useState<string>("all")

  const pointsResult = useQuery(api.points.listPoints, {})
  const points = useMemo(
    () => (pointsResult ?? []) as PointDoc[],
    [pointsResult],
  )
  const pointNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const point of points) map.set(String(point._id), point.name)
    return map
  }, [points])

  const pointItems = useMemo(
    () => [
      { value: "all", label: "Все точки" },
      ...points.map((p) => ({ value: String(p._id), label: p.name })),
    ],
    [points],
  )

  const typeItems = useMemo(
    () => [
      { value: "all", label: "Все типы" },
      ...TYPE_ORDER.map((type) => ({ value: type, label: TYPE_LABEL[type] })),
    ],
    [],
  )

  const { results, status, loadMore, isLoading } = usePaginatedQuery(
    api.journal.journalPage,
    {},
    { initialNumItems: 50 },
  )

  const movements = results
  const loadMoreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const sentinel = loadMoreRef.current
    if (!sentinel || status !== "CanLoadMore") return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore(50)
      },
      { rootMargin: "200px" },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])

  const filtered = useMemo(() => {
    return movements.filter((movement) => {
      if (typeFilter !== "all" && movement.type !== typeFilter) return false
      if (pointFilter !== "all") {
        const involves =
          String(movement.fromPointId ?? "") === pointFilter ||
          String(movement.toPointId ?? "") === pointFilter
        if (!involves) return false
      }
      return true
    })
  }, [movements, pointFilter, typeFilter])

  const hasActiveFilter = pointFilter !== "all" || typeFilter !== "all"

  function resetFilters() {
    setPointFilter("all")
    setTypeFilter("all")
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-3 pt-5 pb-24 sm:px-6 sm:pt-8 sm:pb-16 lg:max-w-6xl">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight text-foreground">
          Журнал движений
        </h1>
      </div>

      {/* Filters */}
      <div className="mt-5 grid grid-cols-2 items-center gap-2 sm:flex">
        <Select
          items={pointItems}
          value={pointFilter}
          onValueChange={(v) => {
            if (v) setPointFilter(v)
          }}
        >
          <SelectTrigger
            aria-label="Фильтр по точке"
            className="min-w-0 flex-1 bg-card sm:w-44 sm:flex-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {pointItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        <Select
          items={typeItems}
          value={typeFilter}
          onValueChange={(v) => {
            if (v) setTypeFilter(v)
          }}
        >
          <SelectTrigger
            aria-label="Фильтр по типу движения"
            className="min-w-0 flex-1 bg-card sm:w-40 sm:flex-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {typeItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        {hasActiveFilter && (
          <Button variant="ghost" size="sm" onClick={resetFilters}>
            <RotateCcwIcon />
            Сбросить
          </Button>
        )}

        <span className="ml-auto text-xs text-muted-foreground tabular-nums max-sm:hidden">
          {isLoading && movements.length === 0
            ? "Загрузка…"
            : `${filtered.length} из ${movements.length}`}
        </span>
      </div>

      {isLoading && movements.length === 0 ? (
        <Card className="mt-4">
          <CardPanel className="space-y-3 p-4">
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-4/5 rounded-lg" />
          </CardPanel>
        </Card>
      ) : movements.length === 0 ? (
        <Card className="mt-4">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <HistoryIcon />
              </EmptyMedia>
              <EmptyTitle>Пока пусто</EmptyTitle>
              <EmptyDescription>
                Движения появятся после первой приёмки, списания или перемещения.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="mt-4">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchXIcon />
              </EmptyMedia>
              <EmptyTitle>Ничего не найдено</EmptyTitle>
              <EmptyDescription>
                По выбранным фильтрам движений нет.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={resetFilters}>
                Сбросить фильтры
              </Button>
            </EmptyContent>
          </Empty>
        </Card>
      ) : (
        <CardFrame className="mt-4">
          <Table variant="card" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-24 text-xs">Тип</TableHead>
                <TableHead className="text-xs">Товар</TableHead>
                <TableHead className="hidden w-44 text-xs sm:table-cell">
                  Откуда → куда
                </TableHead>
                <TableHead className="hidden w-32 text-xs sm:table-cell">
                  Дата
                </TableHead>
                <TableHead className="hidden w-44 text-xs md:table-cell">
                  Причина
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((movement) => {
                const fromName =
                  movement.fromPointName ??
                  (movement.fromPointId
                    ? (pointNameById.get(String(movement.fromPointId)) ?? "")
                    : "")
                const toName =
                  movement.toPointName ??
                  (movement.toPointId
                    ? (pointNameById.get(String(movement.toPointId)) ?? "")
                    : "")
                const route = [fromName, toName].filter(Boolean).join(" → ")
                const mType = movement.type as MovementType
                return (
                  <TableRow key={movement._id}>
                    <TableCell className="py-3">
                      <Badge variant={TYPE_VARIANT[mType] ?? "secondary"} size="sm">
                        {TYPE_LABEL[mType] ?? movement.type}
                      </Badge>
                    </TableCell>
                    <TableCell className="py-3 whitespace-normal">
                      <div className="flex items-baseline gap-1.5">
                        <span className="line-clamp-2 font-medium text-foreground">
                          {movement.name}
                        </span>
                        {movement.qty > 1 && (
                          <Badge
                            variant="secondary"
                            size="sm"
                            className="shrink-0 tabular-nums"
                          >
                            ×{movement.qty}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:hidden">
                        {route && <span>{route}</span>}
                        <span className="tabular-nums">
                          {formatDateTime(movement.at)}
                        </span>
                      </div>
                      {movement.reason && (
                        <div className="mt-0.5 truncate text-xs text-muted-foreground md:hidden">
                          {movement.reason}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="hidden py-3 text-sm text-foreground/85 sm:table-cell">
                      <span className="block whitespace-normal break-words">{route || "—"}</span>
                    </TableCell>
                    <TableCell className="hidden py-3 text-xs tabular-nums text-muted-foreground sm:table-cell">
                      {formatDateTime(movement.at)}
                    </TableCell>
                    <TableCell className="hidden py-3 text-xs text-muted-foreground md:table-cell">
                      <span className="block whitespace-normal break-words" title={movement.reason}>
                        {movement.reason || ""}
                      </span>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </CardFrame>
      )}

      {status === "CanLoadMore" && movements.length > 0 && (
        <div className="mt-6 flex flex-col items-center gap-3">
          <div ref={loadMoreRef} aria-hidden="true" className="h-1 w-full" />
          <Button variant="outline" onClick={() => loadMore(50)}>
            Показать ещё
          </Button>
        </div>
      )}
      {status === "LoadingMore" && (
        <p className="mt-6 text-center text-xs text-muted-foreground">
          Загрузка…
        </p>
      )}
    </main>
  )
}

export const Route = createFileRoute("/journal")({ component: JournalPage })
