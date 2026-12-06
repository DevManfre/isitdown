# IsItDown ships two editions from one source tree and one Dockerfile.
#
#   docker build --target light -t isitdown:light .
#   docker build --target ui    -t isitdown:ui    .
#
# A third target, `dev`, exists only for docker-compose.dev.yml — it is never
# built by `docker compose --profile ui up` (that pins `target: ui`) and it is
# tagged `isitdown:dev`, never `isitdown:ui`, so a dev build cannot overwrite
# the production image. `ui` is deliberately the last stage in this file, so a
# target-less `docker build .` still builds `ui`.
#
# The `ui` stage starts FROM `light`, so the UI image is the Light image plus a
# single thin layer: everything below it — base image, production dependencies,
# core engine — is shared on disk and in a registry.
#
# Both FROM lines pin the base image by digest (roadmap 9.6): the tag says which
# Node line, the digest says which build of it, so two builds of one commit get
# the same base. Renovate moves the digest in a pull request of its own when the
# tag is republished — see docs/development.md §9.7.

# --- Build stage ---------------------------------------------------------------
# Pinned to the machine running the build, not the image's target platform: the
# output is plain JavaScript, identical on every architecture, so an arm64
# release compiles natively and copies the result across instead of running
# npm ci, tsc and Vite under QEMU — which was most of the release's wall clock.
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.light.json tsconfig.web.json vite.config.ts components.json ./
COPY tools ./tools
COPY src ./src
# Builds every edition once, so this layer is shared by both runtime stages.
RUN npm run build

# --- Runtime pieces, prepared where a shell exists -------------------------------
# The runtime images below are distroless (roadmap 9.5): no shell, no package
# manager, no npm. Everything that needs one is done in these throwaway stages
# and copied across as plain files.
#
# Production dependencies. All pure JavaScript (the SQLite is node:sqlite), so
# they are built once on the build machine and copied into any architecture.
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# `ping` for the icmp probe (roadmap 2.x): iputils-ping and the three libraries
# it links beyond libc, staged under their own multiarch path so a plain COPY
# of /out lands them where the loader looks. The file capability is not copied
# (COPY drops xattrs), so ping uses an unprivileged ICMP socket — which a
# container allows by default, and which needs no capability at all.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS tools
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# hadolint ignore=DL3008
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping \
  && triplet="$(dirname "$(dpkg -L libcap2 | grep '/libcap\.so\.2$' | head -1)" | xargs basename)" \
  && mkdir -p "/out/usr/bin" "/out/usr/lib/${triplet}" \
  && cp /usr/bin/ping /out/usr/bin/ping \
  && for lib in libcap.so.2 libidn2.so.0 libunistring.so.5; do cp -L "/usr/lib/${triplet}/${lib}" "/out/usr/lib/${triplet}/${lib}"; done

# OpenSSL from trixie-security over the distroless base's own — CVE-2026-107494
# and CVE-2026-124709 (DoS in QUIC), fixed in 3.5.10-1~deb13u1 while the newest
# nodejs26-debian13 digest still carries 3.5.9. Unpacked whole, with its dpkg
# record rewritten in the base's status.d format, so a scanner reads the version
# that is actually there. Remove this step when Renovate moves the runtime
# digest to one built with 3.5.10 or later: the base then ships the same files.
ARG LIBSSL_VERSION=3.5.10-1~deb13u1
RUN apt-get update \
  && apt-get download "libssl3t64=${LIBSSL_VERSION}" \
  && dpkg-deb -x libssl3t64_*.deb /out \
  && mkdir -p /out/var/lib/dpkg/status.d /tmp/libssl-control \
  && dpkg-deb -e libssl3t64_*.deb /tmp/libssl-control \
  && dpkg-deb -f libssl3t64_*.deb > /out/var/lib/dpkg/status.d/libssl3t64 \
  && cp /tmp/libssl-control/md5sums /out/var/lib/dpkg/status.d/libssl3t64.md5sums \
  && rm -rf libssl3t64_*.deb /tmp/libssl-control

# The incident summary's "Local CLI" provider runs `claude -p` (roadmap 6.10).
# Opt-in at build time — `WITH_CLAUDE_CODE=true docker compose --profile ui up -d --build` —
# so the published image stays without it. The CLI is a native executable, so
# it runs on a base with no node_modules and no shell. Sign-in is the
# operator's: a token from `claude setup-token`, saved in Settings → AI
# implementation. Without the flag this stage leaves an empty directory.
FROM node:26-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS claude-code
ARG WITH_CLAUDE_CODE=false
# Unpinned on purpose: an opt-in local build that follows the current CLI, never
# part of the published image, so hadolint's version-pin rule does not apply.
# hadolint ignore=DL3016
RUN mkdir -p /opt/claude-code && if [ "$WITH_CLAUDE_CODE" = "true" ]; then npm install -g --prefix /opt/claude-code @anthropic-ai/claude-code && npm cache clean --force; fi

