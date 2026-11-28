# One build stage for the whole workspace; small runtime targets per role.
# docker-compose.yml picks stages explicitly (target: node-app / web). Hosts
# that build the default (last) stage, like Render, get node-app.
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm i -g pnpm@12.23.0
WORKDIR /repo

FROM base AS build
# pnpm 12 verifies the lockfile against registry metadata, so `pnpm fetch --offline` can't be used here.
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm turbo run build

# Static UI served by nginx, which also proxies /api to the API service.
FROM nginx:1.27-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html

# Node runtime used by migrate, api and worker (command set in docker-compose.yml,
# or docker/start-all.sh on single-container hosts). Must stay the last stage.
FROM base AS node-app
ENV NODE_ENV=production
COPY --from=build /repo /repo
