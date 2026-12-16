// Lots: партии на точках — единственный источник правды об остатках.
// mergeLotOnPoint и appendMovement — общие для shipments.ts и mutations.

import { ConvexError, v } from "convex/values"
import { mutation, query } from "./protected"
import type { GenericMutationCtx } from "convex/server"
import type { DataModel } from "./_generated/dataModel"
import type { GenericId as Id } from "convex/values"

// --- helpers (shared with shipments.ts) ------------------------------------

export type MutationCtx = GenericMutationCtx<DataModel>

export type MovementType = "in" | "ship" | "accept" | "return" | "writeoff"

export interface AppendMovementArgs {
  type: MovementType
  name: string
  barcode: string
  expiresAt: string
  qty: number
  fromPointId?: Id<"points">
  fromPointName?: string
  toPointId?: Id<"points">
  toPointName?: string
  shipmentId?: Id<"shipments">
  reason?: string
  deviceId: string
}

export async function appendMovement(ctx: MutationCtx, args: AppendMovementArgs) {
  await ctx.db.insert("movements", {
    type: args.type,
    name: args.name,
    barcode: args.barcode,
    expiresAt: args.expiresAt,
    qty: args.qty,
    ...(args.fromPointId ? { fromPointId: args.fromPointId } : {}),
    ...(args.fromPointName ? { fromPointName: args.fromPointName } : {}),
    ...(args.toPointId ? { toPointId: args.toPointId } : {}),
    ...(args.toPointName ? { toPointName: args.toPointName } : {}),
    ...(args.shipmentId ? { shipmentId: args.shipmentId } : {}),
    ...(args.reason ? { reason: args.reason } : {}),
    deviceId: args.deviceId,
    at: Date.now(),
  })
}

export interface MergeLotArgs {
  pointId: Id<"points">
  name: string
  category: string
  barcode: string
  madeAt?: string
  expiresAt: string
  qty: number
}

/** Find a lot with the same (name, barcode, expiresAt) on the point and top up, or create one. */
export async function mergeLotOnPoint(ctx: MutationCtx, args: MergeLotArgs) {
  const candidates = await ctx.db
    .query("lots")
    .withIndex("by_point_expires", (q) => q.eq("pointId", args.pointId))
    .filter((q) =>
      q.and(
        q.eq(q.field("name"), args.name),
        q.eq(q.field("barcode"), args.barcode),
        q.eq(q.field("expiresAt"), args.expiresAt),
      ),
    )
    .collect()
  const existing = candidates[0] ?? null
  if (existing) {
    await ctx.db.patch(existing._id, { qty: existing.qty + args.qty, updatedAt: Date.now() })
    return existing._id
  }
  return await ctx.db.insert("lots", {
    pointId: args.pointId,
    name: args.name,
    category: args.category,
    barcode: args.barcode,
    ...(args.madeAt ? { madeAt: args.madeAt } : {}),
    expiresAt: args.expiresAt,
    qty: args.qty,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })
}

function assertQty(qty: number) {
  if (!Number.isInteger(qty) || qty < 1) {
    throw new ConvexError(`bad qty: ${qty}`)
  }
}

function nameKey(name: string): string {
  return name
    .trim()
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/,/g, ".")
    .replace(/\s+/g, " ")
}

function barcodeVariants(code: string): string[] {
  const clean = code.trim()
  if (!clean) return []
  const variants = new Set<string>([clean])
  if (/^\d+$/.test(clean)) {
    if (clean.length === 14 && clean.startsWith("0")) {
      const ean13 = clean.slice(1)
      variants.add(ean13)
      if (ean13.startsWith("0")) variants.add(ean13.slice(1))
    } else if (clean.length === 13) {
      variants.add(`0${clean}`)
      if (clean.startsWith("0")) variants.add(clean.slice(1))
    } else if (clean.length === 12) {
      variants.add(`0${clean}`)
      variants.add(`00${clean}`)
    }
  }
  return Array.from(variants)
}

