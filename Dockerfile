FROM node:24.19.0-bookworm-slim AS build

WORKDIR /app
RUN npm install --global pnpm@11.7.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
RUN mkdir /runtime && cp package.json pnpm-lock.yaml pnpm-workspace.yaml /runtime/ \
    && pnpm -C /runtime install --prod --frozen-lockfile --offline --ignore-scripts
COPY . .
RUN pnpm lint src worker shared vite.config.ts && pnpm build

FROM node:24.19.0-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build --chown=node:node /runtime/package.json ./
COPY --from=build --chown=node:node /runtime/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/worker ./worker
USER node
EXPOSE 3000
CMD ["node", "worker/node.ts"]
