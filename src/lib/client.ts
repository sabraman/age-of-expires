import { ConvexReactClient } from "convex/react"

let client: ConvexReactClient | null = null

/**
 * Shared Convex client (same socket the root provider mounts). Returns null
 * when `VITE_CONVEX_URL` is not set — the root then shows a notice instead of
 * the app tree.
 */
export function getConvexClient(): ConvexReactClient | null {
  const url = import.meta.env.VITE_CONVEX_URL as string | undefined
  if (!url) return null
  if (!client) client = new ConvexReactClient(url)
  return client
}
