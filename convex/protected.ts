import { getAuthUserId } from "@convex-dev/auth/server"
import { customAction, customCtx, customMutation, customQuery } from "convex-helpers/server/customFunctions"
import { ConvexError } from "convex/values"
import { api } from "./_generated/api"
import * as server from "./_generated/server"

const authenticated = customCtx(async (ctx: server.QueryCtx | server.MutationCtx) => {
  if (!await getAuthUserId(ctx)) throw new ConvexError("Требуется вход")
  return {}
})

export const query = customQuery(server.query, authenticated)
export const mutation = customMutation(server.mutation, authenticated)
export const action = customAction(server.action, customCtx(async (ctx: server.ActionCtx) => {
  if (!await ctx.runQuery(api.auth.isAuthenticated, {})) throw new ConvexError("Требуется вход")
  return {}
}))
