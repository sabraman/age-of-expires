"use client"

import { Link, useRouterState } from "@tanstack/react-router"
import {
  CalendarClockIcon,
  HistoryIcon,
  ScanBarcodeIcon,
  StoreIcon,
} from "lucide-react"

import { SettingsButton } from "@/components/settings-sheet"
import { usePointId } from "@/lib/store"
import { cn } from "@/lib/utils"

const ITEMS = [
  { to: "/", label: "Сроки", icon: CalendarClockIcon, keepPoint: true },
  { to: "/scan", label: "Сканер", icon: ScanBarcodeIcon, keepPoint: true },
  { to: "/points", label: "Точки", icon: StoreIcon, keepPoint: false },
  { to: "/journal", label: "Журнал", icon: HistoryIcon, keepPoint: false },
] as const

export function AppNav() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const pointId = usePointId()

  return (
    <>
      {/* Desktop sticky top bar */}
      <header className="sticky top-0 z-20 hidden border-b border-border/80 bg-card/85 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:block">
        <div className="mx-auto flex h-14 w-full max-w-4xl items-center justify-between gap-4 px-6 lg:max-w-6xl">
          <Link
            to="/"
            search={pointId ? { point: pointId } : {}}
            className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground"
          >
            <img src="/favicon.svg" width="26" height="26" alt="" />
            <span className="whitespace-nowrap">Age of Expires</span>
          </Link>

          <nav aria-label="Основная навигация" className="flex h-full flex-1 items-stretch justify-center gap-5 lg:gap-8">
            {ITEMS.map(({ to, label, keepPoint }) => (
              <Link
                key={to}
                to={to}
                search={keepPoint && pointId ? { point: pointId } : {}}
                aria-current={pathname === to ? "page" : undefined}
                className={cn(
                  "flex items-center border-b-2 text-sm font-medium transition-colors",
                  pathname === to ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
          <SettingsButton variant="ghost" size="icon" />
        </div>
      </header>

      {/* Mobile thumb-friendly bottom tab bar */}
      <nav
        aria-label="Мобильная навигация"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border/90 bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden"
      >
        <div className="grid h-15 grid-cols-5 items-center px-2">
          {ITEMS.map((item) => {
            const active =
              item.to === "/" ? pathname === "/" : pathname.startsWith(item.to)
            const Icon = item.icon
            return (
              <Link
                key={item.to}
                to={item.to}
                search={item.keepPoint && pointId ? { point: pointId } : {}}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium transition-colors",
                  active
                    ? "text-primary"
                    : "text-muted-foreground active:text-foreground",
                )}
              >
                <Icon className="size-5" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            )
          })}
          <SettingsButton mobile variant="ghost" size="sm" />
        </div>
      </nav>
    </>
  )
}