function mergeCodes(existing: string, extra: string): string {
  if (!extra) return existing
  const codes = existing ? existing.split(" ").filter(Boolean) : []
  for (const code of extra.split(" ")) {
    if (!code || codes.includes(code)) continue
    codes.push(code)
    if (codes.length >= 8) break
  }
  return codes.join(" ")
}

function addMonthsIso(iso: string, months: number, dayOffset: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  const target = new Date(Date.UTC(y, m - 1, 1))
  target.setUTCMonth(target.getUTCMonth() + months)
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate()
  target.setUTCDate(Math.min(d, lastDay))
  if (dayOffset !== 0) target.setUTCDate(target.getUTCDate() + dayOffset)
  const yy = target.getUTCFullYear()
  const mm = String(target.getUTCMonth() + 1).padStart(2, "0")
  const dd = String(target.getUTCDate()).padStart(2, "0")
  return `${yy}-${mm}-${dd}`
}

function inferShelfLifeServer(
  madeAt?: string,
  expiresAt?: string,
): { shelfAmount: number; shelfUnit: "d" | "m" | "y"; shelfDayOffset: number } | null {
  if (!madeAt || !expiresAt) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(madeAt) || !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    return null
  }
  const [y1, m1, d1] = madeAt.split("-").map(Number)
  const [y2, m2, d2] = expiresAt.split("-").map(Number)
  const t1 = Date.UTC(y1, m1 - 1, d1)
  const t2 = Date.UTC(y2, m2 - 1, d2)
  const days = Math.round((t2 - t1) / 86_400_000)
  if (days <= 0) return null

  const monthDiff = (y2 - y1) * 12 + (m2 - m1)
  for (const months of [monthDiff, monthDiff + 1].filter((m) => m > 0)) {
    for (const dayOffset of [0, -1, 1] as const) {
      if (addMonthsIso(madeAt, months, dayOffset) === expiresAt) {
        return months % 12 === 0
          ? { shelfAmount: months / 12, shelfUnit: "y", shelfDayOffset: dayOffset }
          : { shelfAmount: months, shelfUnit: "m", shelfDayOffset: dayOffset }
      }
    }
  }

  return { shelfAmount: days, shelfUnit: "d", shelfDayOffset: 0 }
}

/**
 * Auto-learn unknown barcodes into the point's catalog AND persist shared
 * server-side shelf-life memory (amount, unit, dayOffset) on the product record.
 */
