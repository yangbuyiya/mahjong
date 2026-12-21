FROM caddy:2-alpine AS gateway
COPY deploy/Caddyfile /etc/caddy/Caddyfile

FROM node:24-bookworm-slim AS game
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node server/ server/
COPY --chown=node:node public/ public/
COPY --chown=node:node deploy/probe.mjs deploy/
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
