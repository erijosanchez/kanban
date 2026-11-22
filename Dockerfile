# ---- build the web app ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js ./
COPY web ./web
COPY shared ./shared
RUN npm run build

# ---- runtime: only server deps + built assets ----
FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DB_PATH=/data/pista.db STATIC_DIR=/app/dist BACKUP_DIR=/backups TIME_ZONE=America/Lima
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist
RUN mkdir -p /data /backups && chown node:node /data /backups
USER node
VOLUME ["/data", "/backups"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server/index.js"]
