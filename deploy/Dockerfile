FROM node:22.19.0-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl build-essential cmake ninja-build pkg-config curl zip unzip git python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global npm@10.9.2
COPY . .
RUN npm ci --no-audit --no-fund && npm run build
RUN HEIC_NATIVE_OUTPUT=/opt/heic bash packages/backend/native/heic/build-linux.sh

FROM node:22.19.0-bookworm-slim AS backend
WORKDIR /app
ENV NODE_ENV=production
ENV HEIC_NATIVE_DIR=/opt/heic
# Read-only export is restricted to this Compose service and database; destructive
# ops commands retain their independent local-only connection guard.
ENV OPS_EXPORT_DATABASE_MODE=compose
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl postgresql-client \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/package.json ./package.json
COPY --from=build /opt/heic /opt/heic
EXPOSE 3001
CMD ["node", "packages/backend/dist/index.js"]

# Fixed upstream runtime, isolated from platform source and credentials.
FROM node:22.19.0-bookworm-slim AS dsh-runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@11.7.0
WORKDIR /opt/dsh
RUN git init \
    && git remote add origin https://github.com/deepseek-ai/deepseek-harness.git \
    && git fetch --depth=1 origin c291e7961a515f6d7af9304e7fd1d257929aef26 \
    && git checkout --detach FETCH_HEAD \
    && pnpm install --frozen-lockfile --ignore-scripts
# POSIX JSONL session persistence acquires a native flock; Windows smoke does
# not exercise this addon. Build only the host addon, then actually acquire it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/* \
    && pnpm run build:native-system \
    && node --import tsx/esm -e 'const fs = await import("node:fs"); const { tryLockExclusive } = await import("./native/system/packages/entry/src/flock.ts"); const fd = fs.openSync("/tmp/dsh-build-check.lock", "w"); try { await tryLockExclusive(fd); } finally { fs.closeSync(fd); fs.unlinkSync("/tmp/dsh-build-check.lock"); }'

FROM backend AS backend-ai
# The runtime verifies its fixed Git revision before allowing model requests.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dsh-runtime /opt/dsh /opt/dsh
COPY --from=build /app/scripts/dsh-teaching-host.ts ./scripts/dsh-teaching-host.ts
COPY --from=build /app/scripts/dsh-host-budget.ts ./scripts/dsh-host-budget.ts
COPY --from=build /app/scripts/dsh-teaching-compaction.ts ./scripts/dsh-teaching-compaction.ts
COPY --from=build /app/scripts/dsh-teaching-host-protocol.ts ./scripts/dsh-teaching-host-protocol.ts
COPY --from=build /app/scripts/dsh-teaching-system-prompt.ts ./scripts/dsh-teaching-system-prompt.ts

FROM nginx:alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/packages/frontend/dist/ /usr/share/nginx/html/
COPY --from=build /app/packages/admin/dist/ /usr/share/nginx/html/admin/
EXPOSE 443
