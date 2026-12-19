# One image, three services: SERVICE=gateway|expenses|payments
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY web ./web
COPY policy ./policy
USER node
CMD ["node", "src/main.js"]