async function upsertProductForPoint(
  ctx: MutationCtx,
  pointId: Id<"points">,
  row: {
    name: string
    barcode: string
    category: string
    madeAt?: string
    expiresAt?: string
  },
) {
  const cleanName = row.name.trim().replace(/\s+/g, " ")
  const cleanBarcode = row.barcode.trim().replace(/[,;]+/g, " ").replace(/\s+/g, " ")
  const cleanCategory = row.category.trim().replace(/\s+/g, " ")
  if (!cleanName) return

  const shelf = inferShelfLifeServer(row.madeAt, row.expiresAt)

  let found = null
  if (cleanBarcode) {
    const firstCode = cleanBarcode.split(" ")[0] ?? ""
    const variants = barcodeVariants(firstCode)
    const variantSet = new Set(variants)

    for (const code of variants) {
      const exact = await ctx.db
        .query("products")
        .withIndex("by_point_barcode", (q) =>
          q.eq("pointId", pointId).eq("barcode", code),
        )
        .first()
      if (exact) {
        found = exact
        break
      }
    }

    if (!found) {
      for (const code of variants) {
        const fts = await ctx.db
          .query("products")
          .withSearchIndex("search_barcode", (q) =>
            q.search("barcode", code).eq("pointId", pointId),
          )
          .take(15)
        const hit = fts.find((p) =>
          p.barcode.split(" ").some((t) => variantSet.has(t)),
        )
        if (hit) {
          found = hit
          break
        }
      }
    }
  }

  if (!found) {
    const key = nameKey(cleanName)
    const byName = await ctx.db
      .query("products")
      .withSearchIndex("search_name", (q) =>
        q.search("name", cleanName).eq("pointId", pointId),
      )
      .take(15)
    found = byName.find((p) => nameKey(p.name) === key) ?? null
  }

  if (found) {
    const patch: {
      name?: string
      category?: string
      barcode?: string
      shelfAmount?: number
      shelfUnit?: "d" | "m" | "y"
      shelfDayOffset?: number
    } = {}
    if (!found.name && cleanName) patch.name = cleanName
    if (!found.category && cleanCategory) patch.category = cleanCategory
    if (cleanBarcode) {
      const merged = mergeCodes(found.barcode, cleanBarcode)
      if (merged !== found.barcode) patch.barcode = merged
    }
    if (shelf) {
      if (
        found.shelfAmount !== shelf.shelfAmount ||
        found.shelfUnit !== shelf.shelfUnit ||
        (found.shelfDayOffset ?? 0) !== shelf.shelfDayOffset
      ) {
        patch.shelfAmount = shelf.shelfAmount
        patch.shelfUnit = shelf.shelfUnit
        patch.shelfDayOffset = shelf.shelfDayOffset
      }
    }
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(found._id, patch)
    }
    return
  }

  await ctx.db.insert("products", {
    pointId,
    name: cleanName,
    barcode: cleanBarcode,
    category: cleanCategory,
    ...(shelf ? shelf : {}),
  })
}

// --- queries ---------------------------------------------------------------

export const listLotsByPoint = query({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("lots")
      .withIndex("by_point_expires", (q) => q.eq("pointId", args.pointId))
      .order("asc")
      .collect()
  },
})

// --- mutations ---------------------------------------------------------------

const receiveLine = v.object({
  name: v.string(),
  category: v.string(),
  barcode: v.string(),
  madeAt: v.string(),
  expiresAt: v.string(),
  qty: v.number(),
})

export const receiveGoods = mutation({
  args: {
    pointId: v.id("points"),
    lines: v.array(receiveLine),
    deviceId: v.string(),
  },
  handler: async (ctx, args) => {
    const point = await ctx.db.get(args.pointId)
    if (!point) throw new ConvexError("point not found")
    for (const line of args.lines) {
      assertQty(line.qty)
      if (!line.name) throw new ConvexError("empty name")
      if (!line.expiresAt) throw new ConvexError(`no expiresAt for ${line.name}`)
      await mergeLotOnPoint(ctx, {
        pointId: args.pointId,
        name: line.name,
        category: line.category,
        barcode: line.barcode,
        ...(line.madeAt ? { madeAt: line.madeAt } : {}),
        expiresAt: line.expiresAt,
        qty: line.qty,
      })
      await appendMovement(ctx, {
        type: "in",
        name: line.name,
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
        toPointId: args.pointId,
        toPointName: point.name,
        deviceId: args.deviceId,
      })
      await upsertProductForPoint(ctx, args.pointId, {
        name: line.name,
        barcode: line.barcode,
        category: line.category,
        madeAt: line.madeAt,
        expiresAt: line.expiresAt,
      })
    }
    return args.lines.length
  },
})

/**
 * Bulk import with idempotency: the same file (content hash) cannot be
 * imported twice — receiveGoods would double the quantities.
 */
