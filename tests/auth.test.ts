import { afterAll, beforeAll, expect, test } from "bun:test"
import { ConvexClient, ConvexHttpClient } from "convex/browser"
import { api } from "../convex/_generated/api"
import { testServer } from "./server"

let server: Awaited<ReturnType<typeof testServer>>
beforeAll(async () => {
  server = await testServer()
  await server.init()
}, 15000)
afterAll(async () => server?.close())

test("initial setup rejects a wrong key and rolls back an invalid password", async () => {
  const fresh = await testServer()
  try {
    await expect(fresh.client.mutation(api.auth.setup, {
      key: crypto.randomUUID(), password: fresh.password,
    })).rejects.toThrow()
    await expect(fresh.client.mutation(api.auth.setup, {
      key: fresh.key, password: "short",
    })).rejects.toThrow()
    expect(await fresh.client.query(api.auth.needsSetup, {})).toBe(true)
    await fresh.init()
    expect(await fresh.client.query(api.auth.isAuthenticated, {})).toBe(true)
  } finally {
    await fresh.close()
  }
}, 15000)

test("setup is closed after initialization, even with the original key", async () => {
  const { client, key, password } = server
  expect(await client.query(api.auth.needsSetup, {})).toBe(false)
  await expect(client.mutation(api.auth.setup, { key, password })).rejects.toThrow()
})

test("anonymous clients cannot access inventory or integrations", async () => {
  const visitor = new ConvexHttpClient(server.url, { logger: false })
  await expect(visitor.query(api.points.listPoints, {})).rejects.toThrow("Требуется вход")
  await expect(visitor.mutation(api.points.createPoint, { name: "Test" })).rejects.toThrow("Требуется вход")
  await expect(visitor.action(api.digest.sendTestDigest, {})).rejects.toThrow("Требуется вход")
  await expect(visitor.query(api.digest.getDigestSettings, {})).rejects.toThrow("Требуется вход")
  await expect(visitor.query(api.journal.journalPage, {
    paginationOpts: { cursor: null, numItems: 10 },
  })).rejects.toThrow("Требуется вход")
  expect(await server.client.query(api.points.listPoints, {})).toEqual([])
})

test("wrong password never establishes a session", async () => {
  const visitor = new ConvexHttpClient(server.url, { logger: false })
  const result = await visitor.mutation(api.auth.signInWithUsernamePassword, {
    username: "inventory", password: crypto.randomUUID(),
  })
  expect(result.status).toBe("error")
  expect(await visitor.query(api.auth.isAuthenticated, {})).toBe(false)
})

test("a live subscription requires a valid session and sign-out revokes it", async () => {
  const { accessToken, refreshToken } = await server.signIn()
  const socket = new ConvexClient(server.url, { logger: false })
  try {
    socket.setAuth(async () => accessToken)
    expect(await socket.query(api.points.listPoints, {})).toEqual([])
    const session = new ConvexHttpClient(server.url, { logger: false })
    session.setAuth(accessToken)
    await session.mutation(api.auth.signOut, { refreshToken })
    expect(await session.query(api.auth.isAuthenticated, {})).toBe(false)
    await expect(session.query(api.points.listPoints, {})).rejects.toThrow("Требуется вход")
  } finally {
    await socket.close()
  }
})
