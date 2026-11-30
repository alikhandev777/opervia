FROM node:26-bookworm-slim AS build
WORKDIR /workspace
RUN npm install --global pnpm@10.34.9
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo run build --filter=@erp/api --filter=@erp/web
RUN pnpm --filter @erp/api deploy --legacy --prod /release/api

FROM node:26-bookworm-slim AS api
ENV NODE_ENV=production API_HOST=0.0.0.0 MEDIA_STORAGE_DIR=/var/lib/erp/media
WORKDIR /srv/erp
COPY --from=build /release/api/ ./
RUN mkdir -p /var/lib/erp/media && chown node:node /var/lib/erp/media
USER node
EXPOSE 3000
CMD ["node","dist/main.js"]

FROM nginxinc/nginx-unprivileged:stable-alpine AS web
COPY --from=build /workspace/apps/web/dist/ /usr/share/nginx/html/
COPY infra/release/web.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
