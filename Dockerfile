FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 TRUST_PROXY=true BLOOM_DATA_DIR=/data
COPY package.json server.js spaces.js chat-transfer.js backup-vault.js call-rooms.js media-library.js message-tools.js device-sessions.js status-updates.js business-tools.js ./
COPY public ./public
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
