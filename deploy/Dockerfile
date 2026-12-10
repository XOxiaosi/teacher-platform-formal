FROM node:22.19.0-bookworm-slim AS build-tools
WORKDIR /app
ARG VITE_SITE_ICP_NUMBER
ENV VITE_SITE_ICP_NUMBER=$VITE_SITE_ICP_NUMBER
ARG VITE_PUBLIC_DEPLOYMENT=false
ENV VITE_PUBLIC_DEPLOYMENT=$VITE_PUBLIC_DEPLOYMENT
ARG VITE_RESOURCE_LIBRARY_URL
ENV VITE_RESOURCE_LIBRARY_URL=$VITE_RESOURCE_LIBRARY_URL
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl build-essential cmake ninja-build pkg-config curl zip unzip git python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global npm@10.9.2
# Native sources are pinned independently of the application. Cache their build
# across application changes without copying a previous application's output.
FROM build-tools AS heic-native
COPY packages/backend/native/heic/ ./packages/backend/native/heic/
RUN HEIC_NATIVE_OUTPUT=/opt/heic bash packages/backend/native/heic/build-linux.sh

FROM build-tools AS build
COPY . .
RUN npm ci --no-audit --no-fund && npm run build
COPY --from=heic-native /opt/heic /opt/heic

# Frontend tooling is a production dependency of its own workspace. Select only
# server workspaces rather than copying the build tree or all-workspace omit=dev.
FROM node:22.19.0-bookworm-slim AS production-deps
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global npm@10.9.2
COPY package.json package-lock.json ./
COPY packages/backend/package.json ./packages/backend/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/api-contracts/package.json ./packages/api-contracts/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/ops/package.json ./packages/ops/package.json
COPY packages/frontend/package.json ./packages/frontend/package.json
COPY packages/admin/package.json ./packages/admin/package.json
COPY packages/contracts/prisma ./packages/contracts/prisma
COPY deploy/runtime-manifest.mjs ./deploy/runtime-manifest.mjs
COPY scripts/stage-dsh-runtime.mjs scripts/stage-platform-runtime.mjs ./scripts/
# npm 10 can still run linked workspace prepare during reification despite
# ignore-scripts. Disable that build-only hook in this stage, then restore the
# original manifest before explicitly generating Prisma's Linux client.
RUN cp packages/contracts/package.json /tmp/contracts-package.json \
    && node --input-type=module -e 'import fs from "node:fs"; const path = "packages/contracts/package.json"; const value = JSON.parse(fs.readFileSync(path)); delete value.scripts.prepare; fs.writeFileSync(path, JSON.stringify(value));' \
    && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    --workspace=@teacher-platform/backend --workspace=@teacher-platform/contracts \
    --workspace=@teacher-platform/api-contracts --workspace=@teacher-platform/domain \
    --workspace=@teacher-platform/ops --include-workspace-root=false \
    && mv /tmp/contracts-package.json packages/contracts/package.json \
    && node node_modules/prisma/build/index.js generate --schema=packages/contracts/prisma \
    && node scripts/stage-platform-runtime.mjs /app /app-production \
    && cd /app-production \
    && node --input-type=module -e 'import fs from "node:fs"; for (const name of ["vite", "vitest", "eslint", "react-refresh", "@vitejs/plugin-react", "@tailwindcss/vite"]) { if (fs.existsSync(`node_modules/${name}`)) throw new Error(`Unexpected development dependency: ${name}`); }'

FROM node:22.19.0-bookworm-slim AS backend
WORKDIR /app
ENV NODE_ENV=production
ENV HEIC_NATIVE_DIR=/opt/heic
# Read-only export is restricted to this Compose service and database; destructive
# ops commands retain their independent local-only connection guard.
ENV OPS_EXPORT_DATABASE_MODE=compose
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl curl \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl --fail --silent --show-error https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && printf 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main\n' > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-17 \
    && pg_dump --version | grep -E '^pg_dump \(PostgreSQL\) 17\.' \
    && rm -rf /var/lib/apt/lists/*
COPY --from=production-deps /app-production/node_modules ./node_modules
# Includes server manifests, Prisma schema/migrations and nested production
# dependencies only. Source, tests and frontend packages never come from build.
COPY --from=production-deps /app-production/packages/backend ./packages/backend
COPY --from=production-deps /app-production/packages/contracts ./packages/contracts
COPY --from=production-deps /app-production/packages/api-contracts ./packages/api-contracts
COPY --from=production-deps /app-production/packages/domain ./packages/domain
COPY --from=production-deps /app-production/packages/ops ./packages/ops
COPY --from=build /app/packages/backend/dist ./packages/backend/dist
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/api-contracts/dist ./packages/api-contracts/dist
COPY --from=build /app/packages/domain/dist ./packages/domain/dist
COPY --from=build /app/packages/ops/lib ./packages/ops/lib
COPY --from=build /app/packages/ops/scripts ./packages/ops/scripts
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/deploy/seed-local-preview.mjs ./deploy/seed-local-preview.mjs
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
# Follow locked production dependencies and required peers from the exact host
# entrypoints; tsx is runtime machinery even though upstream calls it a dev dep.
COPY deploy/runtime-manifest.mjs /packaging/deploy/runtime-manifest.mjs
COPY scripts/stage-dsh-runtime.mjs /packaging/scripts/stage-dsh-runtime.mjs
RUN node /packaging/scripts/stage-dsh-runtime.mjs /opt/dsh /opt/dsh-production

