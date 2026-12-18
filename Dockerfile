FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run check
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 TRUST_PROXY=true BLOOM_DATA_DIR=/data
RUN mkdir -p /data && chown -R node:node /app /data
USER node
EXPOSE 3000
CMD ["npm", "start"]
