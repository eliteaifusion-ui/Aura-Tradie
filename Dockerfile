FROM node:22-alpine
WORKDIR /app
COPY . .
RUN mkdir -p /app/data/accounts /app/data/vault/folders
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3456
EXPOSE 3456
CMD ["node", "server.mjs"]
