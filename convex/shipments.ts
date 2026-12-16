// Shipments: two-phase waybill flow —
// "in_transit" → "accepted" via one-button accept, or "cancelled" (return).
// Movements are append-only journal rows per shipment line.

import { ConvexError, v } from "convex/values"
import { mutation, query } from "./protected"
import type { Doc, Id } from "./_generated/dataModel"
import { appendMovement, mergeLotOnPoint } from "./lots"

const shipmentLineValidator = v.object({
  name: v.string(),
  barcode: v.string(),
  category: v.optional(v.string()),
  expiresAt: v.string(),
  qty: v.number(),
})

/**
 * Minimal pick: the client already verified picks against the draft —
 * facts (name/barcode/expiresAt) are re-read from the lot doc, so
 * stale client payloads cannot corrupt the shipment lines.
 */
const pickValidator = v.object({
  lotId: v.id("lots"),
  qty: v.number(),
})

function assertQty(qty: number) {
  if (!Number.isInteger(qty) || qty < 1) {
    throw new ConvexError(`bad qty: ${qty}`)
  }
}

export const listInTransit = query({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("shipments")
      .withIndex("by_status", (q) => q.eq("status", "in_transit"))
      .filter((q) => q.eq(q.field("toPointId"), args.pointId))
      .collect()
  },
})

export const listOutTransit = query({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("shipments")
      .withIndex("by_status", (q) => q.eq("status", "in_transit"))
      .filter((q) => q.eq(q.field("fromPointId"), args.pointId))
      .collect()
  },
})

export const sendShipment = mutation({
  args: {
    fromPointId: v.id("points"),
    toPointId: v.id("points"),
    picks: v.array(pickValidator),
    windowDays: v.number(),
    // Optional: older callers (waybill dialog) don't generate deviceId yet.
    deviceId: v.optional(v.string()),
    // Content hash of the parsed invoice (name+barcode+qty + route):
    // the same invoice cannot be sent twice.
    fileHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const deviceId = args.deviceId ?? "unknown"
    if (args.fromPointId === args.toPointId) {
      throw new ConvexError("fromPointId === toPointId")
    }
    const fromPoint = await ctx.db.get(args.fromPointId)
    const toPoint = await ctx.db.get(args.toPointId)
    if (!fromPoint || !toPoint) throw new ConvexError("point not found")

    if (args.fileHash) {
      const duplicate = await ctx.db
        .query("shipments")
        .withIndex("by_file_hash", (q) => q.eq("fileHash", args.fileHash))
        .first()
      if (duplicate) {
        throw new ConvexError("Эта накладная уже отправлена")
      }
    }

    if (!Number.isInteger(args.windowDays) || args.windowDays < 0) {
      throw new ConvexError("bad windowDays")
    }
    // Enforce the same expiry window the client drafts with (today = UTC):
    // a stale/malformed client cannot ship lots outside the window.
    const today = new Date().toISOString().slice(0, 10)
    const limitDate = new Date(`${today}T00:00:00Z`)
    limitDate.setUTCDate(limitDate.getUTCDate() + args.windowDays)
    const limit = limitDate.toISOString().slice(0, 10)

    // Aggregate per lot: the draft may split one lot across lines.
    const byLot = new Map<string, number>()
    for (const pick of args.picks) {
      assertQty(pick.qty)
      byLot.set(pick.lotId, (byLot.get(pick.lotId) ?? 0) + pick.qty)
    }

    const lines: { name: string; barcode: string; category: string; expiresAt: string; qty: number }[] = []
    for (const [lotId, total] of byLot) {
      const lot = (await ctx.db.get(lotId as Id<"lots">)) as Doc<"lots">
      if (!lot) throw new ConvexError(`lot not found: ${lotId}`)
      if (lot.pointId !== args.fromPointId) {
        throw new ConvexError(`lot ${lotId} is not on the source point`)
      }
      if (total > lot.qty) {
        throw new ConvexError(`qty ${total} exceeds lot qty ${lot.qty}`)
      }
      if (lot.expiresAt > limit) {
        throw new ConvexError(
          `lot ${lotId}: expires ${lot.expiresAt} is outside the ${args.windowDays}-day window (up to ${limit})`,
        )
      }
      if (total === lot.qty) {
        await ctx.db.delete(lot._id)
      } else {
        await ctx.db.patch(lot._id, { qty: lot.qty - total })
      }
      lines.push({
        name: lot.name,
        barcode: lot.barcode,
        category: lot.category ?? "",
        expiresAt: lot.expiresAt,
        qty: total,
      })
    }

    const now = Date.now()
    const shipmentId = await ctx.db.insert("shipments", {
      fromPointId: args.fromPointId,
      fromPointName: fromPoint.name,
      toPointId: args.toPointId,
      toPointName: toPoint.name,
      status: "in_transit",
      windowDays: args.windowDays,
      lines,
      ...(args.fileHash ? { fileHash: args.fileHash } : {}),
      createdAt: now,
    })

    for (const line of lines) {
      await appendMovement(ctx, {
        type: "ship",
        name: line.name,
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
        fromPointId: args.fromPointId,
        fromPointName: fromPoint.name,
        toPointId: args.toPointId,
        toPointName: toPoint.name,
        shipmentId,
        deviceId,
      })
    }

    return shipmentId
  },
})

