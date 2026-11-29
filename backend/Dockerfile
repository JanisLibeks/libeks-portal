# Built on the Raspberry Pi by the HA Supervisor (BUILD_FROM is passed but not needed).
ARG BUILD_FROM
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
# Runs as root inside the container: HA mounts /data owned by root.
CMD ["node", "dist/index.js"]
