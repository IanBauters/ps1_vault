# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM ubuntu:24.04
LABEL org.opencontainers.image.source="https://github.com/IanBauters/ps1_vault" \
      org.opencontainers.image.description="Self-hosted vault for PS1 discs: rips, scans and PSP/DuckStation downloads" \
      org.opencontainers.image.licenses="MIT"
RUN apt-get update \
 && apt-get install -y --no-install-recommends mame-tools p7zip-full poppler-utils ghostscript fonts-dejavu-core fontconfig ca-certificates tini tesseract-ocr tesseract-ocr-eng tesseract-ocr-nld \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY server/ ./
# the disc console's software, handed out to consoles so they update along with the vault
COPY player/ /player/
RUN rm -rf test /player/test
# pack and sign the console software; consoles refuse updates without a valid signature
ARG UPDATE_KEY_ID=""
RUN --mount=type=secret,id=update_key,required=false node /app/scripts/sign-player.js /player /player.tgz /run/secrets/update_key
ARG VAULT_COMMIT=""
ARG VAULT_BUILD_DATE=""
ENV NODE_ENV=production DATA_DIR=/data INBOX_DIR=/inbox PORT=8080 VAULT_COMMIT=$VAULT_COMMIT VAULT_BUILD_DATE=$VAULT_BUILD_DATE
EXPOSE 8080
VOLUME ["/data", "/inbox"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "index.js"]
