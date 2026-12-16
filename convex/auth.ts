import { setupConvexAuth } from "@convex-dev/auth/server"
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server"
import { ConvexError, v } from "convex/values"
import { components, internal } from "./_generated/api"
import { internalMutation, mutation, query } from "./_generated/server"

const auth = setupConvexAuth({ component: components.auth })
export const { signOut, refreshSession, isAuthenticated } = auth
export const { signInWithUsernamePassword, changePassword } = setupUsernamePassword(auth, {
  component: components.authPassword,
  usernameComponent: components.authUsername,
}).attachUserCallbacks({ createUser: internal.auth.rejectRegistration })

export const rejectRegistration = internalMutation({
  args: { method: v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }) },
  handler: () => { throw new ConvexError("Регистрация отключена") },
})

export const needsSetup = query({
  args: {},
  handler: async ctx => !(await ctx.db.query("users").first()),
})

export const setup = mutation({
  args: { key: v.string(), password: v.string() },
  handler: async (ctx, { key, password }) => {
    const expected = process.env.APP_SETUP_KEY
    if (!expected || expected.length < 32 || key !== expected || await ctx.db.query("users").first()) {
      throw new ConvexError("Настройка недоступна или ключ неверен")
    }
    const userId = await ctx.db.insert("users", {})
    const username = await ctx.runMutation(components.authUsername.public.setUsername, {
      userId, username: "inventory",
    })
    if (!username.success) throw new ConvexError("Не удалось создать учётную запись")
    const result = await ctx.runMutation(components.authPassword.public._internal_dangerous_setPassword, {
      userId, password, minimumLength: 12,
    })
    if (!result.success) throw new ConvexError("Выберите более сложный пароль длиной от 12 до 100 символов")
  },
})
