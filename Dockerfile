# EstraFlow production image. One Dockerfile, three targets:
#   docker build --target api    -t estraflow-api .
#   docker build --target worker -t estraflow-worker .
#   docker build --target web    -t estraflow-web .
# docker-compose.prod.yml builds all three.

FROM node:20.19-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/backend/package.json packages/backend/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
# A label such as "Staging" shows a banner in the app (empty for production).
ARG ENV_LABEL=""
ENV VITE_ENV_LABEL=$ENV_LABEL
RUN npm run build -w @estraflow/core && npm run build -w @estraflow/backend && npm run build -w @estraflow/web

# ---------- server base: source + dependencies, run with tsx ----------
FROM node:20.19-bookworm-slim AS server
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
RUN npm prune --omit=dev --no-audit --no-fund 2>/dev/null || true; \
    npm install --no-save --no-audit --no-fund tsx@4 && \
    rm -rf apps/web/node_modules apps/*/test packages/*/test && \
    chown -R node:node /app
USER node

FROM server AS api
ENV API_HOST=0.0.0.0 API_PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]

FROM server AS worker
CMD ["node", "--import", "tsx", "apps/worker/src/main.ts"]

# ---------- web: static files behind nginx, which also proxies the API paths ----------
FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
ENV API_UPSTREAM=api:8787 \
    ROBOTS="all" \
    ROBOTS_TXT="User-agent: *\nAllow: /\n"
EXPOSE 8080
