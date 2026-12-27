# Works on any host that runs containers: Railway, Fly.io, Koyeb, a VPS and others.
# Settings come from environment variables at runtime, so nothing secret is built into the image.
FROM node:24-slim AS build
WORKDIR /app
COPY . .
RUN npm ci && npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/certs ./certs
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
