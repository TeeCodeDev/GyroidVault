FROM node:22-alpine

WORKDIR /app

# Install production dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Copy application
COPY . .

# Create data directory
RUN mkdir -p /app/data/uploads

EXPOSE 3000
ENV LIBRARY_PATH=/library
ENV NODE_ENV=production

VOLUME ["/app/data"]

CMD ["node", "server/index.js"]
