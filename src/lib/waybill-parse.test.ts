import { describe, expect, test } from "bun:test"
import * as XLSX from "xlsx-js-style"
import { parseWaybillBytes, parseWaybillQtyDetailed } from "./waybill-parse"
import { buildDraft } from "./waybill-match"
import { parseGs1DataMatrix, looksLikeBarcode } from "./products"

function xlsxBuffer(header: string[], row: unknown[][]): Uint8Array {
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([header, ...row])
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1")
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))
}

describe("waybill parse — SBIS header", () => {
  test("Номенклатура auto-detects", async () => {
    const bytes = xlsxBuffer(
      ["Номенклатура", "Штрих-код", "Количество"],
      [["Молоко 3,2%", "4601234567890", 5]],
    )
    const result = await parseWaybillBytes(bytes)
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]?.nameRaw).toBe("Молоко 3,2%")
    expect(result.lines[0]?.barcode).toBe("4601234567890")
    expect(result.lines[0]?.qty).toBe(5)
  })

  test("garbage qty is uncertain", async () => {
    const bytes = xlsxBuffer(["Товар", "Кол-во"], [["Пусто", "мусор"]])
    const result = await parseWaybillBytes(bytes)
    expect(result.lines[0]?.qty).toBe(1)
    expect(result.lines[0]?.qtyUncertain).toBe(true)
  })

  test("parseWaybillQtyDetailed", () => {
    expect(parseWaybillQtyDetailed("1 000")).toEqual({ qty: 1000, uncertain: false })
    expect(parseWaybillQtyDetailed("")).toEqual({ qty: 1, uncertain: true })
    expect(parseWaybillQtyDetailed(undefined)).toEqual({ qty: 1, uncertain: true })
    expect(parseWaybillQtyDetailed(3.7)).toEqual({ qty: 4, uncertain: false })
  })
})

describe("draft — token fallback + excludedQty", () => {
  const TODAY = "2026-11-10"

  test("token-subset name fallback", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2% 1л", qty: 2 }],
      [{ id: "a", name: "Молоко 3,2%", barcode: "", expiresAt: "2026-11-20", qty: 5 }],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("ok")
    expect(draft[0]?.pickedQty).toBe(2)
  })

  test("excludedQty counts out-of-window lots", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", qty: 7 }],
      [
        { id: "a", name: "Молоко 3,2%", barcode: "", expiresAt: "2026-11-15", qty: 5 },
        { id: "b", name: "Молоко 3,2%", barcode: "", expiresAt: "2027-06-01", qty: 100 },
      ],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("partial")
    expect(draft[0]?.excludedQty).toBe(100)
  })
})

describe("gs1 — symbology prefix", () => {
  test("]d2 prefix parses", () => {
    const code = "]d2" + "01" + "04601234567890" + "17" + "261231"
    const result = parseGs1DataMatrix(code)
    expect(result?.barcode).toBe("4601234567890")
    expect(result?.expiresAt).toBe("2026-12-31")
  })

  test("]d2 looks like barcode", () => {
    expect(looksLikeBarcode("]d201046012345678904")).toBe(true)
  })
})