export const importLots = mutation({
  args: {
    pointId: v.id("points"),
    lines: v.array(receiveLine),
    deviceId: v.string(),
    fileHash: v.string(),
    fileName: v.string(),
  },
  handler: async (ctx, args) => {
    const point = await ctx.db.get(args.pointId)
    if (!point) throw new ConvexError("point not found")
    const duplicate = await ctx.db
      .query("imports")
      .withIndex("by_hash", (q) =>
        q.eq("kind", "lots").eq("hash", args.fileHash),
      )
      .first()
    if (duplicate) {
      throw new ConvexError(
        `Этот файл уже загружали (${duplicate.fileName})`,
      )
    }
    for (const line of args.lines) {
      assertQty(line.qty)
      if (!line.name) throw new ConvexError("empty name")
      if (!line.expiresAt) throw new ConvexError(`no expiresAt for ${line.name}`)
      await mergeLotOnPoint(ctx, {
        pointId: args.pointId,
        name: line.name,
        category: line.category,
        barcode: line.barcode,
        ...(line.madeAt ? { madeAt: line.madeAt } : {}),
        expiresAt: line.expiresAt,
        qty: line.qty,
      })
      await appendMovement(ctx, {
        type: "in",
        name: line.name,
        barcode: line.barcode,
        expiresAt: line.expiresAt,
        qty: line.qty,
        toPointId: args.pointId,
        toPointName: point.name,
        deviceId: args.deviceId,
      })
      await upsertProductForPoint(ctx, args.pointId, {
        name: line.name,
        barcode: line.barcode,
        category: line.category,
        madeAt: line.madeAt,
        expiresAt: line.expiresAt,
      })
    }
    await ctx.db.insert("imports", {
      kind: "lots",
      hash: args.fileHash,
      fileName: args.fileName,
      count: args.lines.length,
      createdAt: Date.now(),
    })
    return args.lines.length
  },
})

const lotPatch = v.object({
  name: v.optional(v.string()),
  category: v.optional(v.string()),
  barcode: v.optional(v.string()),
  madeAt: v.optional(v.string()),
  expiresAt: v.optional(v.string()),
})

export const editLot = mutation({
  args: {
    lotId: v.id("lots"),
    patch: lotPatch,
  },
  handler: async (ctx, args) => {
    const lot = await ctx.db.get(args.lotId)
    if (!lot) throw new ConvexError("lot not found")

    const next = {
      name: args.patch.name ?? lot.name,
      category: args.patch.category ?? lot.category,
      barcode: args.patch.barcode ?? lot.barcode,
      madeAt: args.patch.madeAt ?? lot.madeAt,
      expiresAt: args.patch.expiresAt ?? lot.expiresAt,
    }
    if (!next.expiresAt) throw new ConvexError("expiresAt required")

    // Same key on the same point → absorb into the other lot.
    const clash = await ctx.db
      .query("lots")
      .withIndex("by_point_expires", (q) => q.eq("pointId", lot.pointId))
      .filter((q) =>
        q.and(
          q.neq(q.field("_id"), lot._id),
          q.eq(q.field("name"), next.name),
          q.eq(q.field("barcode"), next.barcode),
          q.eq(q.field("expiresAt"), next.expiresAt),
        ),
      )
      .first()
    if (clash) {
      await ctx.db.patch(clash._id, { qty: clash.qty + lot.qty, updatedAt: Date.now() })
      await ctx.db.delete(lot._id)
      return clash._id
    }
    await ctx.db.patch(lot._id, {
      ...next,
      ...(next.madeAt ? { madeAt: next.madeAt } : {}),
      updatedAt: Date.now(),
    })
    await upsertProductForPoint(ctx, lot.pointId, {
      name: next.name,
      barcode: next.barcode,
      category: next.category,
      madeAt: next.madeAt,
      expiresAt: next.expiresAt,
    })
    return lot._id
  },
})

