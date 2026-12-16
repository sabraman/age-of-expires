import { ConvexError, v } from "convex/values"
import { internalMutation, type QueryCtx } from "./_generated/server"
import { mutation, query } from "./protected"

const channel = { key: v.string(), pointId: v.id("points") }
const lifetime = 120_000

function expiresAt(row: { expires: number; phoneExpires?: number }) {
  return Math.min(row.expires, row.phoneExpires ?? row.expires)
}

async function find(ctx: QueryCtx, key: string) {
  return ctx.db.query("scanners").withIndex("by_key", q => q.eq("key", key)).unique()
}

export const start = mutation({
  args: channel,
  handler: async (ctx, { key, pointId }) => {
    if (key.length !== 36 || await find(ctx, key) || !await ctx.db.get(pointId)) {
      throw new ConvexError("Не удалось создать подключение")
    }
    await ctx.db.insert("scanners", { key, pointId, expires: Date.now() + lifetime })
  },
})

export const status = query({
  args: channel,
  handler: async (ctx, { key, pointId }) => {
    const row = await find(ctx, key)
    if (!row || row.pointId !== pointId || expiresAt(row) <= Date.now()) return null
    return { phone: row.phone, pending: row.pending, expires: expiresAt(row) }
  },
})

export const connect = mutation({
  args: { ...channel, phone: v.string() },
  handler: async (ctx, { key, pointId, phone }) => {
    const row = await find(ctx, key)
    if (!row || row.pointId !== pointId || expiresAt(row) <= Date.now() || !phone) {
      throw new ConvexError("Ссылка устарела. Откройте новый QR-код на компьютере.")
    }
    if (row.phone && row.phone !== phone) throw new ConvexError("Уже подключён другой телефон")
    await ctx.db.patch(row._id, { phone, phoneExpires: Date.now() + lifetime, expires: Date.now() + lifetime })
  },
})

export const send = mutation({
  args: { ...channel, phone: v.string(), code: v.string(), id: v.string() },
  handler: async (ctx, { key, pointId, phone, code, id }) => {
    const row = await find(ctx, key)
    if (!row || row.pointId !== pointId || expiresAt(row) <= Date.now() || !phone || row.phone !== phone) {
      throw new ConvexError("Подключите телефон заново")
    }
    if (row.pending) throw new ConvexError("На компьютере ещё открыт предыдущий код")
    if (!code.trim() || code.length > 4096 || !id) throw new ConvexError("Не удалось прочитать код")
    await ctx.db.patch(row._id, { pending: { id, code } })
  },
})

export const touch = mutation({
  args: { ...channel, received: v.optional(v.string()), phone: v.optional(v.string()) },
  handler: async (ctx, { key, pointId, received, phone }) => {
    const row = await find(ctx, key)
    if (!row || row.pointId !== pointId || expiresAt(row) <= Date.now()) return false
    if (phone) {
      if (row.phone !== phone) return false
      await ctx.db.patch(row._id, { phoneExpires: Date.now() + lifetime })
      return true
    }
    await ctx.db.patch(row._id, {
      expires: Date.now() + lifetime,
      ...(received && received === row.pending?.id ? { pending: undefined } : {}),
    })
    return true
  },
})

export const stop = mutation({
  args: channel,
  handler: async (ctx, { key, pointId }) => {
    const row = await find(ctx, key)
    if (row && row.pointId === pointId) await ctx.db.delete(row._id)
  },
})

export const cleanup = internalMutation({
  args: {},
  handler: async ctx => {
    const stale = await ctx.db.query("scanners").withIndex("by_expiry", q => q.lte("expires", Date.now())).take(100)
    for (const row of stale) await ctx.db.delete(row._id)
  },
})
