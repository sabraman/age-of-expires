import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { api } from "../convex/_generated/api"
import { testServer } from "./server"

let server: Awaited<ReturnType<typeof testServer>>
beforeAll(async () => {
  server = await testServer()
  await server.init()
}, 15000)
afterAll(async () => server?.close())

function isoPlusDays(n: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

async function allMovements(t: typeof server.client) {
  const { page } = await t.query(api.journal.journalPage, {
    paginationOpts: { numItems: 100, cursor: null },
  })
  return page
}

describe("e2e перемещения", () => {
  test("приёмка → merge → ручное перемещение → накладная → приёмка → отмена → списание", async () => {
    const t = server.client
    const deviceId = "e2e-device"

    const a = await t.mutation(api.points.createPoint, { name: "Е2Е Северная" })
    const b = await t.mutation(api.points.createPoint, { name: "Е2Е Юг" })

    const fresh = isoPlusDays(10)
    const soon = isoPlusDays(5)

    // 1. Приёмка двух строк.
    await t.mutation(api.lots.receiveGoods, {
      pointId: a,
      deviceId,
      lines: [
        { name: "Молоко 3,2%", category: "", barcode: "6943498628070", madeAt: "", expiresAt: fresh, qty: 5 },
        { name: "Хлеб", category: "", barcode: "", madeAt: "", expiresAt: soon, qty: 3 },
      ],
    })
    let lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsA).toHaveLength(2)
    // Сортировка по сроку: сначала Хлеб.
    expect(lotsA[0]?.name).toBe("Хлеб")

    // 2. Повторная приёмка той же строки → merge (×N).
    await t.mutation(api.lots.receiveGoods, {
      pointId: a,
      deviceId,
      lines: [
        { name: "Молоко 3,2%", category: "", barcode: "6943498628070", madeAt: "", expiresAt: fresh, qty: 2 },
      ],
    })
    lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsA).toHaveLength(2)
    const milkA = lotsA.find((l) => l.name === "Молоко 3,2%")
    expect(milkA?.qty).toBe(7)

    // 3. Ручное перемещение части → split: у источника остаток, у приёмника новая партия.
    await t.mutation(api.lots.transferManual, { lotId: milkA!._id, toPointId: b, qty: 2, deviceId })
    lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsA.find((l) => l.name === "Молоко 3,2%")?.qty).toBe(5)
    const lotsB = await t.query(api.lots.listLotsByPoint, { pointId: b })
    expect(lotsB).toHaveLength(1)
    expect(lotsB[0]).toMatchObject({ name: "Молоко 3,2%", qty: 2, expiresAt: fresh })

    // Журнал: in ×3, ship ×1.
    let moves = await allMovements(t)
    expect(moves.filter((m) => m.type === "in")).toHaveLength(3)
    expect(moves.filter((m) => m.type === "ship" && !m.shipmentId)).toHaveLength(1)

    // 4. Окно сроков: партия за окном не уезжает.
    await t.mutation(api.lots.receiveGoods, {
      pointId: a,
      deviceId,
      lines: [
        { name: "Консервы", category: "", barcode: "", madeAt: "", expiresAt: isoPlusDays(100), qty: 4 },
      ],
    })
    lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    const canned = lotsA.find((l) => l.name === "Консервы")
    await expect(
      t.mutation(api.shipments.sendShipment, {
        fromPointId: a,
        toPointId: b,
        picks: [{ lotId: canned!._id, qty: 1 }],
        windowDays: 30,
        deviceId,
      }),
    ).rejects.toThrow()

    // 5. Отправка накладной: молоко 3 + хлеб 1.
    const breadA = lotsA.find((l) => l.name === "Хлеб")
    const shipmentId = await t.mutation(api.shipments.sendShipment, {
      fromPointId: a,
      toPointId: b,
      picks: [
        { lotId: milkA!._id, qty: 3 },
        { lotId: breadA!._id, qty: 1 },
      ],
      windowDays: 30,
      deviceId,
      fileHash: "inv-e2e-1",
    })
    expect(typeof shipmentId).toBe("string")

    // Дедуп: тот же fileHash — отказ.
    await expect(
      t.mutation(api.shipments.sendShipment, {
        fromPointId: a,
        toPointId: b,
        picks: [{ lotId: milkA!._id, qty: 1 }],
        windowDays: 30,
        deviceId,
        fileHash: "inv-e2e-1",
      }),
    ).rejects.toThrow("уже отправлена")

    // Остатки источника уменьшились.
    lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsA.find((l) => l.name === "Молоко 3,2%")?.qty).toBe(2)
    expect(lotsA.find((l) => l.name === "Хлеб")?.qty).toBe(2)

    // В пути на получателе.
    const inTransit = await t.query(api.shipments.listInTransit, { pointId: b })
    expect(inTransit).toHaveLength(1)
    expect(inTransit[0]?._id).toBe(shipmentId)

    // 6. Приёмка с расхождением: молока 2 из 3.
    await t.mutation(api.shipments.acceptShipment, {
      shipmentId,
      deviceId,
      actual: [
        { name: "Молоко 3,2%", barcode: "6943498628070", expiresAt: fresh, qty: 2 },
        { name: "Хлеб", barcode: "", expiresAt: soon, qty: 1 },
      ],
    })
    const done = await t.query(api.shipments.listInTransit, { pointId: b })
    expect(done).toHaveLength(0)

    // Молоко на B: было 2 + принято 2 = 4 (merge по ключу).
    const lotsBAfter = await t.query(api.lots.listLotsByPoint, { pointId: b })
    expect(lotsBAfter.find((l) => l.name === "Молоко 3,2%")?.qty).toBe(4)
    expect(lotsBAfter.find((l) => l.name === "Хлеб")?.qty).toBe(1)

    // Расхождение записано: accept молока с reason, shipment с note.
    moves = await allMovements(t)
    const milkAccept = moves.find((m) => m.type === "accept" && m.name === "Молоко 3,2%")
    expect(milkAccept?.reason).toMatch("заявлено 3, принято 2")

    // 7. Вторая накладная → отмена → возврат на источник.
    const breadLeft = (await t.query(api.lots.listLotsByPoint, { pointId: a })).find((l) => l.name === "Хлеб")
    const ship2 = await t.mutation(api.shipments.sendShipment, {
      fromPointId: a,
      toPointId: b,
      picks: [{ lotId: breadLeft!._id, qty: 1 }],
      windowDays: 30,
      deviceId,
      fileHash: "inv-e2e-2",
    })
    await t.mutation(api.shipments.cancelShipment, { shipmentId: ship2, deviceId })
    const lotsAAfterCancel = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsAAfterCancel.find((l) => l.name === "Хлеб")?.qty).toBe(2)
    moves = await allMovements(t)
    expect(moves.some((m) => m.type === "return" && m.shipmentId === ship2)).toBe(true)

    // 8. Списание всей партии → строка исчезла, движение writeoff.
    const milkLeft = lotsAAfterCancel.find((l) => l.name === "Молоко 3,2%")
    await t.mutation(api.lots.writeOffLot, { lotId: milkLeft!._id, qty: milkLeft!.qty, reason: "просрочка", deviceId })
    lotsA = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lotsA.some((l) => l.name === "Молоко 3,2%")).toBe(false)

    // 9. Удаление занятой точки — отказ; после зачистки — ок.
    await expect(t.mutation(api.points.deletePoint, { pointId: b })).rejects.toThrow("есть партии")
    for (const lot of await t.query(api.lots.listLotsByPoint, { pointId: b })) {
      await t.mutation(api.lots.writeOffLot, { lotId: lot._id, qty: lot.qty, reason: "e2e cleanup", deviceId })
    }
    await t.mutation(api.points.deletePoint, { pointId: b })
    const points: { _id: string }[] = await t.query(api.points.listPoints, {})
    expect(points.some((p) => p._id === b)).toBe(false)

    // Зачистка A: хлеб 2 + консервы 4.
    for (const lot of await t.query(api.lots.listLotsByPoint, { pointId: a })) {
      await t.mutation(api.lots.writeOffLot, { lotId: lot._id, qty: lot.qty, reason: "e2e cleanup", deviceId })
    }
    await t.mutation(api.points.deletePoint, { pointId: a })

    // 10. Журнал: все типы, порядок desc, deviceId на месте.
    moves = await allMovements(t)
    const types = new Set(moves.map((m) => m.type))
    for (const type of ["in", "ship", "accept", "return", "writeoff"]) {
      expect(types.has(type as (typeof moves)[number]["type"])).toBe(true)
    }
    for (let i = 1; i < moves.length; i++) {
      expect(moves[i - 1]!.at ?? 0).toBeGreaterThanOrEqual(moves[i]!.at ?? 0)
    }
    expect(moves.every((m) => m.deviceId === deviceId)).toBe(true)
  })

  test("editLot: правка без коллизии и merge при коллизии", async () => {
    const t = server.client
    const a = await t.mutation(api.points.createPoint, { name: "Е2Е Правки" })
    const fresh = isoPlusDays(10)
    await t.mutation(api.lots.receiveGoods, {
      pointId: a,
      deviceId: "e2e",
      lines: [
        { name: "Товар", category: "", barcode: "", madeAt: "", expiresAt: fresh, qty: 2 },
        { name: "Товар", category: "", barcode: "123", madeAt: "", expiresAt: fresh, qty: 3 },
      ],
    })
    let lots = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lots).toHaveLength(2)
    // Правка штрихкода в пустой → коллизия по ключу → merge.
    const noBarcode = lots.find((l) => l.barcode === "")
    await t.mutation(api.lots.editLot, { lotId: noBarcode!._id, patch: { barcode: "123" } })
    lots = await t.query(api.lots.listLotsByPoint, { pointId: a })
    expect(lots).toHaveLength(1)
    expect(lots[0]?.qty).toBe(5)
    // Зачистка.
    await t.mutation(api.lots.writeOffLot, { lotId: lots[0]!._id, qty: 5, reason: "e2e cleanup", deviceId: "e2e" })
    await t.mutation(api.points.deletePoint, { pointId: a })
  })
})
