import { describe, expect, test } from "bun:test"
import { buildDraft, expiryWindowLimit, normalizeWaybillName } from "./waybill-match"

const TODAY = "2026-11-10"

const lot = (over: Partial<import("./waybill-match").LotInput> = {}) => ({
  id: "l1",
  name: "Молоко 3,2%",
  barcode: "4601234567890",
  expiresAt: "2026-11-20",
  qty: 10,
  ...over,
})

describe("normalizeWaybillName", () => {
  test("lowercase, ё→е, trim", () => {
    expect(normalizeWaybillName("  МОЛОКО ЁЛКА ")).toBe("молоко елка")
  })
  test("collapses inner whitespace, decimal comma equals dot", () => {
    expect(normalizeWaybillName("Молоко   3,2%")).toBe("молоко 3.2%")
  })
})

describe("expiryWindowLimit", () => {
  test("adds calendar days", () => {
    expect(expiryWindowLimit("2026-11-10", 30)).toBe("2026-12-10")
  })
  test("crosses month boundary", () => {
    expect(expiryWindowLimit("2026-01-31", 1)).toBe("2026-02-01")
  })
})

describe("buildDraft", () => {
  test("barcode match — ok, greedy by expiry", () => {
    const lots = [
      lot({ id: "b", expiresAt: "2026-11-25", qty: 5 }),
      lot({ id: "a", expiresAt: "2026-11-15", qty: 5 }),
    ]
    const draft = buildDraft(
      [{ nameRaw: "Что угодно", barcode: "4601234567890", qty: 7 }],
      lots,
      30,
      TODAY,
    )
    expect(draft).toHaveLength(1)
    expect(draft[0]?.status).toBe("ok")
    expect(draft[0]?.pickedQty).toBe(7)
    expect(draft[0]?.picks.map((p) => [p.lotId, p.qty])).toEqual([
      ["a", 5],
      ["b", 2],
    ])
  })

  test("strict barcode: different barcode with same name does not match", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", barcode: "9999999999999", qty: 3 }],
      [lot()],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("unmatched")
    expect(draft[0]?.pickedQty).toBe(0)
  })

  test("name match when waybill has no barcode (ё-insensitive)", () => {
    const draft = buildDraft(
      [{ nameRaw: "МЁД  натуральный", qty: 4 }],
      [lot({ name: "мед натуральный", barcode: "" })],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("ok")
    expect(draft[0]?.pickedQty).toBe(4)
  })

  test("partial when point stock is short", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", barcode: "4601234567890", qty: 15 }],
      [lot({ qty: 10 })],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("partial")
    expect(draft[0]?.pickedQty).toBe(10)
  })

  test("window excludes far-future lots", () => {
    const lots = [lot({ id: "soon", expiresAt: "2026-11-20", qty: 5 }), lot({ id: "far", expiresAt: "2027-06-01", qty: 100 })]
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", barcode: "4601234567890", qty: 50 }],
      lots,
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("partial")
    expect(draft[0]?.pickedQty).toBe(5)
    expect(draft[0]?.picks.map((p) => p.lotId)).toEqual(["soon"])
  })

  test("window boundary is inclusive", () => {
    const limit = expiryWindowLimit(TODAY, 30) // 2026-12-10
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", qty: 2 }],
      [lot({ expiresAt: limit, qty: 2 })],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("ok")
  })

  test("quantity is not double-counted across lines", () => {
    const draft = buildDraft(
      [
        { nameRaw: "Молоко 3,2%", qty: 8 },
        { nameRaw: "МОЛОКО 3,2%", qty: 8 },
      ],
      [lot({ qty: 10 })],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("ok")
    expect(draft[1]?.status).toBe("partial")
    expect(draft[1]?.pickedQty).toBe(2)
  })

  test("unmatched when nothing matches", () => {
    const draft = buildDraft([{ nameRaw: "Нет такого", qty: 1 }], [lot()], 30, TODAY)
    expect(draft[0]?.status).toBe("unmatched")
    expect(draft[0]?.picks).toEqual([])
  })

  test("zero qty line is unmatched", () => {
    const draft = buildDraft([{ nameRaw: "Молоко 3,2%", qty: 0 }], [lot()], 30, TODAY)
    expect(draft[0]?.status).toBe("unmatched")
  })

  test("empty lots → unmatched", () => {
    const draft = buildDraft([{ nameRaw: "Молоко", qty: 5 }], [], 30, TODAY)
    expect(draft[0]?.status).toBe("unmatched")
  })

  test("accepts Convex _id on lots", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", qty: 3 }],
      [{ _id: "convex-id", name: "Молоко 3,2%", barcode: "", expiresAt: "2026-11-20", qty: 3 }],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("ok")
    expect(draft[0]?.picks[0]?.lotId).toBe("convex-id")
  })

  test("lots without any id are ignored", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", qty: 3 }],
      [{ name: "Молоко 3,2%", barcode: "", expiresAt: "2026-11-20", qty: 3 }],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("unmatched")
  })

  test("unrelated lots are ignored", () => {
    const draft = buildDraft(
      [{ nameRaw: "Молоко 3,2%", qty: 1 }],
      [lot({ id: "x", name: "Творог", barcode: "111" })],
      30,
      TODAY,
    )
    expect(draft[0]?.status).toBe("unmatched")
  })
})
