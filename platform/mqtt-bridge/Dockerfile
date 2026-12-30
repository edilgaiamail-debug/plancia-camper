FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund     && mkdir -p /data     && chown -R node:node /app /data

COPY --chown=node:node bridge.mjs ./

USER node
ENV MQTT_QUEUE_FILE=/data/mqtt-queue.json

CMD ["npm", "start"]
