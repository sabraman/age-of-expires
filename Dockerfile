FROM oven/bun:1.3.3 AS bun

FROM node:26-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .

FROM build AS compile-web
ARG VITE_CONVEX_URL=http://localhost:3000
RUN bun run build

FROM node:26-bookworm-slim AS backend
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY convex ./convex
COPY scripts/server.mjs ./scripts/
RUN mkdir /data .concave && chown node:node /data .concave
ENV NODE_ENV=production CONCAVE_DATA_DIR=/data BIND_ADDRESS=0.0.0.0
USER node
CMD ["node", "scripts/server.mjs"]

FROM node:26-bookworm-slim AS web
WORKDIR /app
COPY --from=compile-web /app/.output/ ./
ENV NODE_ENV=production NITRO_HOST=0.0.0.0 NITRO_PORT=3000
USER node
CMD ["node", "server/index.mjs"]
