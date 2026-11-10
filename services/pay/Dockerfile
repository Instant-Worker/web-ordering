# Servana Pay. Build context is services/pay (Coolify: base directory services/pay).
# migrate and start run through tsx, so dev dependencies stay installed: no --omit=dev.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV PORT=8080
EXPOSE 8080
CMD ["npm", "start"]
