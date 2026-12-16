// Client-side waybill parsing (XLSX/CSV → lines).
//
// Parsing used to run server-side in the `waybill:parseWaybill` Convex
// action — SheetJS on Convex risks the 64MB memory limit (the same class
// of failure as the catalog import). The browser has no such limit, so
// the file is parsed here with `xlsx-js-style` (already in the bundle
// for Excel export) and only lines reach the draft logic.
// Tolerant column detection by header keywords; if it fails, returns
// `unmappedColumns` and the dialog asks for a manual `mapping`
// (persisted in localStorage) and retries.

import * as XLSX from "xlsx-js-style"

import { sheetRowsFromWorkbook } from "./xlsx-sheet"

export interface WaybillMapping {
  name: string
  barcode?: string
  qty?: string
}

export interface WaybillParsedLine {
  lineNumber: number
  nameRaw: string
  barcode?: string
  qty: number
  /** Qty cell was empty/garbage and defaulted to 1 — must be confirmed. */
  qtyUncertain?: boolean
}

export interface WaybillParseResult {
  lines: WaybillParsedLine[]
  unmappedColumns?: string[]
}

const NAME_HEADER = /(наименование|название|товар|номенклатур|name|product)/i
const BARCODE_HEADER = /(штрих|баркод|barcode)/i
const QTY_HEADER = /(кол|колич|qty|quant)/i

function headerText(cell: unknown): string {
  if (cell === undefined || cell === null) return ""
  if (typeof cell === "number") return String(Math.trunc(cell))
  return String(cell).trim()
}

/** Tolerant qty: "1 000" → 1000, "1,5" → 2 (rounded), empty/garbage → 1. */
export function parseWaybillQty(cell: unknown): number {
  return parseWaybillQtyDetailed(cell).qty
}

/** Same, plus `uncertain` when the default 1 was invented for garbage. */
export function parseWaybillQtyDetailed(
  cell: unknown,
): { qty: number; uncertain: boolean } {
  if (cell === undefined || cell === null) return { qty: 1, uncertain: true }
  if (typeof cell === "number") {
    return Number.isFinite(cell) && cell > 0
      ? { qty: Math.round(cell), uncertain: false }
      : { qty: 1, uncertain: true }
  }
  const cleaned = String(cell).trim().replace(/\u00a0/g, "").replace(/\s+/g, "")
  if (!cleaned) return { qty: 1, uncertain: true }
  const n = Number(cleaned.replace(",", "."))
  return Number.isFinite(n) && n > 0
    ? { qty: Math.round(n), uncertain: false }
    : { qty: 1, uncertain: true }
}

function detectColumns(headerCells: unknown[]): {
  nameCol: number
  barcodeCol: number
  qtyCol: number
} {
  const headers = headerCells.map((c) => headerText(c).toLowerCase())
  const find = (re: RegExp) => headers.findIndex((h) => re.test(h))
  return {
    nameCol: find(NAME_HEADER),
    barcodeCol: find(BARCODE_HEADER),
    qtyCol: find(QTY_HEADER),
  }
}

export async function parseWaybillBytes(
  bytes: Uint8Array,
  mapping?: WaybillMapping,
): Promise<WaybillParseResult> {
  const workbook = XLSX.read(bytes, { type: "array" })
  const rows = sheetRowsFromWorkbook(workbook, NAME_HEADER)
  if (rows.length === 0) return { lines: [], unmappedColumns: [] }

  const headerCells = (rows[0] ?? []).slice() as unknown[]
  const headers = headerCells.map((c) => headerText(c))

  let nameCol = -1
  let barcodeCol = -1
  let qtyCol = -1

  if (mapping) {
    nameCol = headers.indexOf(mapping.name)
    barcodeCol = mapping.barcode ? headers.indexOf(mapping.barcode) : -1
    qtyCol = mapping.qty ? headers.indexOf(mapping.qty) : -1
  } else {
    const detected = detectColumns(headerCells)
    nameCol = detected.nameCol
    barcodeCol = detected.barcodeCol
    qtyCol = detected.qtyCol
  }

  if (nameCol === -1) {
    return { lines: [], unmappedColumns: headers.filter(Boolean) }
  }

  const lines: WaybillParsedLine[] = []
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] ?? []
    const nameRaw = headerText(row[nameCol])
    if (!nameRaw) continue
    const parsedQty =
      qtyCol !== -1
        ? parseWaybillQtyDetailed(row[qtyCol])
        : { qty: 1, uncertain: false }
    const line: WaybillParsedLine = {
      lineNumber: i + 1, // spreadsheet row: header is 1, first data row is 2
      nameRaw,
      qty: parsedQty.qty,
      ...(parsedQty.uncertain ? { qtyUncertain: true } : {}),
    }
    if (barcodeCol !== -1) {
      const barcode = headerText(row[barcodeCol])
      if (barcode) line.barcode = barcode
    }
    lines.push(line)
  }

  return { lines }
}

export async function parseWaybillFile(
  file: File,
  mapping?: WaybillMapping,
): Promise<WaybillParseResult> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  return parseWaybillBytes(bytes, mapping)
}
