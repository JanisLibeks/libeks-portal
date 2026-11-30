# Built on the Raspberry Pi by the HA Supervisor (BUILD_FROM is passed but not needed).
ARG BUILD_FROM

# Frontend for the wall display (port 8100). The HA build context is only backend/, so the
# frontend is taken from the public repo; BUILD_VERSION (passed by HA) busts the layer cache.
FROM node:26-alpine AS web
ARG BUILD_VERSION=dev
ARG PORTAL_REPO=https://github.com/JanisLibeks/libeks-portal.git
ARG PORTAL_REF=main
RUN apk add --no-cache git \
 && echo "frontend for ${BUILD_VERSION}" \
 && git clone --depth 1 --branch "${PORTAL_REF}" "${PORTAL_REPO}" /src
WORKDIR /src/frontend
RUN npm ci --ignore-scripts && npm run build

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=web /src/frontend/dist ./www
# Runs as root inside the container: HA mounts /data owned by root.
CMD ["node", "dist/index.js"]
