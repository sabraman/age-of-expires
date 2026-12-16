// Product catalog: suggestions, merge-import and Saby sync.
//
// File parsing (XLSX/CSV/JSON → rows) runs in the browser
// (src/lib/catalog-parse.ts): SheetJS on Convex ran out of memory
// (64MB limit), so the client parses the file and sends only the rows.
// This file only merges validated rows into the catalog.
//
// Merge semantics mirror server.ts `mergeProducts`: no dupes — rows are
// keyed by normalized name, categories/barcodes are filled and union-merged
// (barcodes capped at 8 codes), exact barcode matches resolve first.

import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, type GenericMutationCtx } from "convex/server";
import { internal } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { action, mutation, query } from "./protected";

const MAX_CODES = 8;

interface CatalogRow {
  name: string;
  barcode: string;
  category: string;
}

/** server.ts catalogKey: lowercase (ru), ё → е, запятая вместо точки. */
function nameKey(name: string): string {
  return name
    .trim()
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/,/g, ".")
    .replace(/\s+/g, " ");
}

function limitText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

/** server.ts / src/lib/products.ts normalizeBarcodeString. */
function normalizeBarcodeString(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[,;]+/g, " ").replace(/\s+/g, " ").trim();
}

/** src/lib/products.ts parseProduct: name 1..200 chars, barcode/category caps. */
function parseCatalogRow(value: unknown): CatalogRow | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const name = limitText(raw.name);
  if (!name || name.length > 200) return null;
  return {
    name,
    barcode: normalizeBarcodeString(raw.barcode).slice(0, 500),
    category: limitText(raw.category).slice(0, 100),
  };
}

/** server.ts mergeCodes: union of codes, capped at 8. */
function mergeCodes(existing: string, extra: string): string {
  if (!extra) return existing;
  const codes = existing ? existing.split(" ").filter(Boolean) : [];
  for (const code of extra.split(" ")) {
    if (!code || codes.includes(code)) continue;
    codes.push(code);
    if (codes.length >= MAX_CODES) break;
  }
  return codes.join(" ");
}

/** Number of catalog products belonging to a point. */
export const countProducts = query({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", args.pointId))
      .collect();
    return rows.length;
  },
});

function projectProduct(product: {
  name: string;
  barcode: string;
  category: string;
  shelfAmount?: number;
  shelfUnit?: "d" | "m" | "y";
  shelfDayOffset?: number;
}) {
  return {
    name: product.name,
    barcode: product.barcode,
    category: product.category,
    ...(product.shelfAmount !== undefined
      ? { shelfAmount: product.shelfAmount }
      : {}),
    ...(product.shelfUnit !== undefined ? { shelfUnit: product.shelfUnit } : {}),
    ...(product.shelfDayOffset !== undefined
      ? { shelfDayOffset: product.shelfDayOffset }
      : {}),
  };
}

/**
 * Paginated compact catalog feed for client-side IndexedDB sync.
 * Allows phones to keep the entire point catalog in RAM for 0ms barcode & text lookup.
 */
