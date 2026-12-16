// Client-side catalog file parsing (XLSX/CSV/JSON → product rows).
//
// Parsing used to run server-side in the `products:importProductsFile`
// Convex action — SheetJS on Convex ran out of memory (64MB limit).
// The browser has no such limit, so the file is parsed here with
// `xlsx-js-style` (already in the bundle for Excel export) and only
// validated rows are sent to `products:importProductsRows` in chunks.
// Logic ports the former server action (header sniffing, barcode
// sniffing, Saby folder rows → category, CSV/JSON fallbacks).

import * as XLSX from "xlsx-js-style"

import {
  looksLikeBarcode,
  normalizeBarcodeString,
  parseProduct,
  type CatalogProduct,
} from "./products"
import { sheetRowsFromWorkbook } from "./xlsx-sheet"

function headerText(cell: unknown): string {
  if (cell === undefined || cell === null) return ""
  if (cell instanceof Date) return cell.toISOString()
  if (typeof cell === "number") return String(Math.trunc(cell))
  return String(cell).trim()
}

/**
 * Catalog extraction from sheet rows: header detection for
 * name/barcode/category, barcode sniffing, folder rows without a barcode
 * become the running category (Saby XLSX exports).
 */
function extractProductsFromRows(rows: unknown[][]): CatalogProduct[] {
  if (!rows || rows.length < 2) return []

  const header = (rows[0] || []).map((cell) => headerText(cell).toLowerCase())
  let nameCol = header.findIndex((cell) =>
    /наименование|название|товар|номенклатур|name/i.test(cell),
  )
  let barcodeCol = header.findIndex((cell) => /штрихкод|barcode/i.test(cell))
  const categoryCol = header.findIndex((cell) =>
    /категория|группа|папка|category/i.test(cell),
  )

  if (nameCol === -1) nameCol = 0

  if (barcodeCol === -1) {
    for (let r = 1; r < Math.min(25, rows.length); r++) {
      const row = rows[r]
      if (!row) continue
      const idx = row.findIndex((cell) => /^\d{7,24}$/.test(headerText(cell)))
      if (idx !== -1) {
        barcodeCol = idx
        break
      }
    }
  }
  if (barcodeCol === -1) barcodeCol = 3

  let currentCategory = ""
  const products: CatalogProduct[] = []

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (!row || !row.length) continue

    const name = headerText(row[nameCol])
    const barcode = headerText(row[barcodeCol])
    const explicitCat = categoryCol !== -1 ? headerText(row[categoryCol]) : ""

    if (!name) continue

    if (!barcode || !/\d/.test(barcode)) {
      currentCategory = name
    } else {
      products.push({
        name,
        barcode: normalizeBarcodeString(barcode),
        category: (explicitCat || currentCategory).slice(0, 100),
      })
    }
  }

  return products
}

/**
 * Line-based CSV fallback: barcode cell detected automatically,
 * remaining cells become name + category.
 */
function csvProducts(text: string): CatalogProduct[] {
  const border = text.slice(0, 2000)
  const tabs = (border.match(/\t/g) ?? []).length
  const colon = (border.match(/;/g) ?? []).length
  const delimiter = tabs >= colon ? "\t" : ";"

  const products: CatalogProduct[] = []

  for (const line of text.split(/\r?\n/)) {
    const cells = line
      .split(delimiter)
      .map((cell) => cell.trim().replace(/^"|"$/g, ""))
      .filter(Boolean)
    if (cells.length === 0) continue

    const codes = cells.filter((cell) => looksLikeBarcode(cell))
    if (cells.length === 1) continue

    const rest = cells.filter((cell) => !codes.includes(cell))
    const name = rest[0] ?? ""
    const category = rest.slice(1).join(" ")

    if (!codes.length && /^(название|наименование|товар|номенклатур|name)$/i.test(name)) {
      continue
    }
    if (!name) continue

    products.push({ name, barcode: codes.join(" "), category })
  }

  return products
}

function jsonProducts(text: string): CatalogProduct[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error("Файл .json повреждён — ожидался массив товаров")
  }
  const raw = Array.isArray(parsed)
    ? parsed
    : ((parsed as { items?: unknown; products?: unknown }).items ??
      (parsed as { products?: unknown }).products)
  if (!Array.isArray(raw)) {
    throw new Error("Файл .json должен быть массивом или объектом с items/products")
  }
  return raw
    .map((item) => parseProduct(item))
    .filter((product): product is CatalogProduct => product !== null)
}

/** cp1251 fallback when utf-8 turns to mojibake; strips BOM. */
function decodeText(bytes: Uint8Array): string {
  let text = new TextDecoder("utf-8").decode(bytes)
  if (text.includes("\uFFFD")) {
    text = new TextDecoder("windows-1251").decode(bytes)
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text
}

/** Каталог: ищем лист по шапке (наименование/товар/название), не по индексу. */
const CATALOG_HEADER = /(наименование|название|товар|номенклатур|name|product)/i

/**
 * Parse a catalog file (.xlsx/.xls/.csv/.tsv/.json) into validated
 * product rows. Throws Error with a user-facing message.
 */
export async function parseCatalogFile(file: File): Promise<CatalogProduct[]> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const lower = file.name.toLowerCase()
  // A zip starts with "PK" — some exports arrive with a mangled extension.
  const zipMagic = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b

  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || zipMagic) {
    const workbook = XLSX.read(bytes, { type: "array", cellDates: true })
    return extractProductsFromRows(sheetRowsFromWorkbook(workbook, CATALOG_HEADER))
  }

  if (lower.endsWith(".json")) {
    return jsonProducts(decodeText(bytes))
  }

  // csv/tsv/txt: SheetJS first, line-based fallback for headerless files.
  const asCp1251 = new TextDecoder("windows-1251").decode(bytes)
  const workbook = XLSX.read(asCp1251, { type: "string" })
  const rows = extractProductsFromRows(sheetRowsFromWorkbook(workbook, CATALOG_HEADER))
  if (rows.length > 0) return rows
  return csvProducts(decodeText(bytes))
}
