import { beforeEach, describe, expect, test } from "bun:test"
import {
  patchCachedLots,
  readCachedLots,
  readCachedPoints,
  rememberCatalogProducts,
  searchCachedCatalog,
  writeCachedLots,
  writeCachedPoints,
} from "../src/lib/offline-cache"
import {
  clearOfflineQueue,
  enqueueOfflineOp,
  flushOfflineQueue,
  readOfflineQueue,
} from "../src/lib/offline-queue"
import { parsePointQrUrl } from "../src/lib/store"
import { addShelfLife, parseAnyDateToISO } from "../src/lib/dates"
import {
  getRememberedShelfLife,
  inferShelfLife,
  rememberShelfLife,
  resetShelfLifeMemoryCache,
  seedShelfLifeFromEntries,
} from "../src/lib/shelf-life-memory"
import { matchCatalogByBarcode } from "../src/lib/products"
import {
  clearCatalogMemoryIndexes,
  lookupBarcodeInstant,
  searchCatalogInstant,
  setCatalogIndexForPoint,
  upsertCatalogIndexItem,
} from "../src/lib/catalog-index"
import {
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  updateAppSettings,
} from "../src/lib/settings"
import {
  clearCrptCache,
  crptTimestampToISO,
  lookupCrptBarcode,
  lookupCrptDataMatrix,
  parseCrptV1Response,
  parseCrptV2Response,
} from "../src/lib/crpt"

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
}

beforeEach(() => {
  const storage = new MemoryStorage()
  ;(globalThis as unknown as { window: { localStorage: Storage } }).window = {
    localStorage: storage,
  }
  resetShelfLifeMemoryCache()
  clearCatalogMemoryIndexes()
  clearOfflineQueue()
  clearCrptCache()
})

describe("offline-cache", () => {
  test("stores and retrieves points and lots snapshots", () => {
    writeCachedPoints([{ _id: "p1", name: "Центр", createdAt: 1 }])
    expect(readCachedPoints()).toEqual([{ _id: "p1", name: "Центр", createdAt: 1 }])

    writeCachedLots("p1", [
      {
        id: "l1",
        pointId: "p1",
        name: "Молоко",
        category: "Молочка",
        madeAt: "2026-12-01",
        expiresAt: "2026-12-10",
        barcode: "4601",
        createdAt: 1,
        qty: 3,
      },
    ])
    patchCachedLots("p1", (prev) =>
      prev.map((lot) => (lot.id === "l1" ? { ...lot, qty: lot.qty - 1 } : lot)),
    )
    expect(readCachedLots("p1")?.[0]?.qty).toBe(2)
  })

  test("offline catalog search is scoped per point and matches Russian text + barcodes", () => {
    rememberCatalogProducts("p1", [
      { name: "Сырок творожный варёная сгущёнка", barcode: "4607025392408", category: "Молочка" },
      { name: "Кефир 2,5%", barcode: "4601234567890", category: "Молочка" },
    ])
    expect(searchCachedCatalog("p1", "вареная")[0]?.name).toContain("Сырок")
    expect(searchCachedCatalog("p1", "4601234")[0]?.name).toBe("Кефир 2,5%")
    expect(searchCachedCatalog("p2", "вареная")).toEqual([])
  })
})

