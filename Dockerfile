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
# 校验最终镜像中的玩家资源、第三方模块与后台构建产物。
RUN node --input-type=module -e "import {createRelease} from './server/release.js'; \
    import {readFile,access} from 'node:fs/promises'; \
    const {files}=await createRelease().index(); \
    const {icons}=JSON.parse(await readFile('public/manifest.webmanifest')); \
    for (const path of ['/sw.js','/updates.js','/install.js',...icons.map(i=>i.src)]) \
      if (!files.some(f=>f.path===path && f.size)) throw Error(path); \
    const html=await readFile('public/admin/index.html','utf8'); \
    const assets=html.match(/\/admin\/assets\/[a-zA-Z0-9._-]+/g); \
    for (const path of assets) await access('public'+path)"
EXPOSE 3000
CMD ["node", "server/index.js"]
