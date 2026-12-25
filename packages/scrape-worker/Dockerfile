# Public scrape worker image (scrape-worker.md SW-07). Build from the repository root:
#   docker build -f packages/scrape-worker/Dockerfile -t scrape-worker .
# It holds no secret, no Google Chrome and no security code reader.
# Node 24 on Debian bookworm, pinned by the multi-arch index digest.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY desktop/package.json desktop/
COPY packages/scraper-host/package.json packages/scraper-host/
COPY packages/scrape-worker/package.json packages/scrape-worker/
RUN npm ci --ignore-scripts --no-audit --no-fund --include-workspace-root -w packages/scraper-host -w packages/scrape-worker
COPY packages/scraper-host packages/scraper-host
COPY packages/scrape-worker packages/scrape-worker
RUN npm run build -w packages/scraper-host && npm run build -w packages/scrape-worker \
 && rm -rf node_modules packages/*/node_modules \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w packages/scraper-host -w packages/scrape-worker \
 && node packages/scrape-worker/docker/prune-ocr.mjs node_modules/msrit-scraper \
 && test ! -e node_modules/electron

FROM ${NODE_IMAGE}
# The libraries Google Chrome needs (Chrome itself is not included), and an init.
RUN apt-get update && apt-get install -y --no-install-recommends \
      tini ca-certificates fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 \
      libcairo2 libcups2 libcurl3-gnutls libdbus-1-3 libexpat1 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 \
      libnss3 libpango-1.0-0 libudev1 libvulkan1 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
      libxfixes3 libxkbcommon0 libxrandr2 xdg-utils wget \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt /var/log/dpkg.log \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn* \
 && mkdir -p /chrome /scrapers /opt/google /app/scraper \
 && ln -s /chrome/opt/google/chrome /opt/google/chrome \
 && chown 10001:10001 /chrome
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/scraper-host/package.json packages/scraper-host/
# npm does not hoist every dependency: ajv stays beside the package that needs it.
COPY --from=build /app/packages/scraper-host/node_modules packages/scraper-host/node_modules
COPY --from=build /app/packages/scraper-host/dist packages/scraper-host/dist
COPY --from=build /app/packages/scrape-worker/package.json packages/scrape-worker/
COPY --from=build /app/packages/scrape-worker/dist packages/scrape-worker/dist
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY packages/scrape-worker/docker/compat.mjs scraper/run_stage.mjs
RUN cp scraper/run_stage.mjs scraper/run_stages.mjs \
 && echo "await import('./run_stage.mjs')" > scraper/run_stage.js \
 && echo "await import('./run_stages.mjs')" > scraper/run_stages.js \
 && echo '{"type":"module"}' > scraper/package.json
# Fail the build, not the first start, if a dependency did not make it across.
RUN node --input-type=module -e "await import('/app/packages/scrape-worker/dist/standalone/jobs.js'); await import('msrit-scraper'); const { listScrapers } = await import('/app/packages/scrape-worker/dist/standalone/scrapers.js'); await listScrapers()"
ARG GIT_COMMIT=unknown
ARG VERSION=0.0.0
LABEL org.opencontainers.image.title="scrape-worker" \
      org.opencontainers.image.source="https://github.com/Nawaab-Labs/university-social-apps" \
      org.opencontainers.image.licenses="PolyForm-Strict-1.0.0" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT}"
ENV NODE_ENV=production HOME=/tmp WORKER_COMMIT=${GIT_COMMIT}
USER 10001:10001
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/packages/scrape-worker/dist/cli.js"]
