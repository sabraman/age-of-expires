import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({}),
  scanners: defineTable({
    key: v.string(),
    pointId: v.id("points"),
    expires: v.number(),
    phone: v.optional(v.string()),
    phoneExpires: v.optional(v.number()),
    pending: v.optional(v.object({ id: v.string(), code: v.string() })),
  }).index("by_key", ["key"]).index("by_expiry", ["expires"]),
  points: defineTable({
    name: v.string(),
    createdAt: v.number(),
  }).index("by_name", ["name"]),

  products: defineTable({
    pointId: v.optional(v.id("points")),
    name: v.string(),
    barcode: v.string(),
    category: v.string(),
    shelfAmount: v.optional(v.number()),
    shelfUnit: v.optional(
      v.union(v.literal("d"), v.literal("m"), v.literal("y")),
    ),
    shelfDayOffset: v.optional(v.number()),
  })
    .index("by_point_barcode", ["pointId", "barcode"])
    .index("by_barcode", ["barcode"])
    .searchIndex("search_name", {
      searchField: "name",
      filterFields: ["pointId", "category"],
    })
    .searchIndex("search_barcode", {
      searchField: "barcode",
      filterFields: ["pointId"],
    }),

  lots: defineTable({
    pointId: v.id("points"),
    name: v.string(),
    category: v.string(),
    barcode: v.string(),
    madeAt: v.optional(v.string()),
    expiresAt: v.string(),
    qty: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_point_expires", ["pointId", "expiresAt"])
    .index("by_point_barcode", ["pointId", "barcode"]),

  shipments: defineTable({
    fromPointId: v.id("points"),
    fromPointName: v.string(),
    toPointId: v.id("points"),
    toPointName: v.string(),
    status: v.union(
      v.literal("in_transit"),
      v.literal("accepted"),
      v.literal("cancelled"),
    ),
    windowDays: v.number(),
    lines: v.array(
      v.object({
        name: v.string(),
        barcode: v.string(),
        category: v.optional(v.string()),
        expiresAt: v.string(),
        qty: v.number(),
      }),
    ),
    note: v.optional(v.string()),
    fileHash: v.optional(v.string()),
    createdAt: v.number(),
    acceptedAt: v.optional(v.number()),
  }).index("by_status", ["status"]).index("by_file_hash", ["fileHash"]),
  
  imports: defineTable({
    kind: v.string(),
    hash: v.string(),
    fileName: v.string(),
    count: v.number(),
    createdAt: v.number(),
  }).index("by_hash", ["kind", "hash"]),

  movements: defineTable({
    type: v.union(
      v.literal("in"),
      v.literal("ship"),
      v.literal("accept"),
      v.literal("return"),
      v.literal("writeoff"),
    ),
    name: v.string(),
    barcode: v.string(),
    expiresAt: v.string(),
    qty: v.number(),
    fromPointId: v.optional(v.id("points")),
    fromPointName: v.optional(v.string()),
    toPointId: v.optional(v.id("points")),
    toPointName: v.optional(v.string()),
    shipmentId: v.optional(v.id("shipments")),
    reason: v.optional(v.string()),
    deviceId: v.string(),
    at: v.number(),
  }).index("by_at", ["at"]),

  settings: defineTable({
    key: v.string(),
    value: v.any(),
  }),
});
