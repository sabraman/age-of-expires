// Выбор листа в много-листовом XLSX по шапке, а не по индексу:
// экспорты СБиС/Saby иногда кладут сводный лист первым.
import * as XLSX from "xlsx-js-style"

function firstRowText(rows: unknown[][]): string {
  const first = rows[0] ?? []
  return first
    .map((cell) =>
      cell === undefined || cell === null ? "" : String(cell).toLowerCase(),
    )
    .join(" ")
}

/**
 * Вернуть строки первого листа, в шапке которого есть keyword;
 * если такого нет — строки первого листа (старое поведение).
 */
export function sheetRowsFromWorkbook(
  workbook: XLSX.WorkBook,
  keyword: RegExp,
): unknown[][] {
  let fallback: unknown[][] | null = null
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]
    if (!sheet) continue
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })
    if (fallback === null) fallback = rows
    if (keyword.test(firstRowText(rows))) return rows
  }
  return fallback ?? []
}
