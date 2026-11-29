FROM mcr.microsoft.com/playwright:v1.64.0-jammy

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NITRO_PRESET=node-server
RUN npm run build

# Xvfb + x11vnc + noVNC: Conectar/Reconectar en un VPS sin pantalla física.
# El puerto 5900 no se publica al host; noVNC queda en 127.0.0.1:6080 (compose).
# tzdata pregunta la zona en apt si no está en modo no interactivo.
ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Europe/Madrid
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify tzdata \
    && ln -fs /usr/share/zoneinfo/Europe/Madrid /etc/localtime \
    && rm -rf /var/lib/apt/lists/*

ENV HOST=0.0.0.0
ENV PORT=8080
ENV DISPLAY=:99
VOLUME ["/app/data"]
COPY deploy/docker-entrypoint.sh /app/deploy/docker-entrypoint.sh
RUN chmod +x /app/deploy/docker-entrypoint.sh
CMD ["/app/deploy/docker-entrypoint.sh"]
