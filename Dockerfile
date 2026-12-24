FROM caddy:2-alpine AS gateway
COPY deploy/Caddyfile /etc/caddy/Caddyfile

FROM node:24-bookworm-slim AS admin-build
WORKDIR /build
COPY admin-web/package.json admin-web/package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY admin-web/ ./
RUN npm run build

FROM node:24-bookworm-slim AS game
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 MAHJONG_DATA_DIR=/data/account
RUN install -d -o node -g node -m 0700 /data/account
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node server/ server/
COPY --chown=node:node public/ public/
COPY --chown=node:node --from=admin-build /build/dist/ public/admin/
COPY --chown=node:node deploy/probe.mjs deploy/
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
