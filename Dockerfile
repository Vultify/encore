# Encore Server: the Encore library, streaming and identify, run on a NAS or homelab and used from a browser.
# It serves its own web app, the desktop app's interface built for a browser.
# Built for Intel/AMD and ARM: docker buildx build --platform linux/amd64,linux/arm64 .

# The server is plain JavaScript once built, so it's built once on the machine doing the build, whatever the target.
FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /encore
COPY package.json package-lock.json ./
# Electron, its installer tools and sharp's native parts aren't needed to build the server, so no install scripts run.
RUN npm ci --ignore-scripts
COPY tsconfig*.json ./
COPY src/core src/core
COPY src/shared src/shared
COPY src/renderer src/renderer
COPY server server
RUN npm run build:server

FROM node:24-slim
# Chromaprint's fpcalc fingerprints songs for identify by sound.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libchromaprint-tools \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /encore/server/dist ./
# Sharp is the one package with a program per kind of chip, so it's installed here for the image's own chip, from
# server/package-lock.json so every build gets the same versions.
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
  && mkdir -p /data /music && chown node:node /data
COPY --chmod=755 server/docker-entrypoint.sh /usr/local/bin/encore-start

ENV NODE_ENV=production \
  PORT=4533 \
  ENCORE_DATA_DIR=/data \
  ENCORE_MUSIC_DIR=/music
# The server itself runs as an unprivileged user, PUID and PGID (1000, Node's own user, by default). The start
# script runs as root only to make the data folder theirs first. See server/docker-entrypoint.sh.
ENV PUID=1000 \
  PGID=1000
EXPOSE 4533
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/status').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["encore-start"]
