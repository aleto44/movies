# syntax=docker/dockerfile:1
# The Movies app's image, built from the repo root (movies-deploy: docker build -f deploy/Dockerfile .).
# Node runs the TypeScript directly.
FROM node:24-bookworm-slim AS deps
WORKDIR /deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim AS test
WORKDIR /t
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx tsc --noEmit && node --no-warnings --test "test/**/*.test.ts" && touch /t/passed

FROM node:24-bookworm-slim
# The build fails if the type check or the tests do (this copy forces the test stage to run).
COPY --from=test /t/passed /tmp/tests-passed
RUN mkdir -p /data /cache && chown node:node /data /cache \
    && printf '#!/bin/sh\nexec node --no-warnings /app/src/main.ts "$@"\n' >/usr/local/bin/movies && chmod 755 /usr/local/bin/movies
WORKDIR /app
COPY --from=deps /deps/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY web ./web
USER node
ENV NODE_ENV=production MOVIES_DATA=/data MOVIES_CACHE=/cache TMDB_KEY_FILE=/secrets/tmdb_key MOVIES_PEOPLE=/config/people.json
EXPOSE 8795
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8795/api/ping').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["movies", "serve", "--port", "8795"]
