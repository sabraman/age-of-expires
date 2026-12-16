// Парсинг файла партий в браузере (XLSX/CSV → строки приёма).
//
// Round-trip формата экспорта `exportEntriesToExcel`: тот же порядок
// колонок (№, Наименование, Категория, Количество, Изготовлено, Годен до,
// Осталось дней, Статус, Штрихкод) и те же заголовки, поэтому
// экспортированный файл можно без изменений загрузить обратно.
// Колонки ищутся по keywords в шапке, поэтому порядок можно менять.

import * as XLSX from "xlsx-js-style"

import { normalizeBarcodeString } from "./products"
import { sheetRowsFromWorkbook } from "./xlsx-sheet"
import { isValidLocal, parseAnyDateToISO } from "./dates"

export interface LotsImportRow {
  name: string
  category: string
  barcode: string
  madeAt: string
  expiresAt: string
  qty: number
}

function headerText(cell: unknown): string {
  if (cell === undefined || cell === null) return ""
  if (cell instanceof Date) return cell.toISOString()
  if (typeof cell === "number") return String(Math.trunc(cell))
  return String(cell).trim()
}

function cellDate(cell: unknown): string {
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    return `${cell.getFullYear()}-${String(cell.getMonth() + 1).padStart(2, "0")}-${String(cell.getDate()).padStart(2, "0")}`
  }
  if (typeof cell === "number" && cell > 0) {
    // Excel serial date (days since 1899-12-30).
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(cell) * 86400000)
    return date.toISOString().slice(0, 10)
  }
  const parsed = parseAnyDateToISO(cell)
  if (parsed) return parsed
  const text = headerText(cell)
  return isValidLocal(text) ? text : ""
}

function cellQty(cell: unknown): number {
  if (typeof cell === "number") return Math.max(1, Math.floor(cell) || 1)
  const cleaned = String(cell ?? "")
    .trim()
    .replace(/ /g, "")
    .replace(/\s+/g, "")
    .replace(",", ".")
  const n = Number(cleaned)
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : 1
}

const NAME_RE = /(наименование|название|товар|номенклатур|name|product)/i
const CATEGORY_RE = /(категория|группа|папка|category)/i
const QTY_RE = /(колич|кол|qty|quant|шт)/i
const MADE_RE = /(изготов|made|произв)/i
const EXPIRY_RE = /(годен до|срок|годност|expir|use by)/i
const BARCODE_RE = /(штрих|баркод|barcode)/i

function rowsToLots(rows: unknown[][]): LotsImportRow[] {
  if (!rows || rows.length < 2) return []

  const header = (rows[0] || []).map((cell) => headerText(cell).toLowerCase())
  const find = (re: RegExp) => header.findIndex((cell) => re.test(cell))

  const nameCol = find(NAME_RE)
  const expiryCol = find(EXPIRY_RE)
  if (nameCol === -1 || expiryCol === -1) return []

  const categoryCol = find(CATEGORY_RE)
  const qtyCol = find(QTY_RE)
  const madeCol = find(MADE_RE)
  const barcodeCol = find(BARCODE_RE)

  const lots: LotsImportRow[] = []
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (!row || !row.length) continue

    const name = headerText(row[nameCol])
    if (!name) continue
    const expiresAt = cellDate(row[expiryCol])
    if (!expiresAt) continue

    lots.push({
      name,
      category: categoryCol !== -1 ? headerText(row[categoryCol]) : "",
      barcode:
        barcodeCol !== -1 ? normalizeBarcodeString(headerText(row[barcodeCol])) : "",
      madeAt: madeCol !== -1 ? cellDate(row[madeCol]) : "",
      expiresAt,
      qty: qtyCol !== -1 ? cellQty(row[qtyCol]) : 1,
    })
  }
  return lots
}

/** Распознать файл партий. Бросает Error с пользовательским сообщением. */
export async function parseLotsFile(file: File): Promise<LotsImportRow[]> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const lower = file.name.toLowerCase()
  const zipMagic = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b

  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || zipMagic) {
    const workbook = XLSX.read(bytes, { type: "array", cellDates: true })
    const rows = sheetRowsFromWorkbook(workbook, NAME_RE)
    if (rows.length === 0) throw new Error("В файле нет листов")
    const lots = rowsToLots(rows)
    if (lots.length === 0) {
      throw new Error(
        "Не нашлось ни одной строки: нужны колонки «Наименование» и «Годен до»",
      )
    }
    return lots
  }

  // CSV/TSV/TXT: SheetJS + fallback на cp1251.
  const asCp1251 = new TextDecoder("windows-1251").decode(bytes)
  const workbook = XLSX.read(asCp1251, { type: "string" })
  const rows = sheetRowsFromWorkbook(workbook, NAME_RE)
  if (rows.length === 0) throw new Error("В файле нет листов")
  const lots = rowsToLots(rows)
  if (lots.length === 0) {
    throw new Error(
      "Не нашлось ни одной строки: нужны колонки «Наименование» и «Годен до»",
    )
  }
  return lots
}
