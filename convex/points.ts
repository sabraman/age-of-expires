import { ConvexError, v } from "convex/values"
import { query, mutation } from "./protected"

export const listPoints = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("points").collect();
  },
});

export const createPoint = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    if (!name) {
      throw new ConvexError("Название точки обязательно");
    }
    return await ctx.db.insert("points", {
      name,
      createdAt: Date.now(),
    });
  },
});

export const renamePoint = mutation({
  args: { pointId: v.id("points"), name: v.string() },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    if (!name) {
      throw new ConvexError("Название точки обязательно");
    }
    const point = await ctx.db.get(args.pointId);
    if (!point) {
      throw new ConvexError("Точка не найдена");
    }
    await ctx.db.patch(args.pointId, { name });
  },
});

export const deletePoint = mutation({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    const point = await ctx.db.get(args.pointId);
    if (!point) {
      throw new ConvexError("Точка не найдена");
    }

    const lots = await ctx.db
      .query("lots")
      .withIndex("by_point_expires", (q) => q.eq("pointId", args.pointId))
      .take(1);
    if (lots.length > 0) {
      throw new ConvexError("Нельзя удалить точку: на ней есть партии");
    }

    const inTransit = await ctx.db
      .query("shipments")
      .withIndex("by_status", (q) => q.eq("status", "in_transit"))
      .collect();
    const hasInTransit = inTransit.some(
      (s) => s.fromPointId === args.pointId || s.toPointId === args.pointId,
    );
    if (hasInTransit) {
      throw new ConvexError("Нельзя удалить точку: есть накладные «в пути»");
    }

    // Remove the point's own product catalog so no orphaned entries remain.
    const pointProducts = await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", args.pointId))
      .collect();
    for (const product of pointProducts) {
      await ctx.db.delete(product._id);
    }

    await ctx.db.delete(args.pointId);
  },
});
