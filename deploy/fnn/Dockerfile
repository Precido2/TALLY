# Tally service node: fnn v0.10.1 (NOT v0.11.0-rc1, which is incompatible with the browser package).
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
WORKDIR /opt/init
RUN npm init -y >/dev/null && npm install --omit=dev @ckb-ccc/core
COPY init.mjs entrypoint.sh ./
RUN chmod +x entrypoint.sh
VOLUME /data
EXPOSE 8248 8249
CMD ["./entrypoint.sh"]
