FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY scripts/generate-game-art.mjs ./scripts/
COPY LICENSE ./
COPY docs/legal ./docs/legal
RUN npm run build

FROM nginx:stable
COPY docker/web/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
COPY LICENSE NOTICE docs/legal/third-party-images.md /usr/share/nginx/html/licenses/
LABEL org.opencontainers.image.source="https://github.com/SectorAlpha/alphagsm-desktop" \
      org.opencontainers.image.licenses="GPL-3.0-or-later"
