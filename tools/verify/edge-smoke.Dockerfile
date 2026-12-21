# Microsoft Edge for the Edge smoke run. Edge ships Linux packages for amd64
# only, so the runner builds and runs this image as linux/amd64.
FROM node:24-bookworm-slim
ARG PLAYWRIGHT_VERSION
RUN npx --yes "playwright@${PLAYWRIGHT_VERSION}" install --with-deps msedge \
  && npx --yes "playwright@${PLAYWRIGHT_VERSION}" install ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