FROM backend AS backend-ai
# The runtime verifies its fixed Git revision before allowing model requests.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dsh-runtime /opt/dsh-production /opt/dsh
COPY --from=build /app/scripts/dsh-teaching-host.ts ./scripts/dsh-teaching-host.ts
COPY --from=build /app/scripts/dsh-host-budget.ts ./scripts/dsh-host-budget.ts
COPY --from=build /app/scripts/dsh-backfill-outcomes.ts ./scripts/dsh-backfill-outcomes.ts
COPY --from=build /app/scripts/dsh-teaching-compaction.ts ./scripts/dsh-teaching-compaction.ts
COPY --from=build /app/scripts/dsh-teaching-host-protocol.ts ./scripts/dsh-teaching-host-protocol.ts
COPY --from=build /app/scripts/dsh-teaching-system-prompt.ts ./scripts/dsh-teaching-system-prompt.ts
COPY --from=build /app/scripts/dsh-intent-confirmation-prompt.ts ./scripts/dsh-intent-confirmation-prompt.ts
COPY --from=build /app/scripts/dsh-teaching-content-prompt.ts ./scripts/dsh-teaching-content-prompt.ts
COPY --from=build /app/packages/backend/src/app/teaching-runtime/dsh-adapter-contract.ts ./packages/backend/src/app/teaching-runtime/dsh-adapter-contract.ts
COPY --from=build /app/packages/backend/src/app/teaching-runtime/runtime-driver.ts ./packages/backend/src/app/teaching-runtime/runtime-driver.ts
COPY --from=build /app/packages/backend/src/app/teaching-runtime/teaching-batch-limits.ts ./packages/backend/src/app/teaching-runtime/teaching-batch-limits.ts
COPY --from=build /app/packages/backend/src/app/teaching-runtime/teaching-capabilities.ts ./packages/backend/src/app/teaching-runtime/teaching-capabilities.ts
COPY --from=build /app/packages/backend/src/app/teaching-runtime/operation-result-identity.ts ./packages/backend/src/app/teaching-runtime/operation-result-identity.ts
# Exercise the trimmed runtime, not the larger build tree. No provider call.
RUN cd /opt/dsh \
    && node --import tsx/esm -e 'const fs = await import("node:fs"); const { tryLockExclusive } = await import("./native/system/packages/entry/src/flock.ts"); const fd = fs.openSync("/tmp/dsh-production-check.lock", "w"); try { await tryLockExclusive(fd); } finally { fs.closeSync(fd); fs.unlinkSync("/tmp/dsh-production-check.lock"); }' \
    && node --import tsx/esm -e 'const fs = await import("node:fs"); const { entrypoints } = JSON.parse(fs.readFileSync("production-runtime.json", "utf8")); for (const entry of entrypoints) await import(`./${entry}/src/index.ts`); await import("./packages/compaction/compaction-basic/src/region.ts"); await import("./packages/llm/llm-deepseek/src/serialize.ts");' \
    && node --import tsx/esm -e 'await import("/app/scripts/dsh-teaching-host.ts")'

FROM nginx:alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/packages/frontend/dist/ /usr/share/nginx/html/
COPY --from=build /app/packages/admin/dist/ /usr/share/nginx/html/admin/
EXPOSE 443

# A host reverse proxy terminates public TLS; this internal port stays HTTP.
FROM nginx:alpine AS web-public
COPY deploy/nginx.public.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/packages/frontend/dist/ /usr/share/nginx/html/
COPY --from=build /app/packages/admin/dist/ /usr/share/nginx/html/admin/
EXPOSE 8080

# Local acceptance uses HTTP on loopback, including its non-default port. Keep
# public TLS proxy behavior unchanged in the web-public target.
FROM web-public AS web-preview
RUN sed -i 's/proxy_set_header X-Forwarded-Proto https;/proxy_set_header X-Forwarded-Proto $scheme;/g; s/proxy_set_header Host $host;/proxy_set_header Host $http_host;/g; s/proxy_set_header X-Forwarded-Host $host;/proxy_set_header X-Forwarded-Host $http_host;/g' /etc/nginx/conf.d/default.conf
