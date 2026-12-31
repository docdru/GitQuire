# GitQuire server image, built from this repository's source.
#
# Stage 1 builds the cli package (server + web app) and packs
# it as an npm tarball. Stage 2 installs that tarball on a slim Node image.
#
#   docker build -t gitquire:local .
#   docker run --rm -p 8080:8080 -v gitquire-data:/data gitquire:local

ARG NODE_VERSION=24.21.0

# ---------------------------------------------------------------- build ----
FROM node:${NODE_VERSION}-bookworm AS build

ENV CI=1

# pnpm version comes from package.json "packageManager".
RUN npm install -g corepack@latest && corepack enable

WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY packages/app/package.json packages/app/
COPY packages/cli/package.json packages/cli/
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY docs/package.json docs/

RUN pnpm install --frozen-lockfile --ignore-scripts

COPY . .

RUN node scripts/create-turbo-cache-key.mjs \
 && node packages/app/scripts/compile-i18n-catalogs.ts --best-effort
RUN cd packages/app && pnpm run i18n:compile
RUN pnpm exec turbo run build --filter=@gitquire/cli
RUN mkdir -p /out && cd packages/cli && pnpm pack --pack-destination /out \
 && mv /out/*.tgz /out/gitquire.tgz

# -------------------------------------------------------------- runtime ----
FROM node:${NODE_VERSION}-bookworm-slim

# git is a hard boot requirement: the server runs a git preflight at boot.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl procps lsof poppler-utils \
 && command -v ps && command -v lsof && command -v pdftoppm && command -v pdftotext && command -v pdfinfo \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /out/gitquire.tgz /tmp/gitquire.tgz
RUN npm install -g /tmp/gitquire.tgz && rm /tmp/gitquire.tgz

# This first run fills Node's compile cache, so every wiki process starts faster.
ENV NODE_COMPILE_CACHE=/var/cache/gitquire/node-compile
# Node keeps that cache per user, so it is filled as the user the server runs as.
RUN install -d -o node -g node /var/cache/gitquire /data \
 && HOME=/home/node setpriv --reuid=node --regid=node --init-groups gitquire --version \
 && test -n "$(ls -A "$NODE_COMPILE_CACHE")"

ENV PORT=8080 \
    GITQUIRE_BIND=0.0.0.0

WORKDIR /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

# The entrypoint starts as root, gives /data to the "node" user and drops to it.
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
