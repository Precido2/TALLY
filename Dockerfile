# Tally in ONE container: Fiber service node (fnn v0.10.1, NOT v0.11.0-rc1) + the Tally app.
# One public port (8787). The app passes browser WebSocket connections through to fnn.
FROM node:22-bookworm-slim
ARG FNN_VERSION=0.10.1
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN set -e; \
    case "${TARGETARCH:-amd64}" in amd64) A=x86_64;; arm64) A=aarch64;; *) echo "unsupported arch ${TARGETARCH}" >&2; exit 1;; esac; \
    mkdir -p /opt/fnn && cd /opt/fnn && \
    curl -fsSL "https://github.com/nervosnetwork/fiber/releases/download/v${FNN_VERSION}/fnn_v${FNN_VERSION}-${A}-linux-portable.tar.gz" | tar xz && \
    /opt/fnn/fnn --version
# first-start key + config setup
WORKDIR /opt/init
RUN npm init -y >/dev/null && npm install --omit=dev @ckb-ccc/core
COPY deploy/init.mjs deploy/start.sh ./
RUN chmod +x start.sh
# the app
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ENV NODE_ENV=production PORT=8787 FIBER_RPC_URL=http://127.0.0.1:8247 FIBER_WS_UPSTREAM=127.0.0.1:8249
# /data must be a persistent volume: a Railway Volume, or the named volume in docker-compose.yml
EXPOSE 8787
CMD ["/opt/init/start.sh"]
