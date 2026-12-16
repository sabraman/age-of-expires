// ------- Local Device Preferences -------
//
// Per-device scanner and entry ergonomics stored in localStorage with reactive
// React subscription. Shared store-wide settings (e.g. Telegram digest window)
// live on the backend (`settings` table via `api.digest.*`).

import { useEffect, useState } from "react"

export type ScanAutoFocusTarget = "madeAt" | "expiresAt" | "none"

export interface AppSettings {
  /** Which date field to focus automatically right after scanning a product. */
  scanAutoFocus: ScanAutoFocusTarget
  /** Audio beep and vibration on barcode scan / error. */
  scanSound: boolean
  /**
   * Default day offset when manually entering a shelf life duration on a new product:
   * true = inclusive (-1 day, e.g. 07.11.2025 + 15m -> 06.02.2027),
   * false = exact anniversary (07.11.2025 + 15m -> 07.02.2027).
   */
  defaultInclusiveExpiry: boolean
  /** Query Honest Sign (mobile.api.crpt.ru) on DataMatrix / unknown barcode scans. */
  crptLookup: boolean
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  scanAutoFocus: "madeAt",
  scanSound: true,
  defaultInclusiveExpiry: true,
  crptLookup: true,
}

const STORAGE_KEY = "runduk/settings/v1"

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getAppSettings(): AppSettings {
  if (typeof window === "undefined") return DEFAULT_APP_SETTINGS
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_APP_SETTINGS
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    const scanAutoFocus: ScanAutoFocusTarget =
      parsed.scanAutoFocus === "madeAt" ||
      parsed.scanAutoFocus === "expiresAt" ||
      parsed.scanAutoFocus === "none"
        ? parsed.scanAutoFocus
        : DEFAULT_APP_SETTINGS.scanAutoFocus
    return {
      scanAutoFocus,
      scanSound:
        typeof parsed.scanSound === "boolean"
          ? parsed.scanSound
          : DEFAULT_APP_SETTINGS.scanSound,
      defaultInclusiveExpiry:
        typeof parsed.defaultInclusiveExpiry === "boolean"
          ? parsed.defaultInclusiveExpiry
          : DEFAULT_APP_SETTINGS.defaultInclusiveExpiry,
      crptLookup:
        typeof parsed.crptLookup === "boolean"
          ? parsed.crptLookup
          : DEFAULT_APP_SETTINGS.crptLookup,
    }
  } catch {
    return DEFAULT_APP_SETTINGS
  }
}

export function updateAppSettings(patch: Partial<AppSettings>): AppSettings {
  const next: AppSettings = { ...getAppSettings(), ...patch }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore storage errors
    }
  }
  emit()
  return next
}

export function useAppSettings(): [AppSettings, (patch: Partial<AppSettings>) => void] {
  const [settings, setSettings] = useState<AppSettings>(() => getAppSettings())

  useEffect(() => {
    const sync = () => setSettings(getAppSettings())
    listeners.add(sync)
    window.addEventListener("storage", sync)
    return () => {
      listeners.delete(sync)
      window.removeEventListener("storage", sync)
    }
  }, [])

  return [settings, updateAppSettings]
}
