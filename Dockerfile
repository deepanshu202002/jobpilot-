FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate

FROM base AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY apps/cli/package.json apps/cli/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/agents/package.json packages/agents/
COPY packages/apply/package.json packages/apply/
COPY packages/channels/package.json packages/channels/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/llm/package.json packages/llm/
COPY packages/mail/package.json packages/mail/
COPY packages/matching/package.json packages/matching/
COPY packages/plugins/package.json packages/plugins/
COPY packages/rag/package.json packages/rag/
COPY packages/shared/package.json packages/shared/
COPY packages/sources/package.json packages/sources/
COPY packages/tailor/package.json packages/tailor/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4310
ENV JOBPILOT_HOME=/data
COPY --from=build /app /app
RUN pnpm --filter @jobpilot/apply exec playwright install --with-deps chromium
VOLUME ["/data"]
EXPOSE 4310
CMD ["node", "apps/cli/dist/index.js", "start", "--host", "0.0.0.0", "--port", "4310"]
