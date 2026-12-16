import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConvexHttpClient } from "convex/browser"
import { api } from "../convex/_generated/api"

export async function testServer() {
  const data = mkdtempSync(join(tmpdir(), "age-of-expires-"))
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const port = reservation.port
  const url = `http://127.0.0.1:${port}`
  const key = crypto.randomUUID()
  const password = crypto.randomUUID()
  await reservation.stop(true)
  const server = Bun.spawn(["node", "scripts/server.mjs"], {
    env: {
      PATH: process.env.PATH,
      CONVEX_CLOUD_URL: url,
      CONVEX_SITE_URL: url,
      CONCAVE_DATA_DIR: data,
      APP_SETUP_KEY: key,
      PORT: String(port),
    },
    stdout: "ignore",
    stderr: "inherit",
  })
  async function close() {
    server.kill()
    await server.exited
    rmSync(data, { force: true, recursive: true })
  }
  const client = new ConvexHttpClient(url, { logger: false })
  async function signIn() {
    const result = await client.mutation(api.auth.signInWithUsernamePassword, { username: "inventory", password })
    if (result.status !== "complete") throw Error(result.userError.error)
    client.setAuth(result.tokens.accessToken)
    return result.tokens
  }
  for (let i = 0; i < 150 && server.exitCode === null; i++) {
    if ((await fetch(url + "/health").catch(() => null))?.ok) {
      return { close, url, key, password, client, signIn, async init() {
        await client.mutation(api.auth.setup, { key, password })
        await signIn()
      } }
    }
    await Bun.sleep(50)
  }
  await close()
  throw Error("Concave failed to start")
}
