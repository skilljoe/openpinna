# OpenPinna integrity worker. Build from the repository root:
#   docker build -f services/integrity-worker/Dockerfile -t openpinna-integrity-worker .
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY services/integrity-worker/package.json services/integrity-worker/package-lock.json ./services/integrity-worker/
RUN cd services/integrity-worker && npm ci --omit=dev && npm cache clean --force
COPY shared/integrity-core.ts ./shared/
COPY services/integrity-worker/src ./services/integrity-worker/src
USER node
CMD ["node", "--experimental-strip-types", "services/integrity-worker/src/main.ts"]
