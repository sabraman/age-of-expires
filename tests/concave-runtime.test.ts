import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { api } from "../convex/_generated/api"
import { testServer } from "./server"

let server: Awaited<ReturnType<typeof testServer>>
beforeAll(async () => {
  server = await testServer()
  await server.init()
}, 15000)
afterAll(async () => server?.close())

describe("Concave Node/SQLite runtime compatibility", () => {
  test("points, lots, Russian FTS5 search, shipments, and journal pagination", async () => {
    const { client } = server
    const p1 = await client.mutation(api.points.createPoint, { name: "Центральный" })
    const p2 = await client.mutation(api.points.createPoint, { name: "Филиал Юг" })
    const points = await client.query(api.points.listPoints, {})
    expect(points.length).toBe(2)

    // Per-point catalog import + Russian searchIndex (FTS5) + barcode/GTIN-14 lookup + isolation
    const imported = await client.mutation(api.products.importProductsRows, {
      pointId: p1,
      rows: [
        { name: "Молоко Простоквашино 3,2% 930мл", barcode: "4607025392408", category: "Молочка" },
        { name: "Чипсы PRINGLES коктейль с креветками 165 г", barcode: "5053990158034", category: "Чипсы" },
        { name: "Йогурт греческий 2%", barcode: "4600000000001 4600000000002", category: "Молочка" },
        { name: "Чипсы PRINGLES Habaneras 158 г", barcode: "038000284472", category: "Чипсы" },
        { name: "Напиток Arizona Fruit Punch", barcode: "0613008718763", category: "Напитки" },
      ],
    })
    expect(imported.added).toBe(5)
    expect(await client.query(api.products.countProducts, { pointId: p1 })).toBe(5)
    expect(await client.query(api.products.countProducts, { pointId: p2 })).toBe(0)

    const hits = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "молок" })
    expect(hits.length).toBeGreaterThanOrEqual(1)
    expect(hits[0].name).toContain("Молоко")

    // Exact EAN-13, GTIN-14 (with leading zero from DataMatrix), UPC-A 12<->13, and second space-separated barcode
    const eanHit = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "5053990158034" })
    expect(eanHit.length).toBe(1)
    expect(eanHit[0].name).toContain("PRINGLES")

    const gtinHit = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "05053990158034" })
    expect(gtinHit.length).toBe(1)
    expect(gtinHit[0].name).toContain("PRINGLES")

    const upc13To12 = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "0038000284472" })
    expect(upc13To12.length).toBe(1)
    expect(upc13To12[0].name).toContain("Habaneras")

    const upc12To13 = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "613008718763" })
    expect(upc12To13.length).toBe(1)
    expect(upc12To13[0].name).toContain("Arizona")

    const multiHit = await client.query(api.products.suggestProducts, { pointId: p1, prefix: "4600000000002" })
    expect(multiHit.length).toBe(1)
    expect(multiHit[0].name).toContain("Йогурт")

    // Paginated full catalog feed for client-side IndexedDB sync
    const catalogPage1 = await client.query(api.products.listCatalogPage, {
      pointId: p1,
      paginationOpts: { numItems: 3, cursor: null },
    })
    expect(catalogPage1.page.length).toBe(3)
    expect(catalogPage1.isDone).toBe(false)
    const catalogPage2 = await client.query(api.products.listCatalogPage, {
      pointId: p1,
      paginationOpts: { numItems: 3, cursor: catalogPage1.continueCursor },
    })
    expect(catalogPage1.page.length + catalogPage2.page.length).toBe(5)
    expect(catalogPage2.isDone).toBe(true)

    // Point 2 has its own isolated catalog (does not see point 1 products)
    const p2Hit = await client.query(api.products.suggestProducts, { pointId: p2, prefix: "5053990158034" })
    expect(p2Hit.length).toBe(0)

    const fuzzyHits = await client.query(api.products.suggestProductsFuzzy, { pointId: p1, prefix: "моллко" })
    expect(fuzzyHits.length).toBeGreaterThanOrEqual(1)

    // Receive lots + ship + outbound/inbound transit + accept + journal pagination
    const exp = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)
    await client.mutation(api.lots.receiveGoods, {
      pointId: p1,
      lines: [
        {
          name: "Молоко Простоквашино 3,2% 930мл",
          category: "Молочка",
          barcode: "4607025392408",
          madeAt: new Date().toISOString().slice(0, 10),
          expiresAt: exp,
          qty: 6,
        },
      ],
      deviceId: "test-device",
    })

    const lotsP1 = await client.query(api.lots.listLotsByPoint, { pointId: p1 })
    expect(lotsP1.length).toBe(1)
    expect(lotsP1[0].qty).toBe(6)

    const shipmentId = await client.mutation(api.shipments.sendShipment, {
      fromPointId: p1,
      toPointId: p2,
      picks: [{ lotId: lotsP1[0]._id, qty: 2 }],
      windowDays: 14,
      deviceId: "test-device",
    })

    const outTransit = await client.query(api.shipments.listOutTransit, { pointId: p1 })
    const inTransit = await client.query(api.shipments.listInTransit, { pointId: p2 })
    expect(outTransit.length).toBe(1)
    expect(inTransit.length).toBe(1)

    await client.mutation(api.shipments.acceptShipment, {
      shipmentId,
      actual: [
        {
          name: "Молоко Простоквашино 3,2% 930мл",
          barcode: "4607025392408",
          category: "Молочка",
          expiresAt: exp,
          qty: 2,
        },
      ],
      deviceId: "test-device",
    })

    const lotsP2 = await client.query(api.lots.listLotsByPoint, { pointId: p2 })
    expect(lotsP2.length).toBe(1)
    expect(lotsP2[0].qty).toBe(2)

    const page = await client.query(api.journal.journalPage, {
      paginationOpts: { numItems: 10, cursor: null },
    })
    expect(page.page.length).toBeGreaterThanOrEqual(3)

    // Auto-catalog learning + shared server shelf-life memory (inclusive -1 day)
    await client.mutation(api.lots.receiveGoods, {
      pointId: p1,
      lines: [
        {
          name: "Новинка Чипсы Тест 150г",
          category: "Снеки",
          barcode: "4699999888777",
          madeAt: "2025-11-07",
          expiresAt: "2027-02-06",
          qty: 3,
        },
      ],
      deviceId: "test-device",
    })
    const learned = await client.query(api.products.suggestProducts, {
      pointId: p1,
      prefix: "4699999888777",
    })
    expect(learned.length).toBe(1)
    expect(learned[0].name).toBe("Новинка Чипсы Тест 150г")
    expect(learned[0].shelfAmount).toBe(15)
    expect(learned[0].shelfUnit).toBe("m")
    expect(learned[0].shelfDayOffset).toBe(-1)

    // Shared digest settings (defaults to 3, persists clamped update)
    const initialDigest = await client.query(api.digest.getDigestSettings, {})
    expect(initialDigest.windowDays).toBe(3)
    await client.mutation(api.digest.updateDigestSettings, { windowDays: 5 })
    const updatedDigest = await client.query(api.digest.getDigestSettings, {})
    expect(updatedDigest.windowDays).toBe(5)
  })
})
