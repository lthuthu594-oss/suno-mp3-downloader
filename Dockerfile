# Suno MP3 Downloader — Docker image for Render / Koyeb free tier.
# Node 20 + ffmpeg (the server uses ffmpeg only for validation and for
# the convert/test-tone endpoints; the MP3 download itself works without
# it, but the image includes it so every feature works as tested).
FROM node:20-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY api ./api
COPY public ./public
EXPOSE 3000
ENV NODE_ENV=production PORT=3000
CMD ["node", "server.js"]
