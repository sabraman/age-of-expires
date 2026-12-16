import { mkdirSync } from "node:fs"
import { resolve } from "node:path"
import { createConcave, sqlite } from "@concavejs/runtime-node"

const dir = resolve(process.env.CONCAVE_DATA_DIR || "data")
mkdirSync(dir, { recursive: true })
const server = createConcave({
  isDev: false,
  convexDir: resolve("convex"),
  moduleBuildDir: resolve(".concave", "modules"),
  storage: sqlite(resolve(dir, "db.sqlite")),
})
await server.listen({ hostname: process.env.BIND_ADDRESS || "127.0.0.1", port: Number(process.env.PORT || 3210) })
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await server.close()
    process.exit(0)
  })
}
