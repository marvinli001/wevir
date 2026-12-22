# Build from a pinned checkout, or install the matching verified Linux CLI archive.
ARG CLI_SOURCE=source
FROM node:24.22.1-bookworm-slim AS source
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl g++ make python3 && rm -rf /var/lib/apt/lists/*
COPY .node-version package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json LICENSE NOTICE ./
COPY patches patches
COPY packages packages
COPY apps/cli/package.json apps/cli/
COPY apps/desktop/package.json apps/desktop/
RUN corepack enable && pnpm install --frozen-lockfile
COPY scripts/build-node-pty.sh scripts/fetch-codex.sh scripts/
RUN npm_config_nodedir=/usr/local bash scripts/build-node-pty.sh && pnpm --filter "@wevir/host..." build
COPY apps/desktop/scripts/stage-resources.ts apps/desktop/scripts/
COPY apps/desktop/licenses apps/desktop/licenses
COPY prompts prompts
COPY apps/cli apps/cli
ARG WEVIR_VERSION
RUN WEVIR_VERSION="${WEVIR_VERSION:-0.0.0}" && pnpm --filter @wevir/cli package --version "$WEVIR_VERSION" && \
    mv "apps/cli/release/wevir-cli-$WEVIR_VERSION-linux-$(node -p process.arch)" /opt/wevir

FROM debian:bookworm-slim AS release
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
COPY apps/cli/scripts/install.sh /install.sh
ARG WEVIR_VERSION
RUN sh /install.sh --version "${WEVIR_VERSION:?set WEVIR_VERSION}" --prefix /cli --bin-dir /bin && mv "/cli/$WEVIR_VERSION" /opt/wevir

FROM ${CLI_SOURCE} AS bundle
# The CLI archive is normally installed and run by the same user.
RUN chmod -R a+rX,go-w /opt/wevir

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git libstdc++6 && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -g 10001 wevir && useradd -u 10001 -g wevir -m -s /bin/bash wevir && \
    install -d -m 700 -o wevir -g wevir /var/lib/wevir /workspace
COPY --from=bundle /opt/wevir /opt/wevir
COPY packages/host/deploy/requirements.toml /etc/codex/requirements.toml
ENV HOME=/home/wevir WEVIR_HOME=/var/lib/wevir WEVIR_RESOURCES_DIR=/opt/wevir/lib \
    PATH=/opt/wevir/bin:/opt/wevir/lib/node:/opt/wevir/lib/engines/codex/codex-resources:/opt/wevir/lib/engines/codex/codex-path:${PATH}
WORKDIR /workspace
USER wevir
HEALTHCHECK --interval=30s --timeout=8s --start-period=15s --retries=3 CMD wevir host status >/dev/null || exit 1
ENTRYPOINT ["/opt/wevir/lib/node/node", "/opt/wevir/lib/host/dist/main.js"]
