# Servana Pay. Build context is services/pay (Coolify: base directory services/pay).
# migrate and start run through tsx, so dev dependencies stay installed: no --omit=dev.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
# Not root: the app only needs to read its files.
RUN chown -R node:node /app
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["npm", "start"]
