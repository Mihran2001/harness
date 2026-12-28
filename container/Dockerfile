# The locked container of "harness box". src/box.ts builds and starts it.
FROM node:24-trixie-slim@sha256:7f486cabe892bff8fef04c0f7da8dba84a560be3e4e2740b7a86afc57ebec315

# The harness needs git and ps. MongoDB's in-memory test server needs libcurl.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates git libcurl4t64 procps \
  && rm -rf /var/lib/apt/lists/*

# MongoDB has no Debian build for ARM. The one for Ubuntu works here too.
ENV MONGOMS_DISTRO=ubuntu-22.04

WORKDIR /opt/my-harness
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY dist ./dist
COPY prompts ./prompts
RUN ln -s /opt/my-harness/dist/cli.js /usr/local/bin/harness && touch /etc/my-harness-container

USER node
RUN mkdir /home/node/project
WORKDIR /home/node/project
