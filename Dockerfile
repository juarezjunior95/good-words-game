FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV TRUST_PROXY=1

EXPOSE 3000

USER node

CMD ["node", "server.js"]