describe("offline-queue", () => {
  test("flushes FIFO, stops on network error, and drops permanent server errors", async () => {
    enqueueOfflineOp(
      {
        kind: "writeOffLot",
        pointId: "p1",
        lotId: "l1",
        qty: 1,
        reason: "списание",
        deviceId: "d1",
      },
      "Списать 1",
    )
    enqueueOfflineOp(
      {
        kind: "writeOffLot",
        pointId: "p1",
        lotId: "l-missing",
        qty: 1,
        reason: "списание",
        deviceId: "d1",
      },
      "Списать удалённую",
    )
    enqueueOfflineOp(
      {
        kind: "writeOffLot",
        pointId: "p1",
        lotId: "l2",
        qty: 2,
        reason: "списание",
        deviceId: "d1",
      },
      "Списать 2",
    )

    const seen: string[] = []
    const res1 = await flushOfflineQueue(async (op) => {
      if (op.kind !== "writeOffLot") return
      seen.push(op.lotId)
      if (op.lotId === "l-missing") throw new Error("lot not found")
      if (op.lotId === "l2") throw new Error("Failed to fetch: network error")
    })

    expect(seen).toEqual(["l1", "l-missing", "l2"])
    expect(res1.synced).toBe(1)
    expect(res1.dropped.length).toBe(1)
    expect(res1.remaining).toBe(1)
    expect(readOfflineQueue()[0]?.label).toBe("Списать 2")

    const paused = await flushOfflineQueue(async () => { throw new Error("Требуется вход") })
    expect(paused.remaining).toBe(1)
    expect(paused.dropped).toEqual([])

    // Resume after the network and session are restored.
    const res2 = await flushOfflineQueue(async () => {})
    expect(res2.synced).toBe(1)
    expect(res2.remaining).toBe(0)
  })
})

describe("parsePointQrUrl", () => {
  test("extracts pointId from same-origin /scan and / URLs and ignores barcodes", () => {
    Object.assign(window, { location: { origin: "https://inventory.example" } })
    expect(parsePointQrUrl("https://inventory.example/scan?point=pt_123")).toBe("pt_123")
    expect(parsePointQrUrl("https://inventory.example/?point=mt8p5wrh")).toBe("mt8p5wrh")
    expect(parsePointQrUrl("/scan?point=abc")).toBe("abc")
    expect(parsePointQrUrl("//other.example/?point=evil")).toBeNull()
    expect(parsePointQrUrl("5053990158034")).toBeNull()
    expect(parsePointQrUrl("https://example.com/?point=evil")).toBeNull()
  })
})

describe("shelf-life memory with inclusive (-1d) dayOffset", () => {
  test("preserves inclusive (-1 day) shelf life like 07.11.2025 -> 06.02.2027", () => {
    const inferred = inferShelfLife("2025-11-07", "2027-02-06")
    expect(inferred).toEqual({ amount: 15, unit: "m", dayOffset: -1 })
    expect(
      addShelfLife("2025-11-07", inferred!.amount, inferred!.unit, inferred!.dayOffset),
    ).toBe("2027-02-06")
    expect(
      addShelfLife("2026-06-25", inferred!.amount, inferred!.unit, inferred!.dayOffset),
    ).toBe("2027-09-24")
  })

  test("preserves 1st-of-month rollover inclusive expiry (01.11.2025 -> 31.10.2026)", () => {
    const inferred = inferShelfLife("2025-11-01", "2026-10-31")
    expect(inferred).toEqual({ amount: 1, unit: "y", dayOffset: -1 })
    expect(
      addShelfLife("2025-11-01", inferred!.amount, inferred!.unit, inferred!.dayOffset),
    ).toBe("2026-10-31")
  })

  test("preserves exact anniversary expiry (07.07.2025 -> 07.01.2027)", () => {
    const inferred = inferShelfLife("2025-07-07", "2027-01-07")
    expect(inferred).toEqual({ amount: 18, unit: "m", dayOffset: 0 })
    expect(
      addShelfLife("2025-07-07", inferred!.amount, inferred!.unit, inferred!.dayOffset),
    ).toBe("2027-01-07")
  })

  test("seeds v2 memory from existing lots without overwriting newer manual memory", () => {
    seedShelfLifeFromEntries([
      {
        id: "1",
        name: "Чипсы PRINGLES Original 165 г",
        category: "Чипсы",
        barcode: "5053990101573",
        madeAt: "2025-11-07",
        expiresAt: "2027-02-06",
        createdAt: 100,
      },
    ])
    const remembered = getRememberedShelfLife({ barcode: "5053990101573" })
    expect(remembered?.amount).toBe(15)
    expect(remembered?.unit).toBe("m")
    expect(remembered?.dayOffset).toBe(-1)

    rememberShelfLife({
      barcode: "5053990101573",
      name: "Чипсы PRINGLES Original 165 г",
      amount: 12,
      unit: "m",
      dayOffset: 0,
    })
    // Re-seeding must not clobber explicit manual update
    seedShelfLifeFromEntries([
      {
        id: "1",
        name: "Чипсы PRINGLES Original 165 г",
        category: "Чипсы",
        barcode: "5053990101573",
        madeAt: "2025-11-07",
        expiresAt: "2027-02-06",
        createdAt: 100,
      },
    ])
    expect(getRememberedShelfLife({ barcode: "5053990101573" })?.amount).toBe(12)
  })
})

