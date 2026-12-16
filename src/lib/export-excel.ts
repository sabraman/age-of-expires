import * as XLSX from "xlsx-js-style"
import { toast } from "@/lib/toast"
import type { Entry } from "@/lib/types"
import { formatDate, todayISO } from "@/lib/dates"
import { tierOf, TIER_LABEL } from "@/lib/expiry"

// Colors matching the web app status tiers
const TIER_COLORS = {
  expired: { bg: "FEE2E2", text: "991B1B" }, // red-100 / red-800
  urgent:  { bg: "FEF3C7", text: "92400E" }, // amber-100 / amber-800
  soon:    { bg: "FEF9C3", text: "854D0E" }, // yellow-100 / yellow-800
  month:   { bg: "E0F2FE", text: "075985" }, // sky-100 / sky-800
  ok:      { bg: "DCFCE7", text: "166534" }, // green-100 / green-800
}

/**
 * Tot lot row as returned by Convex `lots.listLotsByPoint({ pointId })`.
 * `madeAt` may be absent (unknown manufacture date) — backend schema marks it
 * optional. `qty` is the lot quantity (one lot = one row, no grouping needed).
 */
export interface ConvexLot {
  name: string
  category: string
  barcode: string
  madeAt?: string | null
  expiresAt: string
  qty: number
}

interface LotExportItem {
  name: string
  category: string
  madeAt: string
  expiresAt: string
  barcode: string
  count: number
}

function buildExportItems(lots: ConvexLot[]): LotExportItem[] {
  return lots
    .map((lot) => ({
      name: lot.name,
      category: lot.category || "",
      madeAt: lot.madeAt || "",
      expiresAt: lot.expiresAt,
      barcode: lot.barcode || "",
      count: Math.max(1, Math.floor(lot.qty) || 1),
    }))
    .sort(
      (a, b) =>
        a.expiresAt.localeCompare(b.expiresAt) || a.name.localeCompare(b.name, "ru"),
    )
}

/**
 * Export all lots of the CURRENT point to Excel.
 * Called from the React component (main screen) with the already-fetched
 * result of `useQuery(api.lots.listLotsByPoint, { pointId })` — this function
 * itself never touches the network / Dexie, it only renders the file.
 */