# The state directories, owned by 1000 so a fresh named volume inherits that.
FROM node:26-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS dirs
RUN mkdir -p /out/app/config /out/app/data && chown -R 1000:1000 /out/app

# --- Light edition -------------------------------------------------------------
# Distroless, Debian 13, Node 26 (roadmap 9.5): no shell, no apk, no npm. With
# the compose file's `read_only: true` the container can write only its data
# volume and /tmp. Pinned by digest like the others (docs/development.md §9.7).
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:a84242e747fbb5aaaa0180c273b6f7130ca34b3300082192ef58eea96089eb3c AS light
WORKDIR /app
ENV NODE_ENV=production
ENV CONFIG_PATH=/app/config/config.yml
ENV DATA_PATH=/app/data/state.json
# The base's entrypoint is `node` itself; clearing it and putting node on PATH
# keeps every `command: ["node", ...]` and probe written for the Alpine image
# working unchanged.
ENTRYPOINT []
ENV PATH="/nodejs/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
COPY --from=tools /out/ /
COPY --chown=1000:1000 --from=dirs /out/app/ /app/
COPY --chown=1000:1000 package.json ./
COPY --chown=1000:1000 --from=prod-deps /app/node_modules ./node_modules
COPY --chown=1000:1000 --from=builder /app/dist/core ./dist/core
COPY --chown=1000:1000 --from=builder /app/dist/adapters ./dist/adapters
COPY --chown=1000:1000 --from=builder /app/dist/notifiers ./dist/notifiers
COPY --chown=1000:1000 --from=builder /app/dist/light ./dist/light
# The outpost (roadmap 1.7) is core + adapters behind one route, so it rides in
# this image under its own command rather than costing a third one — see the
# `outpost` profile in docker-compose.yml.
COPY --chown=1000:1000 --from=builder /app/dist/outpost ./dist/outpost
# Numeric ids (1000, as before the distroless base: existing volumes keep their
# ownership), so an orchestrator enforcing runAsNonRoot can tell this is not
# root without reading /etc/passwd — which this image does not need.
USER 1000:1000
VOLUME ["/app/config", "/app/data"]
# No EXPOSE and no server: this edition only polls and notifies.
# The state file is rewritten by every cycle, so its age is the liveness signal.
# Exec form, no shell involved.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "dist/light/healthcheck.js"]
CMD ["node", "dist/light/index.js"]

# --- UI edition, dev mode: the builder stage, live -----------------------------
# FROM builder, not light/ui: dev mode needs the full devDependencies tree
# (vite) and node_modules that npm ci --omit=dev deliberately drops from the
# runtime stages. docker-compose.dev.yml mounts ./src read-only over this and
# Vite rewrites the React bundle into this stage's own /app/dist on save —
# writable because the stage stays root, and deliberately not a volume, so the
# tree never outlives the image it was built from.
#
# NODE_ENV and the healthcheck are this stage's own, not inherited from
# light/ui: the image says development rather than leaving it to the compose
# override, and readiness is judged on the source tree the stage actually runs
# (types stripped at load) rather than on a compiled artifact it never loads.
FROM builder AS dev
ENV NODE_ENV=development
ENV DB_PATH=/app/data/isitdown.db
ENV PORT=3000
# Inside a container the published port reaches the container's own interface, so
# loopback there would be unreachable; exposure is decided by the compose `ports` mapping.
ENV BIND_HOST=0.0.0.0
EXPOSE 3000
# Same start period as the ui stage, and for the same reason: the database is
# opened, migrated and checked before the server listens.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "src/ui/healthcheck.ts"]
CMD ["sh", "-c", "npx vite build --watch & exec node --watch src/ui/server.ts"]

# --- UI edition: the light image plus the server layer ----------------------------
# Starting FROM light means every layer below this point — base image, production
# dependencies, core engine — is shared with isitdown:light on disk and in a
# registry. The UI image is that image plus one thin layer. Kept as the last
# stage in the file so a target-less `docker build .` still builds this one.
FROM light AS ui
ENV DB_PATH=/app/data/isitdown.db
ENV PORT=3000
# Inside a container the published port reaches the container's own interface, so
# loopback there would be unreachable; exposure is decided by the compose `ports` mapping.
ENV BIND_HOST=0.0.0.0
COPY --chown=1000:1000 --from=builder /app/dist/ui ./dist/ui
# Empty unless built with WITH_CLAUDE_CODE=true (see the claude-code stage).
COPY --from=claude-code /opt/claude-code /opt/claude-code
ENV PATH="/opt/claude-code/bin:${PATH}"
EXPOSE 3000
# The probe is readiness, not liveness (roadmap 6.9). It answers 200 as soon as
# the server listens (roadmap 8.10: the history backfill and the first cycle no
# longer hold it), so the start period covers opening, migrating and checking
# the database — a large one after an upgrade — and 503 means a cycle has gone
# stale or every provider failed in it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "dist/ui/healthcheck.js"]
CMD ["node", "dist/ui/server.js"]
