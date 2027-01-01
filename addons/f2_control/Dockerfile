# Home Assistant's base image, the same one for both architectures, with Alpine's own Python and
# requests. Named by its Alpine release, so every box builds on the one that was tested. Alpine 3.24
# gets security fixes until June 2028: move to a newer one before then.
ARG BUILD_FROM=ghcr.io/home-assistant/base:3.24
FROM ${BUILD_FROM}

# Asked to stop, the controller closes the shot it has open, reads its switches back, counts the water
# and saves. The base image kills everything 3 seconds after asking, which can be less than that takes.
# With these the controller is asked first, and the rest of the container goes, in half a second, once
# it has finished. `timeout` in config.yaml is how long the Supervisor waits for all of it.
ENV S6_CMD_RECEIVE_SIGNALS=1 S6_KILL_GRACETIME=500

# nginx serves the bundled crop-steering dashboards on the ingress port (8420);
# tzdata lets the container honour the Supervisor-injected TZ so the photoperiod /
# dryback / daily-reset windows run on real local time, not UTC.
RUN apk add --no-cache python3 py3-requests nginx tzdata && rm -rf /etc/nginx/http.d/*

# vendored: the pure engine package + the IO-shell controller, and the licence they are under
COPY f2_control /app
COPY LICENSE /app/LICENSE
# The controller reports its own version (heartbeat -> the dashboard's sidebar). It reads it from
# this copy of the config.yaml Supervisor built the image from: one source of truth, nothing
# to bump anywhere else.
COPY config.yaml /app/addon.yaml
WORKDIR /app

# web UI: nginx config + the static dashboards (www/public is written by the dashboard
# build, frontend/scripts/package.mjs, so the dashboards have a single source of truth)
COPY nginx.conf /etc/nginx/nginx.conf
COPY www/public /www/public

COPY run.sh /run.sh
# strip any CRLF (Windows checkout) so the shebang/interpreter resolves, then make executable
RUN sed -i 's/\r$//' /run.sh && chmod a+x /run.sh

CMD [ "/run.sh" ]