describe("matchCatalogByBarcode", () => {
  const sample = [
    { name: "Pringles Habaneras", barcode: "038000284472", category: "Чипсы" },
    { name: "Arizona Fruit Punch", barcode: "0613008718763", category: "Напитки" },
    { name: "Samyang Cup", barcode: "2000000037127 8801073102743", category: "Лапша" },
  ]

  test("matches 12-digit UPC-A against 13-digit EAN-13 with leading zero and vice versa", () => {
    expect(matchCatalogByBarcode(sample, "0038000284472")?.name).toBe("Pringles Habaneras")
    expect(matchCatalogByBarcode(sample, "613008718763")?.name).toBe("Arizona Fruit Punch")
    expect(matchCatalogByBarcode(sample, "08801073102743")?.name).toBe("Samyang Cup")
  })

  test("never falls back to an unrelated product when barcode does not match", () => {
    expect(matchCatalogByBarcode(sample, "9999999999999")).toBeNull()
    expect(matchCatalogByBarcode(sample, "38000284")).toBeNull()
  })
})

describe("catalog-index instant RAM lookup", () => {
  test("resolves single, multi-barcode, and UPC-A/EAN-13/GTIN-14 variants in 0ms", () => {
    setCatalogIndexForPoint("pt1", [
      { name: "Pringles Habaneras 158г", barcode: "038000284472", category: "Чипсы" },
      { name: "Лапша Samyang Cup 65г", barcode: "2000000037127 8801073102743", category: "Лапша" },
      { name: "Напиток Arizona Fruit Punch", barcode: "0613008718763", category: "Напитки" },
    ])

    expect(lookupBarcodeInstant("pt1", "038000284472")?.name).toBe("Pringles Habaneras 158г")
    expect(lookupBarcodeInstant("pt1", "0038000284472")?.name).toBe("Pringles Habaneras 158г")
    expect(lookupBarcodeInstant("pt1", "08801073102743")?.name).toBe("Лапша Samyang Cup 65г")
    expect(lookupBarcodeInstant("pt1", "613008718763")?.name).toBe("Напиток Arizona Fruit Punch")
    expect(lookupBarcodeInstant("pt1", "9999999999999")).toBeNull()
    expect(lookupBarcodeInstant("pt2", "038000284472")).toBeNull()

    const textHits = searchCatalogInstant("pt1", "лапша samyang")
    expect(textHits?.length).toBe(1)
    expect(textHits?.[0]?.name).toContain("Samyang")

    // Optimistic upsert adds newly scanned unknown barcode + shelf life immediately
    upsertCatalogIndexItem("pt1", {
      name: "Новый Батончик",
      barcode: "4609999111222",
      category: "Сладости",
      shelfAmount: 6,
      shelfUnit: "m",
      shelfDayOffset: -1,
    })
    const added = lookupBarcodeInstant("pt1", "4609999111222")
    expect(added?.name).toBe("Новый Батончик")
    expect(added?.shelfAmount).toBe(6)
    expect(added?.shelfDayOffset).toBe(-1)
  })
})

describe("app settings", () => {
  test("defaults to auto-focus on madeAt and inclusive (-1d) expiry and persists updates", () => {
    expect(getAppSettings()).toEqual(DEFAULT_APP_SETTINGS)
    expect(getAppSettings().scanAutoFocus).toBe("madeAt")
    expect(getAppSettings().defaultInclusiveExpiry).toBe(true)

    updateAppSettings({ scanAutoFocus: "expiresAt", scanSound: false })
    expect(getAppSettings().scanAutoFocus).toBe("expiresAt")
    expect(getAppSettings().scanSound).toBe(false)
    expect(getAppSettings().defaultInclusiveExpiry).toBe(true)
  })
})