export function exportLotsToExcel(
  lots: ConvexLot[],
  pointName?: string,
): void {
  if (!lots || lots.length === 0) {
    toast.error("Список сроков пуст — нечего экспортировать")
    return
  }

  const toastId = toast.loading("Формируем Excel-файл… Скачивание скоро начнётся")

  setTimeout(() => {
    try {
      const now = Date.now()
      const sorted = buildExportItems(lots)

      const headers = [
        "№",
        "Наименование",
        "Категория",
        "Количество",
        "Изготовлено",
        "Годен до",
        "Осталось дней",
        "Статус",
        "Штрихкод",
      ]

      const ws: XLSX.WorkSheet = {}
      const totalRows = sorted.length + 1
      ws["!ref"] = `A1:I${totalRows}`

      const headerStyle = {
        font: { bold: true, color: { rgb: "334155" }, sz: 11 },
        fill: { fgColor: { rgb: "F1F5F9" } },
        alignment: { vertical: "center", horizontal: "center" },
        border: {
          bottom: { style: "thin", color: { rgb: "CBD5E1" } },
          top: { style: "thin", color: { rgb: "CBD5E1" } },
          left: { style: "thin", color: { rgb: "CBD5E1" } },
          right: { style: "thin", color: { rgb: "CBD5E1" } },
        },
      }

      headers.forEach((h, colIdx) => {
        const cellRef = XLSX.utils.encode_cell({ r: 0, c: colIdx })
        ws[cellRef] = {
          t: "s",
          v: h,
          s: headerStyle,
        }
      })

      const thinBorder = {
        bottom: { style: "thin", color: { rgb: "E2E8F0" } },
        top: { style: "thin", color: { rgb: "E2E8F0" } },
        left: { style: "thin", color: { rgb: "E2E8F0" } },
        right: { style: "thin", color: { rgb: "E2E8F0" } },
      }

      sorted.forEach((entry, idx) => {
        const rowIdx = idx + 1
        const rowNum = idx + 2

        const tier = tierOf(entry.expiresAt, now)
        const tierColor = TIER_COLORS[tier]

        const madeDate =
          entry.madeAt && entry.madeAt.length === 10
            ? (() => {
                const [my, mm, md] = entry.madeAt.split("-").map(Number)
                return new Date(my, (mm || 1) - 1, md || 1)
              })()
            : null
        const [ey, em, ed] = entry.expiresAt.split("-").map(Number)
        const expiryDate = new Date(ey, (em || 1) - 1, ed || 1)
        const initialDays = Math.round(
          (expiryDate.getTime() - new Date().setHours(0, 0, 0, 0)) / 86400000,
        )

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 0 })] = {
          t: "n",
          v: idx + 1,
          s: { alignment: { horizontal: "center" }, border: thinBorder },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 1 })] = {
          t: "s",
          v: entry.name,
          s: { border: thinBorder },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 2 })] = {
          t: "s",
          v: entry.category || "Без категории",
          s: {
            border: thinBorder,
            font: { color: { rgb: entry.category ? "1E293B" : "94A3B8" } },
          },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 3 })] = {
          t: "n",
          v: entry.count,
          s: {
            alignment: { horizontal: "center" },
            font: { bold: entry.count > 1 },
            border: thinBorder,
          },
        }

        if (madeDate) {
          ws[XLSX.utils.encode_cell({ r: rowIdx, c: 4 })] = {
            t: "d",
            v: madeDate,
            z: "dd.mm.yyyy",
            w: formatDate(entry.madeAt),
            s: { alignment: { horizontal: "center" }, border: thinBorder },
          }
        } else {
          ws[XLSX.utils.encode_cell({ r: rowIdx, c: 4 })] = {
            t: "s",
            v: "",
            s: { alignment: { horizontal: "center" }, border: thinBorder },
          }
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 5 })] = {
          t: "d",
          v: expiryDate,
          z: "dd.mm.yyyy",
          w: formatDate(entry.expiresAt),
          s: { alignment: { horizontal: "center" }, font: { bold: true }, border: thinBorder },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 6 })] = {
          t: "n",
          f: `INT(F${rowNum}-TODAY())`,
          v: initialDays,
          w: String(initialDays),
          s: {
            alignment: { horizontal: "center" },
            font: { bold: true, color: { rgb: tierColor.text } },
            fill: { fgColor: { rgb: tierColor.bg } },
            border: thinBorder,
          },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 7 })] = {
          t: "s",
          f: `IF(G${rowNum}<0,"Просрочено",IF(G${rowNum}=0,"Сегодня",IF(G${rowNum}<=7,"≤ 7 дней",IF(G${rowNum}<=30,"≤ 30 дней","В порядке"))))`,
          v: TIER_LABEL[tier],
          w: TIER_LABEL[tier],
          s: {
            alignment: { horizontal: "center" },
            font: { bold: true, color: { rgb: tierColor.text } },
            fill: { fgColor: { rgb: tierColor.bg } },
            border: thinBorder,
          },
        }

        ws[XLSX.utils.encode_cell({ r: rowIdx, c: 8 })] = {
          t: "s",
          v: entry.barcode || "",
          s: { alignment: { horizontal: "center" }, border: thinBorder },
        }
      })

      ws["!cols"] = [
        { wch: 6 },
        { wch: 40 },
        { wch: 24 },
        { wch: 12 },
        { wch: 14 },
        { wch: 14 },
        { wch: 16 },
        { wch: 16 },
        { wch: 22 },
      ]

      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, "Сроки годности")

      const safePoint = (pointName || "").trim().replace(/[\\/:*?"<>|]+/g, "_")
      const filename = safePoint
        ? `Сроки_годности_${safePoint}_${todayISO()}.xlsx`
        : `Сроки_годности_${todayISO()}.xlsx`
      XLSX.writeFile(wb, filename)
      toast.success("Excel-файл готов", {
        id: toastId,
        description: "Скачивание началось",
      })
    } catch (err) {
      console.error("Export to Excel failed:", err)
      toast.error("Не удалось сформировать Excel-файл", { id: toastId })
    }
  }, 50)
}

/**
 * @deprecated Old name kept for `src/routes/index.tsx` / `mobile-helper.tsx`
 * which still call `exportEntriesToExcel(db.entries)`. New code should pass
 * the Convex lots directly to {@link exportLotsToExcel} (one point at a time).
 * This wrapper adapts legacy `Entry[]` (one row = one piece) into lots.
 */
export function exportEntriesToExcel(entries: Entry[]): void {
  const lots: ConvexLot[] = (entries || []).map((entry) => ({
    name: entry.name,
    category: entry.category,
    barcode: entry.barcode || "",
    madeAt: entry.madeAt,
    expiresAt: entry.expiresAt,
    qty: 1,
  }))
  exportLotsToExcel(lots)
}
