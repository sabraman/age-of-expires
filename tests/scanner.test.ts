import { afterAll, beforeAll, expect, test } from "bun:test"
import { ConvexHttpClient } from "convex/browser"
import { api } from "../convex/_generated/api"
import { testServer } from "./server"

let server: Awaited<ReturnType<typeof testServer>>
beforeAll(async () => {
  server = await testServer()
  await server.init()
}, 15000)
afterAll(async () => server?.close())

async function openChannel() {
  const pointId = await server.client.mutation(api.points.createPoint, { name: "Парк" })
  const channel = { pointId, key: crypto.randomUUID() }
  await server.client.mutation(api.scanner.start, channel)
  return channel
}

test("a phone sends a code to one desktop form without changing inventory", async () => {
  const { client: pc } = server
  const channel = await openChannel()
  const other = await openChannel()
  const phone = new ConvexHttpClient(server.url, { logger: false })
  phone.setAuth((await server.signIn()).accessToken)
  const connection = { ...channel, phone: crypto.randomUUID() }
  await phone.mutation(api.scanner.connect, connection)
  const scan = { id: crypto.randomUUID(), code: "010460123456789017270201\u001d10ABC" }
  await phone.mutation(api.scanner.send, { ...connection, ...scan })
  expect((await pc.query(api.scanner.status, channel))?.pending).toEqual(scan)
  expect((await pc.query(api.scanner.status, other))?.pending).toBeUndefined()
  expect(await pc.query(api.lots.listLotsByPoint, { pointId: channel.pointId })).toEqual([])
  await expect(phone.mutation(api.scanner.send, { ...connection, ...scan, id: "next" })).rejects.toThrow()
  await pc.mutation(api.scanner.touch, { ...channel, received: "old" })
  expect((await pc.query(api.scanner.status, channel))?.pending).toEqual(scan)
  await pc.mutation(api.scanner.touch, { ...channel, received: scan.id })
  expect((await pc.query(api.scanner.status, channel))?.pending).toBeUndefined()
  await phone.mutation(api.scanner.send, { ...connection, ...scan, id: "next" })
  await pc.mutation(api.scanner.stop, channel)
  expect(await phone.query(api.scanner.status, channel)).toBeNull()
  await expect(phone.mutation(api.scanner.send, { ...connection, ...scan })).rejects.toThrow()
})

test("pairing requires sign-in, a matching location and one phone", async () => {
  const channel = await openChannel()
  const { client } = server
  const visitor = new ConvexHttpClient(server.url, { logger: false })
  const args = { ...channel, phone: crypto.randomUUID() }
  await expect(visitor.mutation(api.scanner.connect, args)).rejects.toThrow("Требуется вход")
  await expect(visitor.query(api.scanner.status, channel)).rejects.toThrow("Требуется вход")
  const other = await openChannel()
  await expect(client.mutation(api.scanner.connect, { ...args, pointId: other.pointId })).rejects.toThrow()
  await client.mutation(api.scanner.connect, args)
  await expect(client.mutation(api.scanner.connect, { ...args, phone: "another" })).rejects.toThrow()
  await expect(client.mutation(api.scanner.send, { ...args, phone: "another", id: "1", code: "123" })).rejects.toThrow()
})
