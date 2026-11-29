FROM node:22-alpine
WORKDIR /app
COPY server/package*.json server/
COPY client/package*.json client/
RUN npm ci --prefix server --omit=dev && npm ci --prefix client
COPY . .
RUN npm run build --prefix client
WORKDIR /app/server
USER node
CMD ["sh", "-c", "node src/setup.js && node src/index.js"]
