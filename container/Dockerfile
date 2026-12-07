# SPDX-License-Identifier: GPL-3.0-or-later
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
COPY bridge.mjs ./
USER node
ENTRYPOINT ["node", "/app/bridge.mjs"]
