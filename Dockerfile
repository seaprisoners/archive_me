FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
RUN mkdir -m 700 /data

FROM node:24-alpine
LABEL org.opencontainers.image.title="Archive Me"
LABEL org.opencontainers.image.description="A Discord bot and website that archives the channels you choose"
LABEL org.opencontainers.image.source="https://github.com/seaprisoners/archive_me"

ENV NODE_ENV=production
ENV WEB_HOST=0.0.0.0
ENV WEB_PORT=3000
ENV DEMO_WEB_HOST=0.0.0.0
ENV DEMO_WEB_PORT=3001
ENV DATABASE_PATH=/data/archive.db
ENV BACKUP_FOLDER=/data/backups
ENV TRUSTED_PROXY="loopback, uniquelocal"

WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY scripts ./scripts
COPY src ./src
COPY --from=build --chown=node:node /data /data

USER node
VOLUME /data
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "scripts/healthcheck.js"]
CMD ["node", "src/index.js"]
