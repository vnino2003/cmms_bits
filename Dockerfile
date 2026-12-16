# Biomedical service-provider platform (NOT the hospital CMMS): own images, database, volumes and cookie name.
# Two runtime targets from one build (docs/10-PUBLIC-AND-STAFF-APPS.md):
#   --target api   the backend only (no web files); private port 8788
#   --target web   Caddy with both built web apps and deploy/Caddyfile (two host names)
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY packages/ui/package.json packages/ui/
COPY apps/public-web/package.json apps/public-web/
COPY apps/staff-web/package.json apps/staff-web/
COPY backend/package.json backend/
RUN npm ci
COPY shared shared
COPY packages packages
COPY apps apps
COPY backend backend
COPY contracts contracts
COPY scripts/check-bundles.mjs scripts/
RUN npm run build && node scripts/check-bundles.mjs

FROM node:22-bookworm-slim AS api
ENV NODE_ENV=production BSP_PROFILE=production BSP_PORT=8788 BSP_HOST=0.0.0.0 \
    BSP_UPLOAD_DIR=/data/uploads TRUST_PROXY=true
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
RUN npm ci --omit=dev -w backend --include-workspace-root=false && npm cache clean --force
COPY --from=build /app/shared shared
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/backend/migrations backend/migrations
COPY --from=build /app/contracts/integration-v1 contracts/integration-v1
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8788/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "backend/dist/main.js"]

FROM caddy:2 AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/public-web/dist /srv/public-web
COPY --from=build /app/apps/staff-web/dist /srv/staff-web
