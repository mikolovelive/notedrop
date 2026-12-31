FROM node:24-bookworm-slim
WORKDIR /app
COPY pc/src ./pc/src
COPY relay/src ./relay/src
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "relay/src/server.mjs", "--root", "/data"]