export const transferManual = mutation({
  args: {
    lotId: v.id("lots"),
    toPointId: v.id("points"),
    qty: v.number(),
    deviceId: v.string(),
  },
  handler: async (ctx, args) => {
    assertQty(args.qty)
    const lot = await ctx.db.get(args.lotId)
    if (!lot) throw new ConvexError("lot not found")
    if (args.qty > lot.qty) throw new ConvexError(`qty ${args.qty} exceeds lot qty ${lot.qty}`)
    if (lot.pointId === args.toPointId) throw new ConvexError("same point")
    const fromPoint = await ctx.db.get(lot.pointId)
    const toPoint = await ctx.db.get(args.toPointId)
    if (!fromPoint || !toPoint) throw new ConvexError("point not found")

    if (args.qty === lot.qty) {
      // Whole lot moves (collides → absorb into the existing lot on the destination).
      await mergeLotOnPoint(ctx, {
        pointId: args.toPointId,
        name: lot.name,
        category: lot.category,
        barcode: lot.barcode,
        ...(lot.madeAt ? { madeAt: lot.madeAt } : {}),
        expiresAt: lot.expiresAt,
        qty: args.qty,
      })
      await ctx.db.delete(lot._id)
    } else {
      await ctx.db.patch(lot._id, { qty: lot.qty - args.qty, updatedAt: Date.now() })
      await mergeLotOnPoint(ctx, {
        pointId: args.toPointId,
        name: lot.name,
        category: lot.category,
        barcode: lot.barcode,
        ...(lot.madeAt ? { madeAt: lot.madeAt } : {}),
        expiresAt: lot.expiresAt,
        qty: args.qty,
      })
    }

    await appendMovement(ctx, {
      type: "ship",
      name: lot.name,
      barcode: lot.barcode,
      expiresAt: lot.expiresAt,
      qty: args.qty,
      fromPointId: lot.pointId,
      fromPointName: fromPoint.name,
      toPointId: args.toPointId,
      toPointName: toPoint.name,
      deviceId: args.deviceId,
    })
    return true
  },
})

export const writeOffLot = mutation({
  args: {
    lotId: v.id("lots"),
    qty: v.number(),
    reason: v.string(),
    deviceId: v.string(),
  },
  handler: async (ctx, args) => {
    assertQty(args.qty)
    const lot = await ctx.db.get(args.lotId)
    if (!lot) throw new ConvexError("lot not found")
    if (args.qty > lot.qty) throw new ConvexError(`qty ${args.qty} exceeds lot qty ${lot.qty}`)
    if (args.qty === lot.qty) {
      await ctx.db.delete(lot._id)
    } else {
      await ctx.db.patch(lot._id, { qty: lot.qty - args.qty, updatedAt: Date.now() })
    }
    await appendMovement(ctx, {
      type: "writeoff",
      name: lot.name,
      barcode: lot.barcode,
      expiresAt: lot.expiresAt,
      qty: args.qty,
      fromPointId: lot.pointId,
      reason: args.reason,
      deviceId: args.deviceId,
    })
    return true
  },
})

/**
 * Split one lot into two on the same point: `qty` units move to a new
 * lot with a different `expiresAt` (and optionally `madeAt`), the rest
 * stays. Total stock is unchanged, so no journal movement is written.
 * If a lot with the same (name, barcode, expiresAt) already exists, the
 * units merge into it.
 */
export const splitLot = mutation({
  args: {
    lotId: v.id("lots"),
    qty: v.number(),
    expiresAt: v.string(),
    madeAt: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertQty(args.qty)
    if (!args.expiresAt) throw new ConvexError("expiresAt required")
    const lot = await ctx.db.get(args.lotId)
    if (!lot) throw new ConvexError("lot not found")
    if (args.qty >= lot.qty) {
      throw new ConvexError("split must keep at least 1 in the first lot")
    }
    if (args.expiresAt === lot.expiresAt) {
      throw new ConvexError("same expiry — nothing to split")
    }
    await ctx.db.patch(lot._id, { qty: lot.qty - args.qty, updatedAt: Date.now() })
    await mergeLotOnPoint(ctx, {
      pointId: lot.pointId,
      name: lot.name,
      category: lot.category,
      barcode: lot.barcode,
      ...(args.madeAt
        ? { madeAt: args.madeAt }
        : lot.madeAt
          ? { madeAt: lot.madeAt }
          : {}),
      expiresAt: args.expiresAt,
      qty: args.qty,
    })
    return true
  },
})

// Re-export for callers that only import helpers.
