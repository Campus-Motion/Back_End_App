# syntax=docker/dockerfile:1

# Stage 1: fetch pinned OpenMapTiles styles, sprites and Noto Sans glyphs,
# verify SHA-256 checksums, and rewrite styles to reference local mbtiles://{alps}.
FROM node:22-alpine AS assets

ARG DARK_MATTER_VERSION=v1.9
ARG DARK_MATTER_SHA256=23f8803e6010c2f159bc25fbccf0ccfc9fcbd8da1024a77767940f57e46320dc

ARG OSM_BRIGHT_VERSION=v1.11
ARG OSM_BRIGHT_SHA256=8eea49634d5a99125657162e4ddd4e4fba15b75f67512b9cc66ea7453d386d1b

ARG FONTS_VERSION=v2.0
ARG NOTO_SANS_SHA256=d117316544b43a5dde7ee761b36e17701e9f85574e181d76a74814240fdbaf34

RUN apk add --no-cache curl unzip

WORKDIR /build

RUN mkdir -p /assets/styles/dark-matter /assets/styles/osm-bright /assets/fonts \
  && curl -fsSL -o dark-matter.zip \
    "https://github.com/openmaptiles/dark-matter-gl-style/releases/download/${DARK_MATTER_VERSION}/${DARK_MATTER_VERSION}.zip" \
  && echo "${DARK_MATTER_SHA256}  dark-matter.zip" | sha256sum -c - \
  && unzip -q dark-matter.zip -d /assets/styles/dark-matter \
  && curl -fsSL -o osm-bright.zip \
    "https://github.com/openmaptiles/osm-bright-gl-style/releases/download/${OSM_BRIGHT_VERSION}/${OSM_BRIGHT_VERSION}.zip" \
  && echo "${OSM_BRIGHT_SHA256}  osm-bright.zip" | sha256sum -c - \
  && unzip -q osm-bright.zip -d /assets/styles/osm-bright \
  && curl -fsSL -o noto-sans.zip \
    "https://github.com/openmaptiles/fonts/releases/download/${FONTS_VERSION}/noto-sans.zip" \
  && echo "${NOTO_SANS_SHA256}  noto-sans.zip" | sha256sum -c - \
  && unzip -q noto-sans.zip -d /assets/fonts \
  && rm -f dark-matter.zip osm-bright.zip noto-sans.zip

COPY scripts/patch-styles.mjs /build/patch-styles.mjs
COPY config.json /assets/config.json

RUN node /build/patch-styles.mjs /assets/styles \
  && rm -f /assets/styles/*/index.html \
           /assets/styles/*/style-cdn.json \
           /assets/styles/*/style-mb.json \
           /assets/styles/*/style-local.json

# Stage 2: official tileserver-gl runtime with baked-in styles/fonts/config.
# Assets live under /srv/tileserver so mounting /data read-only never hides them.
FROM maptiler/tileserver-gl:v5.7.0

ENV TILESERVER_GL_ALLOWED_HOSTS="localhost,127.0.0.1,tiles.staging.campusmotion.ch,tiles.campusmotion.ch"

COPY --from=assets --chown=node:node /assets /srv/tileserver

CMD ["--config", "/srv/tileserver/config.json", "--port", "8080"]