export const listCatalogPage = query({
  args: {
    pointId: v.id("points"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", args.pointId))
      .paginate(args.paginationOpts);
    return {
      page: page.page.map(projectProduct),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Build canonical barcode lookup variants across UPC-A (12), EAN-13 (13), and GTIN-14 (14).
 * Example: "038000284472" <-> "0038000284472" <-> "00038000284472".
 */
function barcodeVariants(code: string): string[] {
  const variants = new Set<string>([code]);
  if (code.length === 14 && code.startsWith("0")) {
    const ean13 = code.slice(1);
    variants.add(ean13);
    if (ean13.startsWith("0")) variants.add(ean13.slice(1));
  } else if (code.length === 13) {
    variants.add(`0${code}`);
    if (code.startsWith("0")) variants.add(code.slice(1));
  } else if (code.length === 12) {
    variants.add(`0${code}`);
    variants.add(`00${code}`);
  }
  return Array.from(variants);
}

/**
 * Autocomplete by barcode or name prefix within a single point's catalog.
 * - Numeric queries (barcodes) check `by_point_barcode` first (exact single-code),
 *   then `search_barcode` FTS5 index (instant lookup for multi-barcode products),
 *   and only fall back to scanning if needed. Exact token matches always rank first.
 * - Text queries use the `search_name` FTS index scoped to `pointId`.
 */
export const suggestProducts = query({
  args: { pointId: v.id("points"), prefix: v.string() },
  handler: async (ctx, args) => {
    const prefix = args.prefix.trim();
    if (!prefix) return [];

    if (/^\d{4,28}$/.test(prefix)) {
      const variants = barcodeVariants(prefix);
      const variantSet = new Set(variants);

      // 1. Exact single-barcode index hit (fastest path).
      for (const code of variants) {
        const exact = await ctx.db
          .query("products")
          .withIndex("by_point_barcode", (q) =>
            q.eq("pointId", args.pointId).eq("barcode", code),
          )
          .take(20);
        if (exact.length > 0) {
          return exact.map(projectProduct);
        }
      }

      // 2. Fast FTS5 token lookup across multi-barcode products ("code1 code2 ...").
      const seenIds = new Set<string>();
      const exactHits: ReturnType<typeof projectProduct>[] = [];
      const prefixHits: ReturnType<typeof projectProduct>[] = [];

      for (const code of variants) {
        const ftsRows = await ctx.db
          .query("products")
          .withSearchIndex("search_barcode", (q) =>
            q.search("barcode", code).eq("pointId", args.pointId),
          )
          .take(25);
        for (const product of ftsRows) {
          const id = String(product._id);
          if (seenIds.has(id) || !product.barcode) continue;
          const tokens = product.barcode.split(" ");
          const isExact = tokens.some((t) => variantSet.has(t));
          const isPrefix = !isExact && tokens.some((t) => variants.some((v) => t.startsWith(v)));
          if (!isExact && !isPrefix) continue;
          seenIds.add(id);
          const mapped = projectProduct(product);
          if (isExact) exactHits.push(mapped);
          else prefixHits.push(mapped);
        }
      }

      if (exactHits.length > 0) return exactHits.slice(0, 20);
      if (prefixHits.length > 0) return prefixHits.slice(0, 20);

      // 3. Fallback scan (for short partial barcode typing or before index backfill).
      const pointProducts = await ctx.db
        .query("products")
        .withIndex("by_point_barcode", (q) => q.eq("pointId", args.pointId))
        .collect();
      for (const product of pointProducts) {
        if (!product.barcode) continue;
        const tokens = product.barcode.split(" ");
        const isExact = tokens.some((t) => variantSet.has(t));
        const isPrefix = !isExact && tokens.some((t) => variants.some((v) => t.startsWith(v)));
        if (!isExact && !isPrefix) continue;
        const mapped = projectProduct(product);
        if (isExact) exactHits.push(mapped);
        else prefixHits.push(mapped);
      }

      if (exactHits.length > 0) return exactHits.slice(0, 20);
      return prefixHits.slice(0, 20);
    }

    const results = await ctx.db
      .query("products")
      .withSearchIndex("search_name", (q) =>
        q.search("name", prefix).eq("pointId", args.pointId),
      )
      .take(20);
    return results.map(projectProduct);
  },
});

/** Distance-limited Levenshtein (bail-out when the value exceeds limit). */
function fuzzyDistance(a: string, b: string, limit: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > limit) return limit + 1;
  let prev: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  let curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > limit) return limit + 1;
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

/**
 * Fuzzy fallback for typos: search-index (exact prefix) misses
 * «моллко», so here we scan the catalog with a normalized
 * substring match plus Levenshtein distance (≤ len/3, min 1).
 */
export const suggestProductsFuzzy = query({
  args: { pointId: v.id("points"), prefix: v.string() },
  handler: async (ctx, args) => {
    const needle = nameKey(args.prefix);
    if (needle.length < 3) return [];
    const all = await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", args.pointId))
      .collect();
    const scored: { product: (typeof all)[number]; score: number }[] = [];
    const limit = Math.max(1, Math.floor(needle.length / 3));
    for (const product of all) {
      const key = nameKey(product.name);
      // Substring first (the common case) — then per-token distance,
      // so «напитоок» matches «напиток» inside a long product name.
      let score = -1;
      if (key.includes(needle) || product.barcode.includes(needle)) {
        score = 0;
      } else {
        for (const token of key.split(" ")) {
          if (token.length < 3) continue;
          const distance = fuzzyDistance(needle, token, limit);
          if (distance <= limit && (score < 0 || distance < score)) {
            score = distance;
          }
        }
      }
      if (score >= 0) scored.push({ product, score });
    }
    scored.sort((a, b) => a.score - b.score || a.product.name.localeCompare(b.product.name, "ru"));
    return scored.slice(0, 10).map(({ product }) => projectProduct(product));
  },
});

const productRowValidator = v.object({
  name: v.string(),
  barcode: v.string(),
  category: v.string(),
});

/**
 * Merge rows into the catalog. No dupes: exact barcode match first, then
 * normalized-name match. Existing rows get category/name filled when empty
 * and barcodes union-merged.
 */
async function mergeCatalogRows(
  ctx: GenericMutationCtx<DataModel>,
  pointId: Id<"points">,
  rows: CatalogRow[],
) {
  const point = await ctx.db.get(pointId);
  if (!point) {
    throw new ConvexError("Точка не найдена — создайте или выберите точку перед загрузкой каталога");
  }

  let skipped = 0;

  // Dedupe within the batch by normalized name, like server.ts mergeProducts.
  const byName = new Map<string, CatalogRow>();
  for (const row of rows) {
    const parsed = parseCatalogRow(row);
    if (!parsed) {
      skipped += 1;
      continue;
    }
    const key = nameKey(parsed.name);
    const current = byName.get(key);
    if (!current) {
      byName.set(key, parsed);
      continue;
    }
    current.category = current.category || parsed.category;
    current.barcode = mergeCodes(current.barcode, parsed.barcode);
  }

  let added = 0;
  let updated = 0;
  for (const product of byName.values()) {
    let found = product.barcode
      ? await ctx.db
          .query("products")
          .withIndex("by_point_barcode", (q) =>
            q.eq("pointId", pointId).eq("barcode", product.barcode),
          )
          .first()
      : null;
    if (!found) {
      const key = nameKey(product.name);
      const candidates = await ctx.db
        .query("products")
        .withSearchIndex("search_name", (q) =>
          q.search("name", product.name).eq("pointId", pointId),
        )
        .take(20);
      found =
        candidates.find((candidate) => nameKey(candidate.name) === key) ??
        null;
    }

    if (!found) {
      await ctx.db.insert("products", { pointId, ...product });
      added += 1;
      continue;
    }

    const patch: { name?: string; category?: string; barcode?: string } = {};
    if (!found.name && product.name) patch.name = product.name;
    if (!found.category && product.category) patch.category = product.category;
    const barcode = mergeCodes(found.barcode, product.barcode);
    if (barcode !== found.barcode) patch.barcode = barcode;
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(found._id, patch);
    }
    updated += 1;
  }

  const total = (
    await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", pointId))
      .collect()
  ).length;
  return { added, updated, skipped, total };
}

/**
 * Merge rows into a point's catalog (internal: called from the Saby action).
 */
export const importProducts = internalMutation({
  args: { pointId: v.id("points"), rows: v.array(productRowValidator) },
  handler: async (ctx, args) => mergeCatalogRows(ctx, args.pointId, args.rows),
});

/**
 * Same merge as `importProducts`, public: the browser parses an XLSX/CSV/JSON
 * catalog file locally (src/lib/catalog-parse.ts) and sends validated rows
 * here in chunks for the selected point.
 */
export const importProductsRows = mutation({
  args: { pointId: v.id("points"), rows: v.array(productRowValidator) },
  handler: async (ctx, args) => mergeCatalogRows(ctx, args.pointId, args.rows),
});

/**
 * One-time helper: assign legacy global products (pointId === undefined)
 * to a target point in batches of 500.
 */
export const assignUnassignedProducts = internalMutation({
  args: { pointId: v.id("points") },
  handler: async (ctx, args) => {
    const point = await ctx.db.get(args.pointId);
    if (!point) throw new ConvexError("Точка не найдена");
    const batch = await ctx.db
      .query("products")
      .withIndex("by_point_barcode", (q) => q.eq("pointId", undefined))
      .take(500);
    for (const row of batch) {
      await ctx.db.patch(row._id, { pointId: args.pointId });
    }
    return { patched: batch.length, hasMore: batch.length === 500 };
  },
});


// ------- Saby sync -------

const SABY_LIST_URL = "https://api.sbis.ru/retail/v2/nomenclature/list";
const SABY_MAX_PAGES = 32;

function snippet(text: unknown): string {
  return String(text).slice(0, 200).replace(/\s+/g, " ").trim();
}

function sabyField(value: unknown, key: string): string {
  if (!value || typeof value !== "object") return "";
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "string"
    ? raw.trim()
    : typeof raw === "number"
      ? String(raw)
      : "";
}

function sabyIsFlag(value: unknown, key: string): boolean {
  if (!value || typeof value !== "object") return false;
  const raw = (value as Record<string, unknown>)[key];
  return raw === true || raw === "true" || raw === "Да";
}

/** `barcodes: [...]` arrives as strings or `{ code, codeType }` objects. */
function sabyBarcodeCodes(row: unknown): string[] {
  if (!row || typeof row !== "object") return [];
  const raw = (row as Record<string, unknown>).barcodes;
  if (!Array.isArray(raw)) return [];
  const codes: string[] = [];
  for (const item of raw) {
    const code = typeof item === "string" ? item.trim() : sabyField(item, "code");
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

async function sabyFetchPage(url: string, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: controller.signal });
  } catch (error) {
    throw new ConvexError(
      `Не удалось связаться с api.sbis.ru: ${snippet(error)}`,
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new ConvexError(
      `Saby отклонила запрос каталога (HTTP ${response.status}): ${snippet(text)}`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ConvexError("Saby вернула не-JSON ответ каталога");
  }
}

/** Paged fetch + folder→category mapping. */
async function fetchSabyProducts(token: string, sid: string): Promise<CatalogRow[]> {
  const headers: Record<string, string> = {
    "X-SBISAccessToken": token,
    Accept: "application/json",
  };
  if (sid) headers.Cookie = `sid=${sid}`;

  const sections = new Map<string, string>();
  const products: CatalogRow[] = [];
  const byKey = new Map<string, CatalogRow>();

  for (let page = 0; page < SABY_MAX_PAGES; page++) {
    const payload = await sabyFetchPage(
      `${SABY_LIST_URL}?withBarcode=true&pageSize=1000&page=${page}`,
      headers,
    );
    const rows = (payload as { result?: { rows?: unknown } })?.result?.rows;
    if (!Array.isArray(rows)) {
      throw new ConvexError(
        "Неожиданный ответ каталога Saby: нет поля result.rows",
      );
    }

    for (const row of rows) {
      const name = sabyField(row, "name");
      if (!name) continue;

      if (sabyIsFlag(row, "isParent")) {
        const id = sabyField(row, "hierarchicalId");
        if (id) sections.set(id, name);
        continue;
      }

      let category = "";
      const parent = sabyField(row, "hierarchicalParent");
      if (parent) category = sections.get(parent) ?? "";

      const product = parseCatalogRow({
        name,
        barcode: sabyBarcodeCodes(row).join(" "),
        category,
      });
      if (!product) continue;

      const key = `${nameKey(product.name)}\n${product.category}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.barcode = mergeCodes(existing.barcode, sabyBarcodeCodes(row).join(" "));
      } else {
        byKey.set(key, product);
        products.push(product);
      }
    }

    const more = sabyIsFlag(
      (payload as { result?: unknown })?.result,
      "outcome",
    );
    if (rows.length === 0 || !more) break;
  }

  return products;
}

export const sabySync = action({
  args: { pointId: v.id("points"), token: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const token =
      (args.token ?? "").trim() || (process.env.SABY_TOKEN ?? "").trim();
    const sid = (process.env.SABY_SID ?? "").trim();
    if (!token) {
      throw new ConvexError(
        "Токен Saby не передан: введите токен в форме или задайте SABY_TOKEN в env Convex.",
      );
    }

    const products = await fetchSabyProducts(token, sid);
    if (products.length === 0) {
      throw new ConvexError(
        "Saby не вернула ни одного товара. Проверьте, что в Saby включён модуль «Розница» и в каталоге есть товары со штрихкодами.",
      );
    }

    const result: { added: number; updated: number; skipped: number; total: number } =
      await ctx.runMutation(internal.products.importProducts, {
        pointId: args.pointId,
        rows: products,
      });
    return { imported: products.length, skipped: result.skipped };
  },
});