export const acceptShipment = mutation({
  args: {
    shipmentId: v.id("shipments"),
    actual: v.array(shipmentLineValidator),
    deviceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const deviceId = args.deviceId ?? "unknown"
    const shipment = await ctx.db.get(args.shipmentId)
    if (!shipment) throw new ConvexError("shipment not found")
    if (shipment.status !== "in_transit") {
      throw new ConvexError(`shipment is ${shipment.status}`)
    }

    // Расхождения считаются по сумме (имя+штрихкод), а не по индексу:
    // клиент может splits одной строки накладной на две с разными сроками,
    // и тогда фактических строк больше, чем заявленных.
    const keyOf = (name: string, barcode: string) => `${name}\u0000${barcode}`
    const claimedByKey = new Map<
      string,
      { name: string; qty: number; expires: Set<string> }
    >()
    for (const claimed of shipment.lines) {
      const key = keyOf(claimed.name, claimed.barcode)
      const current = claimedByKey.get(key) ?? {
        name: claimed.name,
        qty: 0,
        expires: new Set<string>(),
      }
      current.qty += claimed.qty
      current.expires.add(claimed.expiresAt)
      claimedByKey.set(key, current)
    }
    const actualByKey = new Map<
      string,
      { qty: number; expires: Set<string> }
    >()
    for (const line of args.actual) {
      if (line.qty <= 0) continue
      const key = keyOf(line.name, line.barcode)
      const current = actualByKey.get(key) ?? {
        qty: 0,
        expires: new Set<string>(),
      }
      current.qty += line.qty
      current.expires.add(line.expiresAt)
      actualByKey.set(key, current)
    }

    const notes: string[] = []
    const reasonByIndex = new Map<number, string>()
    args.actual.forEach((line, i) => {
      if (line.qty <= 0) return
      const key = keyOf(line.name, line.barcode)
      const claimed = claimedByKey.get(key)
      const actual = actualByKey.get(key)
      const reasons: string[] = []
      if (actual && claimed && actual.qty !== claimed.qty) {
        reasons.push(
          `${line.name}: заявлено ${claimed.qty}, принято ${actual.qty}`,
        )
      }
      if (claimed && !claimed.expires.has(line.expiresAt)) {
        reasons.push(
          `${line.name}: срок до ${line.expiresAt} (заявлен ${[...claimed.expires].join(", ")})`,
        )
      }
      if (reasons.length > 0) {
        notes.push(...reasons)
        reasonByIndex.set(i, reasons.join("; "))
      }
    })

    // Fully refused claimed lines (accepted sum == 0) leave an explicit
    // trace in the shipment note — without it a «товар не принят» exit
    // is indistinguishable from «nobody looked at the line».
    for (const [key, claimed] of claimedByKey) {
      const actual = actualByKey.get(key)
      if (!actual || actual.qty <= 0) {
        notes.push(`${claimed.name}: не принят (заявлено ${claimed.qty})`)
      }
    }

    for (let i = 0; i < args.actual.length; i++) {
      const line = args.actual[i]
      if (!line || line.qty <= 0) continue
      await mergeLotOnPoint(ctx, {
        pointId: shipment.toPointId,
        name: line.name,
        category: line.category ?? "",
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
      })
      await appendMovement(ctx, {
        type: "accept",
        name: line.name,
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
        fromPointId: shipment.fromPointId,
        fromPointName: shipment.fromPointName,
        toPointId: shipment.toPointId,
        toPointName: shipment.toPointName,
        shipmentId: shipment._id,
        ...(reasonByIndex.get(i) ? { reason: reasonByIndex.get(i) } : {}),
        deviceId,
      })
    }

    const note = notes.length > 0 ? notes.join("; ") : undefined
    await ctx.db.patch(shipment._id, {
      status: "accepted",
      acceptedAt: Date.now(),
      ...(note ? { note } : {}),
    })
    return shipment._id
  },
})

export const cancelShipment = mutation({
  args: {
    shipmentId: v.id("shipments"),
    deviceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const deviceId = args.deviceId ?? "unknown"
    const shipment = await ctx.db.get(args.shipmentId)
    if (!shipment) throw new ConvexError("shipment not found")
    if (shipment.status !== "in_transit") {
      throw new ConvexError(`shipment is ${shipment.status}`)
    }

    for (const line of shipment.lines) {
      await mergeLotOnPoint(ctx, {
        pointId: shipment.fromPointId,
        name: line.name,
        category: line.category ?? "",
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
      })
      await appendMovement(ctx, {
        type: "return",
        name: line.name,
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
        fromPointId: shipment.toPointId,
        fromPointName: shipment.toPointName,
        toPointId: shipment.fromPointId,
        toPointName: shipment.fromPointName,
        shipmentId: shipment._id,
        deviceId,
      })
    }

    await ctx.db.patch(shipment._id, { status: "cancelled" })
    return shipment._id
  },
})
