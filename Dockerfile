FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3040
ENV AUTO_CLOUDFLARE_TUNNEL=false

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
COPY data/active_competitions.json data/strategies.json ./data/

EXPOSE 3040

CMD ["node", "src/server.js"]