describe("parseAnyDateToISO month+year formats", () => {
  test("parses MM.YYYY, MM-YYYY, MM. YYYY, MMYYYY and YYYY-MM to last day of month", () => {
    expect(parseAnyDateToISO("06.2028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06-2028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06/2028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06 2028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06. 2028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06. 2028.")).toBe("2028-06-30")
    expect(parseAnyDateToISO("062028")).toBe("2028-06-30")
    expect(parseAnyDateToISO("2028-06")).toBe("2028-06-30")
    expect(parseAnyDateToISO("2028.06")).toBe("2028-06-30")
    expect(parseAnyDateToISO("202806")).toBe("2028-06-30")
    expect(parseAnyDateToISO("06.28")).toBe("2028-06-30")

    // Exact month lengths including leap vs non-leap February
    expect(parseAnyDateToISO("02.2028")).toBe("2028-02-29")
    expect(parseAnyDateToISO("02.2027")).toBe("2027-02-28")
    expect(parseAnyDateToISO("07.2028")).toBe("2028-07-31")
    expect(parseAnyDateToISO("12-2028")).toBe("2028-12-31")

    // Rejects invalid months and still parses DDMMYY / DD.MM.YYYY
    expect(parseAnyDateToISO("13.2028")).toBeNull()
    expect(parseAnyDateToISO("00.2028")).toBeNull()
    expect(parseAnyDateToISO("06.12.2028")).toBe("2028-12-06")
    expect(parseAnyDateToISO("061228")).toBe("2028-12-06")
  })
})

describe("CRPT mobile API client & parsers", () => {
  test("converts CRPT UTC/MSK midnight timestamps and parses v2/v1 responses", () => {
    // 1772928000000 = 2026-03-08T00:00:00Z, 1812412800000 = 2027-06-08T00:00:00Z
    expect(crptTimestampToISO(1772928000000)).toBe("2026-03-08")
    expect(crptTimestampToISO(1812412800000)).toBe("2027-06-08")
    expect(crptTimestampToISO(null)).toBeUndefined()

    const v2 = parseCrptV2Response({
      codeFounded: true,
      productName: "ЧИПСЫ ПРИНГЛС КОКТЕЙЛЬ ИЗ КРЕВЕТОК 165г",
      producedDate: 1772928000000,
      expireDate: 1812412800000,
      isBlocked: false,
      statusV2: "ok",
    })
    expect(v2).toEqual({
      found: true,
      productName: "ЧИПСЫ ПРИНГЛС КОКТЕЙЛЬ ИЗ КРЕВЕТОК 165г",
      madeAt: "2026-03-08",
      expiresAt: "2027-06-08",
      isBlocked: false,
      status: "ok",
    })

    const v1 = parseCrptV1Response({
      codeFounded: true,
      productName: 'ЧИПСЫ КАРТОФЕЛЬНЫЕ "PRINGLES" 165 г',
      catalogData: [{ categories: [{ cat_name: "Обжаренные продукты" }] }],
    })
    expect(v1).toEqual({
      found: true,
      productName: 'ЧИПСЫ КАРТОФЕЛЬНЫЕ "PRINGLES" 165 г',
      category: "Обжаренные продукты",
    })
  })

  test("falls back silently (returns null) when CRPT returns 403/451 or network error", async () => {
    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () =>
        new Response("Forbidden", { status: 403 })) as unknown as typeof fetch
      expect(await lookupCrptDataMatrix("0105053990158034215q:H;9jV>7whU\u001d93EcBb")).toBeNull()
      expect(await lookupCrptBarcode("5053990158034")).toBeNull()

      globalThis.fetch = (async () => {
        throw new Error("Network down")
      }) as unknown as typeof fetch
      expect(await lookupCrptDataMatrix("0105053990158034215q:H;9jV>7whU\u001d93EcBb")).toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
