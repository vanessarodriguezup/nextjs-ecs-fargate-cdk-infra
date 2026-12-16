# syntax=docker/dockerfile:1
# Build from the repository root (the app is a pnpm workspace package):
#   docker build --platform linux/arm64 -f app/Dockerfile -t web .
# linux/arm64 matches the Graviton Fargate task definition.

FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY app/package.json app/
RUN pnpm install --frozen-lockfile --filter app
COPY app/ app/
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_STANDALONE=1
RUN pnpm --filter app build

FROM node:22-alpine AS runtime
WORKDIR /srv
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Run as the unprivileged "node" user that ships with the image.
COPY --from=build --chown=node:node /repo/app/.next/standalone ./
COPY --from=build --chown=node:node /repo/app/.next/static ./app/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node", "app/server.js"]
