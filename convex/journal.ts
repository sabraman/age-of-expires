import { paginationOptsValidator } from "convex/server"
import { query } from "./protected"

/**
 * Пагинация журнала по `movements` (индекс by_at) в порядке desc.
 * Стандартный Convex-паттерн usePaginatedQuery: аргумент `paginationOpts`
 * (cursor + numItems) injected клиентским хуком; возврат — PaginationResult.
 */
export const journalPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("movements")
      .withIndex("by_at", (q) => q)
      .order("desc")
      .paginate(args.paginationOpts);
  },
});
